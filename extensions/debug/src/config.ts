import * as jsonc from 'jsonc-parser';
import { activeCodeEditor, activeInput, openFile } from '@/editor/editors';
import { basename, dirname, extname, join, relative } from '@/lib/paths';
import { isMac, isWindows } from '@/lib/platform';
import { call } from '@/lib/rpc';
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

const TEMPLATES: { label: string; config: LaunchConfig }[] = [
    { label: 'Python Debugger: Current File', config: { name: 'Python Debugger: Current File', type: 'debugpy', request: 'launch', program: '${file}', console: 'integratedTerminal' } },
    { label: 'Python Debugger: Module', config: { name: 'Python Debugger: Module', type: 'debugpy', request: 'launch', module: 'mymodule', console: 'integratedTerminal' } },
    { label: 'Python Debugger: Remote Attach', config: { name: 'Python Debugger: Remote Attach', type: 'debugpy', request: 'attach', connect: { host: 'localhost', port: 5678 }, pathMappings: [{ localRoot: '${workspaceFolder}', remoteRoot: '.' }] } },
    { label: 'Go: Launch Package', config: { name: 'Launch Package', type: 'go', request: 'launch', mode: 'auto', program: '${fileDirname}' } },
    { label: 'Go: Launch Test', config: { name: 'Launch Test', type: 'go', request: 'launch', mode: 'test', program: '${fileDirname}' } },
    { label: 'Go: Connect to Server', config: { name: 'Connect to Server', type: 'go', request: 'attach', mode: 'remote', host: '127.0.0.1', port: 2345 } },
    { label: 'Node.js: Launch Program', config: { name: 'Launch Program', type: 'node', request: 'launch', program: '${file}', skipFiles: ['<node_internals>/**'] } },
    { label: 'PHP: Listen for Xdebug', config: { name: 'Listen for Xdebug', type: 'php', request: 'launch', port: 9003 } },
];

function templateText(configs: LaunchConfig[]): string {
    const body = JSON.stringify({ version: '0.2.0', configurations: configs }, null, 4);
    return `{\n    // Use IntelliSense to learn about possible attributes.\n    // Hover to view descriptions of existing attributes.\n${body.slice(2)}\n`;
}

/** Appends a configuration template to launch.json, creating the file when needed, and opens it. */
export async function addConfiguration(): Promise<void> {
    const root = workspaceRoot();
    if (!root) throw new Error('Open a folder to add a launch configuration.');
    const picked = await showQuickPick({ placeholder: 'Select a configuration to add', items: TEMPLATES.map((t) => ({ ...t, icon: 'debug-alt' })) });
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

/** Opens launch.json, creating it with a template for the active file when it is missing. */
export async function openLaunchJson(): Promise<void> {
    const root = workspaceRoot();
    if (!root) throw new Error('Open a folder to configure debugging.');
    const file = await readLaunchFile(root);
    if (!file.exists) {
        const languageId = activeCodeEditor()?.getModel()?.getLanguageId();
        await call('fs.createDir', { path: dirname(file.path) });
        await call('fs.writeFile', { path: file.path, content: templateText([dynamicConfigurations(languageId)[0]]) });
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
    if (name.startsWith('input:') || name.startsWith('command:') || name.startsWith('config:')) throw new UnsupportedVariableError(name);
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

/** Replaces `${...}` variables in a configuration. Rejects with a readable error for unsupported ones. */
export async function resolveConfiguration(config: LaunchConfig): Promise<LaunchConfig> {
    const prepared = { ...config };
    if (prepared.module === '${command:pickModule}') {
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
    };
    return substitute(prepared, ctx) as LaunchConfig;
}
