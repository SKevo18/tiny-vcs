import * as jsonc from 'jsonc-parser';
import { executeCommand } from '../../lib/commands';
import { join } from '../../lib/paths';
import { call } from '../../lib/rpc';
import { loadState, saveState } from '../../lib/storage';
import { notify } from '../../workbench/notifications';
import { type QuickPickItem, showInputBox, showQuickPick } from '../../workbench/quickinput';
import { workspaceRoot } from '../../workspace';

export interface Task {
    source: string;
    label: string;
    command: string;
    detail?: string;
    cwd?: string;
    /** Asks for arguments before running, like just recipes with required parameters. */
    promptArgs?: boolean;
}

interface TaskItem extends QuickPickItem {
    task: Task;
}

const RECENT_LIMIT = 10;
let lastTask: Task | undefined;

const taskId = (task: Task) => `${task.source}:${task.label}`;
const recentKey = (root: string) => `terminal.recentTasks:${root}`;

async function readText(path: string): Promise<string | undefined> {
    try {
        const file = await call<{ content: string; binary: boolean }>('fs.readFile', { path });
        return file.binary ? undefined : file.content;
    } catch {
        // A missing file just means this kind of task does not exist in the folder.
        return undefined;
    }
}

async function exists(path: string): Promise<boolean> {
    return (await call<unknown>('fs.stat', { path })) !== null;
}

async function firstExisting(root: string, names: string[]): Promise<string | undefined> {
    const found = await Promise.all(names.map((name) => exists(join(root, name))));
    return names[found.indexOf(true)];
}

interface JustRecipe {
    doc: string | null;
    private: boolean;
    parameters: { default: unknown; kind: string }[];
}

async function justTasks(root: string): Promise<Task[]> {
    if (!(await firstExisting(root, ['justfile', 'Justfile', '.justfile']))) return [];
    if (!(await call<string | null>('proc.which', { command: 'just' }))) return [];
    const result = await call<{ code: number | null; stdout: string }>('proc.run', { command: 'just', args: ['--dump', '--dump-format', 'json'], cwd: root });
    if (result.code !== 0) return [];
    const dump = JSON.parse(result.stdout) as { first?: string; recipes: Record<string, JustRecipe> };
    return Object.entries(dump.recipes)
        .filter(([name, recipe]) => !recipe.private && !name.startsWith('_'))
        .toSorted(([a], [b]) => Number(b === dump.first) - Number(a === dump.first))
        .map(([name, recipe]) => ({
            source: 'just',
            label: name,
            command: `just ${name}`,
            detail: recipe.doc ?? undefined,
            promptArgs: recipe.parameters.some((p) => p.default === null && p.kind === 'singular'),
        }));
}

async function packageRunner(root: string): Promise<string> {
    const lock = await firstExisting(root, ['bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock']);
    if (lock?.startsWith('bun')) return 'bun run';
    if (lock === 'pnpm-lock.yaml') return 'pnpm';
    return lock === 'yarn.lock' ? 'yarn' : 'npm run';
}

function scriptsOf(text: string | undefined): [string, string][] {
    if (!text) return [];
    const parsed: unknown = jsonc.parse(text);
    if (!parsed || typeof parsed !== 'object' || !('scripts' in parsed)) return [];
    const scripts = parsed.scripts;
    if (!scripts || typeof scripts !== 'object') return [];
    return Object.entries(scripts).map(([name, body]): [string, string] => [name, Array.isArray(body) ? body.join(' && ') : String(body)]);
}

async function packageTasks(root: string): Promise<Task[]> {
    const scripts = scriptsOf(await readText(join(root, 'package.json')));
    if (scripts.length === 0) return [];
    const runner = await packageRunner(root);
    const source = runner.split(' ')[0];
    return scripts.map(([name, body]) => ({ source, label: name, command: `${runner} ${name}`, detail: body }));
}

async function composerTasks(root: string): Promise<Task[]> {
    const scripts = scriptsOf(await readText(join(root, 'composer.json')));
    return scripts.map(([name, body]) => ({ source: 'composer', label: name, command: `composer run-script ${name}`, detail: body }));
}

async function makeTasks(root: string): Promise<Task[]> {
    const name = await firstExisting(root, ['GNUmakefile', 'makefile', 'Makefile']);
    const text = name && (await readText(join(root, name)));
    if (!text) return [];
    const targets = new Set<string>();
    for (const match of text.matchAll(/^([\w.-]+)\s*:(?!=)/gm)) {
        if (!match[1].startsWith('.')) targets.add(match[1]);
    }
    return [...targets].map((target) => ({ source: 'make', label: target, command: `make ${target}` }));
}

async function cargoTasks(root: string): Promise<Task[]> {
    if (!(await exists(join(root, 'Cargo.toml')))) return [];
    return ['build', 'test', 'run', 'clippy'].map((sub) => ({ source: 'cargo', label: `cargo ${sub}`, command: `cargo ${sub}` }));
}

async function goTasks(root: string): Promise<Task[]> {
    if (!(await exists(join(root, 'go.mod')))) return [];
    return ['build', 'test'].map((sub) => ({ source: 'go', label: `go ${sub}`, command: `go ${sub} ./...` }));
}

interface VsCodeTask {
    label?: string;
    type?: string;
    command?: string;
    args?: (string | { value: string })[];
    detail?: string;
    options?: { cwd?: string };
}

const quote = (arg: string) => (/^[\w./:=@%+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`);

async function vscodeTasks(root: string): Promise<Task[]> {
    const text = await readText(join(root, '.vscode', 'tasks.json'));
    if (!text) return [];
    const parsed = jsonc.parse(text, [], { allowTrailingComma: true }) as { tasks?: VsCodeTask[] } | undefined;
    return (parsed?.tasks ?? [])
        .filter((t) => (t.type === 'shell' || t.type === 'process') && t.command)
        .map((t) => {
            const args = (t.args ?? []).map((a) => quote(typeof a === 'string' ? a : a.value));
            const command = [t.command ?? '', ...args].join(' ');
            const cwd = t.options?.cwd?.replaceAll('${workspaceFolder}', root);
            return { source: 'tasks.json', label: t.label ?? command, command, detail: t.detail, cwd };
        });
}

/** Tasks found in the workspace root, grouped by where they come from. */
export async function detectTasks(root: string): Promise<Task[]> {
    const detectors = [justTasks, packageTasks, makeTasks, cargoTasks, goTasks, composerTasks, vscodeTasks];
    const results = await Promise.allSettled(detectors.map((detect) => detect(root)));
    return results.flatMap((r) => {
        if (r.status === 'fulfilled') return r.value;
        console.warn('task detection failed', r.reason);
        return [];
    });
}

async function runTask(task: Task, root: string): Promise<void> {
    let command = task.command;
    if (task.promptArgs) {
        const args = await showInputBox({ title: task.command, prompt: `Arguments for ${task.command}`, placeholder: 'Arguments' });
        if (args === undefined) return;
        if (args.trim()) command = `${command} ${args.trim()}`;
    }
    lastTask = { ...task, command, promptArgs: false };
    const recent = await loadState<string[]>(recentKey(root), []);
    saveState(recentKey(root), [taskId(task), ...recent.filter((id) => id !== taskId(task))].slice(0, RECENT_LIMIT));
    await executeCommand('workbench.action.terminal.new', { cwd: task.cwd ?? root, command, name: task.label });
}

function toItems(tasks: Task[], recent: string[]): TaskItem[] {
    const byId = new Map(tasks.map((t) => [taskId(t), t]));
    const recentTasks = recent.flatMap((id) => byId.get(id) ?? []);
    const item = (task: Task, separator: string | undefined): TaskItem => ({ label: task.label, description: task.command, detail: task.detail, separator, task });
    const items = recentTasks.map((task, i) => item(task, i === 0 ? 'recently used' : undefined));
    const rest = tasks.filter((t) => !recentTasks.includes(t));
    for (const [source, group] of Object.entries(Object.groupBy(rest, (t) => t.source))) {
        group?.forEach((task, i) => items.push(item(task, i === 0 ? source : undefined)));
    }
    return items;
}

/** Quick pick of every detected task. Running one opens a terminal named after it. */
export async function pickAndRunTask(): Promise<void> {
    const root = workspaceRoot();
    if (!root) {
        notify.info('Open a folder to run its tasks.');
        return;
    }
    const [tasks, recent] = await Promise.all([detectTasks(root), loadState<string[]>(recentKey(root), [])]);
    if (tasks.length === 0) {
        notify.info('No tasks found. Tiny VSC detects justfile, package.json, Makefile, Cargo.toml, go.mod, composer.json and .vscode/tasks.json.');
        return;
    }
    const picked = await showQuickPick<TaskItem>({ placeholder: 'Select the task to run', items: toItems(tasks, recent), matchOnDescription: true });
    if (picked) await runTask(picked.task, root);
}

export async function reRunTask(): Promise<void> {
    const root = workspaceRoot();
    if (lastTask && root) {
        await executeCommand('workbench.action.terminal.new', { cwd: lastTask.cwd ?? root, command: lastTask.command, name: lastTask.label });
        return;
    }
    const recent = root ? await loadState<string[]>(recentKey(root), []) : [];
    const task = root && recent[0] ? (await detectTasks(root)).find((t) => taskId(t) === recent[0]) : undefined;
    if (task && root) await runTask(task, root);
    else await pickAndRunTask();
}
