import * as jsonc from 'jsonc-parser';
import { activeCodeEditor, activeInput, openFile } from '@/editor/editors';
import { contributedDebugger, contributedDebuggers, snippetValue } from '@/extensions/contributions/debuggers';
import { activateDebuggers, provideDebugConfigurations } from '@/extensions/host/main/debug';
import { executeCommand } from '@/lib/commands';
import { basename, dirname, extname, fileUri, join, relative } from '@/lib/paths';
import { isMac, isWindows } from '@/lib/platform';
import { call } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { showInputBox, showQuickPick } from '@/workbench/quickinput';
import { workspaceRoot } from '@/workspace';

export interface LaunchConfig {
    type: string;
    request: 'launch' | 'attach';
    name: string;
    [key: string]: unknown;
}

export interface LaunchFile {
    path: string;
    exists: boolean;
    configurations: LaunchConfig[];
}

export function launchJsonPath(root: string): string {
    return join(root, '.vscode', 'launch.json');
}

function isConfig(value: unknown): value is LaunchConfig {
    if (typeof value !== 'object' || value === null) return false;
    const record = value as Record<string, unknown>;
    return typeof record.type === 'string' && typeof record.name === 'string' && (record.request === 'launch' || record.request === 'attach');
}

/** Merges the `osx`, `linux` or `windows` block of a configuration into it, like VS Code does. */
function platformMerged(config: LaunchConfig): LaunchConfig {
    const key = isMac ? 'osx' : isWindows ? 'windows' : 'linux';
    const { osx: _osx, linux: _linux, windows: _windows, ...rest } = config;
    const overlay = config[key];
    return typeof overlay === 'object' && overlay !== null ? { ...rest, ...overlay } : { ...rest };
}

export async function readLaunchFile(root: string): Promise<LaunchFile> {
    const path = launchJsonPath(root);
    let content: string;
    try {
        const file = await call<{ content: string; binary: boolean }>('fs.readFile', { path });
        content = file.content;
    } catch {
        // A folder without launch.json simply has no saved configurations.
        return { path, exists: false, configurations: [] };
    }
    const parsed = jsonc.parse(content, [], { allowTrailingComma: true }) as { configurations?: unknown[] } | undefined;
    const configurations = (parsed?.configurations ?? []).filter(isConfig).map(platformMerged);
    return { path, exists: true, configurations };
}

/** Configurations for the active file when launch.json has none, like VS Code's dynamic configurations. */
export function dynamicConfigurations(languageId: string | undefined): LaunchConfig[] {
    const python: LaunchConfig[] = [
        { name: 'Python Debugger: Current File', type: 'debugpy', request: 'launch', program: '${file}', console: 'integratedTerminal' },
        { name: 'Python Debugger: Module', type: 'debugpy', request: 'launch', module: '${command:pickModule}', console: 'integratedTerminal' },
    ];
    const go: LaunchConfig[] = [
        { name: 'Go: Launch Package', type: 'go', request: 'launch', mode: 'debug', program: '${fileDirname}' },
        { name: 'Go: Test Package', type: 'go', request: 'launch', mode: 'test', program: '${fileDirname}' },
    ];
    const node: LaunchConfig[] = [{ name: 'Node.js: Launch Current File', type: 'pwa-node', request: 'launch', program: '${file}' }];
    const php: LaunchConfig[] = [{ name: 'PHP: Listen for Xdebug', type: 'php', request: 'launch', port: 9003 }];
    if (languageId === 'python') return [...python, ...go];
    if (languageId === 'go') return [...go, ...python];
    if (languageId === 'javascript' || languageId === 'typescript') return [...node, ...python, ...go];
    if (languageId === 'php') return [...php, ...python, ...go];
    return [...python, ...go, ...node, ...php];
}

interface Template {
    label: string;
    description?: string;
    config: Record<string, unknown>;
}

const TEMPLATES: Template[] = [
    { label: 'Python Debugger: Current File', config: { name: 'Python Debugger: Current File', type: 'debugpy', request: 'launch', program: '${file}', console: 'integratedTerminal' } },
    { label: 'Python Debugger: Module', config: { name: 'Python Debugger: Module', type: 'debugpy', request: 'launch', module: 'mymodule', console: 'integratedTerminal' } },
    { label: 'Python Debugger: Remote Attach', config: { name: 'Python Debugger: Remote Attach', type: 'debugpy', request: 'attach', connect: { host: 'localhost', port: 5678 }, pathMappings: [{ localRoot: '${workspaceFolder}', remoteRoot: '.' }] } },
    { label: 'Go: Launch Package', config: { name: 'Launch Package', type: 'go', request: 'launch', mode: 'auto', program: '${fileDirname}' } },
    { label: 'Go: Launch Test', config: { name: 'Launch Test', type: 'go', request: 'launch', mode: 'test', program: '${fileDirname}' } },
    { label: 'Go: Connect to Server', config: { name: 'Connect to Server', type: 'go', request: 'attach', mode: 'remote', host: '127.0.0.1', port: 2345 } },
    { label: 'Node.js: Launch Program', config: { name: 'Launch Program', type: 'node', request: 'launch', program: '${file}', skipFiles: ['<node_internals>/**'] } },
    { label: 'PHP: Listen for Xdebug', config: { name: 'Listen for Xdebug', type: 'php', request: 'launch', port: 9003 } },
];

function templateText(configs: Record<string, unknown>[]): string {
    const body = JSON.stringify({ version: '0.2.0', configurations: configs }, null, 4);
    return `{\n    // Use IntelliSense to learn about possible attributes.\n    // Hover to view descriptions of existing attributes.\n${body.slice(2)}\n`;
}

/** The configuration snippets of the debuggers extensions contribute, which replace Tiny VSC's templates of the same type. */
function templates(): Template[] {
    const withSnippets = contributedDebuggers().filter((d) => d.configurationSnippets.length > 0);
    const replaced = new Set(withSnippets.map((d) => d.type));
    const contributed = withSnippets.flatMap((d) => d.configurationSnippets.map((s) => ({ label: s.label, description: s.description ?? d.label, config: snippetValue(s.body) as Record<string, unknown> })));
    return [...TEMPLATES.filter((t) => !replaced.has(String(t.config.type))), ...contributed];
}

/** Appends a configuration template to launch.json, creating the file when needed, and opens it. */
export async function addConfiguration(): Promise<void> {
    const root = workspaceRoot();
    if (!root) throw new Error('Open a folder to add a launch configuration.');
    const picked = await showQuickPick({ placeholder: 'Select a configuration to add', matchOnDescription: true, items: templates().map((t) => ({ ...t, icon: 'debug-alt' })) });
    if (!picked) return;
    const file = await readLaunchFile(root);
    if (!file.exists) {
        await call('fs.createDir', { path: dirname(file.path) });
        await call('fs.writeFile', { path: file.path, content: templateText([picked.config]) });
    } else {
        const { content } = await call<{ content: string }>('fs.readFile', { path: file.path });
        const parsed = jsonc.parse(content) as { configurations?: unknown[] } | undefined;
        const index = parsed?.configurations?.length ?? 0;
        const edits = jsonc.modify(content, ['configurations', index], picked.config, { formattingOptions: { insertSpaces: true, tabSize: 4 } });
        await call('fs.writeFile', { path: file.path, content: jsonc.applyEdits(content, edits) });
    }
    await openFile(file.path);
}

/** Initial configurations of the extension debugger for a language, from its providers or else from its manifest. */
async function initialConfigurations(languageId: string | undefined, root: string): Promise<Record<string, unknown>[]> {
    const entry = contributedDebuggers().find((d) => d.label && languageId !== undefined && d.languages.includes(languageId));
    if (!entry) return [];
    await activateDebuggers('onDebugInitialConfigurations');
    const provided = await provideDebugConfigurations(entry.type, fileUri(root), 1);
    return provided.length ? provided : entry.initialConfigurations;
}

/** Opens launch.json, creating it with a template for the active file when it is missing. */
export async function openLaunchJson(): Promise<void> {
    const root = workspaceRoot();
    if (!root) throw new Error('Open a folder to configure debugging.');
    const file = await readLaunchFile(root);
    if (!file.exists) {
        const languageId = activeCodeEditor()?.getModel()?.getLanguageId();
        const fromExtension = await initialConfigurations(languageId, root);
        await call('fs.createDir', { path: dirname(file.path) });
        await call('fs.writeFile', { path: file.path, content: templateText(fromExtension.length ? fromExtension : [dynamicConfigurations(languageId)[0]]) });
    }
    await openFile(file.path);
}

interface VariableContext {
    root: string | undefined;
    file: string | undefined;
    line: number | undefined;
    selectedText: string | undefined;
    env: Record<string, string>;
    home: string | undefined;
    /** Results of the commands of `${command:...}` variables. */
    commands: ReadonlyMap<string, string>;
}

export class UnsupportedVariableError extends Error {
    constructor(variable: string) {
        super(`The variable \${${variable}} is not supported in Tiny VSC launch configurations.`);
        this.name = 'UnsupportedVariableError';
    }
}

function fileVariable(name: string, ctx: VariableContext): string | undefined {
    const file = ctx.file;
    if (!file) throw new Error(`\${${name}} needs an open file. Open the file to debug first.`);
    const base = basename(file);
    const ext = extname(file);
    const values: Record<string, string> = {
        file,
        fileBasename: base,
        fileBasenameNoExtension: ext ? base.slice(0, base.length - ext.length) : base,
        fileExtname: ext,
        fileDirname: dirname(file),
        fileDirnameBasename: basename(dirname(file)),
        relativeFile: (ctx.root && relative(ctx.root, file)) || file,
        relativeFileDirname: (ctx.root && relative(ctx.root, dirname(file))) || dirname(file),
    };
    return values[name];
}

function substituteOne(name: string, ctx: VariableContext): string {
    if (name.startsWith('env:')) return ctx.env[name.slice(4)] ?? '';
    if (name.startsWith('command:')) return ctx.commands.get(name.slice('command:'.length)) ?? '';
    if (name.startsWith('config:')) {
        const value = setting<unknown>(name.slice('config:'.length));
        return value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
    }
    if (name.startsWith('input:')) throw new UnsupportedVariableError(name);
    switch (name) {
        case 'workspaceFolder':
        case 'workspaceRoot':
        case 'cwd':
            if (!ctx.root) throw new Error(`\${${name}} needs an open folder.`);
            return ctx.root;
        case 'workspaceFolderBasename':
            return ctx.root ? basename(ctx.root) : '';
        case 'userHome':
            return ctx.home ?? '';
        case 'pathSeparator':
        case '/':
            return isWindows ? '\\' : '/';
        case 'lineNumber':
            return String(ctx.line ?? 1);
        case 'selectedText':
            return ctx.selectedText ?? '';
        default: {
            const value = fileVariable(name, ctx);
            if (value === undefined) throw new UnsupportedVariableError(name);
            return value;
        }
    }
}

function substitute(value: unknown, ctx: VariableContext): unknown {
    if (typeof value === 'string') return value.replaceAll(/\$\{([^}]+)\}/g, (_match, name: string) => substituteOne(name, ctx));
    if (Array.isArray(value)) return value.map((v) => substitute(v, ctx));
    if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, ctx)]));
    return value;
}

/** Runs the command of each `${command:name}` variable once. A debugger's `variables` map such names to command ids. */
async function commandValues(text: string, config: LaunchConfig): Promise<Map<string, string>> {
    const values = new Map<string, string>();
    for (const [, name] of text.matchAll(/\$\{command:([^}]+)\}/g)) {
        if (values.has(name)) continue;
        // The commands usually ask the user something, so they run one after the other.
        const value = await executeCommand(contributedDebugger(config.type)?.variables[name] ?? name, config);
        if (value === undefined || value === null) throw new Error('cancelled');
        values.set(name, String(value));
    }
    return values;
}

/** Replaces `${...}` variables in a configuration. Rejects with a readable error for unsupported ones. */
export async function resolveConfiguration(config: LaunchConfig): Promise<LaunchConfig> {
    const prepared = { ...config };
    if (prepared.module === '${command:pickModule}' && !contributedDebugger(config.type)?.variables.pickModule) {
        const input = activeInput();
        const guess = input?.kind === 'file' ? basename(input.path).replace(/\.py$/, '') : '';
        const module = await showInputBox({ prompt: 'Enter a Python module or package name', value: guess, validate: (v) => (v.trim() ? undefined : 'Enter a module name') });
        if (module === undefined) throw new Error('cancelled');
        prepared.module = module.trim();
    }
    const editor = activeCodeEditor();
    const model = editor?.getModel();
    const selection = editor?.getSelection();
    const input = activeInput();
    const text = JSON.stringify(prepared);
    const env = text.includes('${env:') ? await call<Record<string, string>>('proc.env') : {};
    const info = text.includes('${userHome}') ? await call<{ home: string | null }>('app.info') : undefined;
    const ctx: VariableContext = {
        root: workspaceRoot(),
        file: input?.kind === 'file' && !input.path.startsWith('untitled:') ? input.path : undefined,
        line: editor?.getPosition()?.lineNumber,
        selectedText: model && selection ? model.getValueInRange(selection) : undefined,
        env,
        home: info?.home ?? undefined,
        commands: await commandValues(text, prepared),
    };
    return substitute(prepared, ctx) as LaunchConfig;
}
