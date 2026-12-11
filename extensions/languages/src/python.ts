import * as jsonc from 'jsonc-parser';
import { createEffect, createRoot, createSignal, on } from 'solid-js';
import { activeCodeEditor } from '@/editor/editors';
import { cursorInfo } from '@/editor/contributions';
import { bus } from '@/lib/bus';
import { executeCommand, registerCommands } from '@/lib/commands';
import { debounce } from '@/lib/emitter';
import { join, relative, tildify } from '@/lib/paths';
import { appInfo } from '@/lib/platform';
import { on as onCoreEvent } from '@/lib/rpc';
import { setting, updateSetting } from '@/lib/settings';
import { notify } from '@/workbench/notifications';
import { filterItems, type QuickPickItem, showInputBox, showQuickPick } from '@/workbench/quickinput';
import { registerStatusItem } from '@/workbench/statusbar';
import { workspaceRoot } from '@/workspace';
import { exists, readText, which } from './fsutil';
import { classify, discoverInterpreters, envPython, forgetVersions, type Interpreter, interpreterLabel, interpreterVersion, WORKSPACE_ENV_DIRS, workspaceEnvs } from './pythonDiscovery';
import { shellQuote } from './shell';

const SETTING = 'python.defaultInterpreterPath';

const [current, setCurrent] = createSignal<Interpreter | undefined>();
let refreshToken = 0;

/** Path of the Python interpreter the workspace uses, for language servers, tests and debugging. Reactive. */
export function activePythonInterpreter(): string | undefined {
    return current()?.path;
}

/** The interpreter path set in the workspace settings files, which beats the auto-selected `.venv`. */
async function workspaceConfigured(root: string): Promise<string | undefined> {
    for (const rel of ['.tiny-vsc/settings.json', '.vscode/settings.json']) {
        const text = await readText(join(root, ...rel.split('/')));
        const parsed: unknown = text === undefined ? undefined : jsonc.parse(text, [], { allowTrailingComma: true });
        if (typeof parsed !== 'object' || parsed === null) continue;
        for (const key of [SETTING, 'python.pythonPath']) {
            const value: unknown = Reflect.get(parsed, key);
            if (typeof value === 'string' && value) return value;
        }
    }
    return undefined;
}

/** Expands `${workspaceFolder}` and `~`, resolves relative paths against the root and bare names through PATH. */
async function resolvePath(value: string, root: string | undefined): Promise<string | undefined> {
    let path = value.replaceAll('${workspaceFolder}', root ?? '');
    const home = appInfo().home;
    if (home && (path === '~' || path.startsWith('~/'))) path = home + path.slice(1);
    if (!/[\\/]/.test(path)) return which(path);
    if (!/^([\\/]|[A-Za-z]:)/.test(path) && root) path = join(root, path);
    return (await exists(path)) ? path : undefined;
}

async function effectiveInterpreter(root: string | undefined): Promise<Interpreter | undefined> {
    const configured = root ? await workspaceConfigured(root) : undefined;
    const workspacePath = configured ? await resolvePath(configured, root) : undefined;
    if (workspacePath) return classify(workspacePath, root);
    const local = root ? (await workspaceEnvs(root))[0] : undefined;
    if (local) return local;
    const fallback = await resolvePath(setting<string>(SETTING) || 'python3', root);
    return fallback ? classify(fallback, root) : undefined;
}

async function refresh(): Promise<void> {
    const token = ++refreshToken;
    const root = workspaceRoot();
    const interpreter = await effectiveInterpreter(root);
    const version = interpreter ? await interpreterVersion(interpreter.path) : undefined;
    if (token === refreshToken) setCurrent(interpreter ? { ...interpreter, version } : undefined);
}

interface InterpreterItem extends QuickPickItem {
    interpreter?: Interpreter;
}

function interpreterItems(found: Interpreter[]): InterpreterItem[] {
    const active = current();
    const list = active && !found.some((i) => i.path === active.path) ? [active, ...found] : found;
    const home = appInfo().home;
    let previousGroup = '';
    return list.map((interpreter) => {
        const group = ['venv', 'uv', 'poetry'].includes(interpreter.kind) ? 'Workspace' : 'Global';
        const separator = group === previousGroup ? undefined : group;
        previousGroup = group;
        return {
            label: `Python ${interpreterLabel(interpreter)}`,
            description: tildify(interpreter.path, home),
            icon: interpreter.path === active?.path ? 'check' : 'blank',
            separator,
            interpreter,
        };
    });
}

async function enterPath(): Promise<string | undefined> {
    const value = await showInputBox({ title: 'Select Interpreter', prompt: 'Enter the path to a Python interpreter.', placeholder: 'Path to python', validate: (v) => (v.trim() ? undefined : 'Enter a path') });
    if (!value) return undefined;
    const path = await resolvePath(value.trim(), workspaceRoot());
    if (!path || !(await interpreterVersion(path))) {
        notify.error(`'${value.trim()}' is not a Python interpreter.`);
        return undefined;
    }
    return path;
}

async function selectInterpreter(): Promise<void> {
    forgetVersions();
    const found = discoverInterpreters(workspaceRoot());
    const enter: InterpreterItem = { label: 'Enter interpreter path...', icon: 'add', alwaysShow: true };
    const picked = await showQuickPick<InterpreterItem>({
        title: 'Select Interpreter',
        placeholder: `Selected Interpreter: ${current()?.path ?? 'none'}`,
        matchOnDescription: true,
        items: async (query) => filterItems([enter, ...interpreterItems(await found)], query, true),
    });
    if (!picked) return;
    const path = picked.interpreter?.path ?? (await enterPath());
    if (!path) return;
    await updateSetting(SETTING, path, 'workspace');
    await refresh();
}

async function clearInterpreter(): Promise<void> {
    if (!workspaceRoot()) return;
    await updateSetting(SETTING, undefined, 'workspace');
    await refresh();
}

/** Asks which dependency file to install from after creating the environment. */
async function pickDependencies(root: string): Promise<'requirements' | 'pyproject' | 'none' | undefined> {
    const [requirements, pyproject] = await Promise.all([exists(join(root, 'requirements.txt')), exists(join(root, 'pyproject.toml'))]);
    if (!requirements && !pyproject) return 'none';
    const items = [
        ...(requirements ? [{ label: 'Install dependencies from requirements.txt', id: 'requirements' as const }] : []),
        ...(pyproject ? [{ label: 'Install the project from pyproject.toml', id: 'pyproject' as const }] : []),
        { label: 'Skip installing dependencies', id: 'none' as const },
    ];
    return (await showQuickPick({ title: 'Create Environment', placeholder: 'Install dependencies into the new environment?', items }))?.id;
}

async function installCommand(root: string, uv: boolean, deps: 'requirements' | 'pyproject'): Promise<string> {
    if (uv) {
        if (deps === 'requirements') return 'uv pip install -r requirements.txt';
        return (await exists(join(root, 'uv.lock'))) ? 'uv sync' : 'uv pip install -e .';
    }
    const python = shellQuote(envPython(join(root, '.venv')));
    return deps === 'requirements' ? `${python} -m pip install -r requirements.txt` : `${python} -m pip install -e .`;
}

async function createEnvironment(): Promise<void> {
    const root = workspaceRoot();
    if (!root) {
        notify.warn('Open a folder to create a Python environment in it.');
        return;
    }
    const deps = await pickDependencies(root);
    if (!deps) return;
    const uv = (await which('uv')) !== undefined;
    const python = appInfo().platform === 'windows' ? 'python' : 'python3';
    const create = uv ? 'uv venv' : `${python} -m venv .venv`;
    const command = deps === 'none' ? create : `${create} && ${await installCommand(root, uv, deps)}`;
    await executeCommand('workbench.action.terminal.new', { cwd: root, command, name: 'Create Environment' });
    void waitForEnvironment(join(root, '.venv'));
}

/** Picks up the new environment once its interpreter appears, for up to two minutes. */
async function waitForEnvironment(envDir: string): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt++) {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 2000);
        await promise;
        if (await exists(envPython(envDir))) {
            forgetVersions();
            await refresh();
            return;
        }
    }
}

function statusText(): string {
    if (cursorInfo()?.languageId !== 'python' || !activeCodeEditor()) return '';
    const interpreter = current();
    return interpreter ? `$(python) ${interpreterLabel(interpreter)}` : '$(alert) Select Interpreter';
}

export function registerPython(): void {
    registerCommands([
        { id: 'python.setInterpreter', title: 'Select Interpreter', category: 'Python', run: () => selectInterpreter() },
        { id: 'python.selectInterpreter', title: 'Select Interpreter', category: 'Python', palette: false, run: () => selectInterpreter() },
        { id: 'python.clearWorkspaceInterpreter', title: 'Clear Workspace Interpreter Setting', category: 'Python', run: () => clearInterpreter() },
        { id: 'python.createEnvironment', title: 'Create Environment...', category: 'Python', run: () => createEnvironment() },
    ]);
    registerStatusItem({
        id: 'python.interpreter',
        alignment: 'right',
        priority: 50,
        text: statusText,
        tooltip: () => current()?.path ?? 'Select a Python interpreter',
        command: 'python.setInterpreter',
        kind: () => (current() ? undefined : 'warning'),
    });
    createRoot(() => createEffect(on(workspaceRoot, () => void refresh())));
    bus.configChanged.on(() => void refresh());
    watchEnvironments();
}

/** Picks up environments created or deleted outside Tiny VSC, such as `python -m venv .venv` typed in a terminal. */
function watchEnvironments() {
    const changed = debounce(() => {
        forgetVersions();
        void refresh();
    }, 1000);
    onCoreEvent<{ root: string; changes: { path: string }[] }>('fs.changed', (event) => {
        const root = workspaceRoot();
        if (!root) return;
        const touchesEnv = event.changes.some((change) => WORKSPACE_ENV_DIRS.includes(relative(root, change.path)?.split('/')[0] ?? ''));
        if (touchesEnv) changed();
    });
}
