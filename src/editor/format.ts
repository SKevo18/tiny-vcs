import * as monaco from 'monaco-editor';
import { notify } from '../workbench/notifications';
import { join } from '../lib/paths';
import { call, RpcError } from '../lib/rpc';
import { setting } from '../lib/settings';
import { workspaceRoot } from '../workspace';

interface ExternalFormatter {
    command: string;
    args: string[];
}

/** Command line formatters that read the file from stdin and print the result. */
const EXTERNAL: Record<string, (path: string, languageId: string) => ExternalFormatter> = {
    black: (path) => ({ command: 'black', args: ['--quiet', '--stdin-filename', path, '-'] }),
    ruff: (path) => ({ command: 'ruff', args: ['format', '--stdin-filename', path, '-'] }),
    prettier: (path, languageId) => ({
        command: 'prettier',
        args: [
            '--stdin-filepath',
            path,
            `--tab-width=${setting<number>('prettier.tabWidth', languageId)}`,
            `--print-width=${setting<number>('prettier.printWidth', languageId)}`,
            ...(setting<boolean>('prettier.singleQuote', languageId) ? ['--single-quote'] : []),
        ],
    }),
    gofmt: () => ({ command: 'gofmt', args: [] }),
    gofumpt: () => ({ command: 'gofumpt', args: [] }),
    goimports: () => ({ command: 'goimports', args: [] }),
    rustfmt: () => ({ command: 'rustfmt', args: ['--edition', '2024'] }),
    shfmt: () => ({ command: 'shfmt', args: [] }),
    'clang-format': (path) => ({ command: 'clang-format', args: [`--assume-filename=${path}`] }),
    taplo: () => ({ command: 'taplo', args: ['fmt', '-'] }),
    'php-cs-fixer': () => ({ command: 'php-cs-fixer', args: ['fix', '-'] }),
    csharpier: (path) => ({ command: 'csharpier', args: ['format', '--write-stdout', path] }),
};

/** VS Code formatter extension ids mapped to Tiny VSC's built-in formatters. `lsp` uses the language server. */
const VSCODE_IDS: Record<string, string> = {
    'ms-python.black-formatter': 'black',
    'charliermarsh.ruff': 'ruff',
    'esbenp.prettier-vscode': 'prettier',
    'golang.go': 'lsp',
    'rust-lang.rust-analyzer': 'lsp',
    'bmewburn.vscode-intelephense-client': 'lsp',
    'devsense.phptools-vscode': 'lsp',
    'vscode.typescript-language-features': 'lsp',
    'vscode.json-language-features': 'lsp',
    'vscode.css-language-features': 'lsp',
    'vscode.html-language-features': 'lsp',
    'redhat.vscode-yaml': 'lsp',
    'redhat.java': 'lsp',
    'ms-dotnettools.csharp': 'lsp',
    'ms-dotnettools.csdevkit': 'lsp',
    'vue.volar': 'lsp',
    'davidanson.vscode-markdownlint': 'lsp',
    'tamasfe.even-better-toml': 'taplo',
    'foxundermoon.shell-format': 'shfmt',
    'xaver.clang-format': 'clang-format',
    'csharpier.csharpier-vscode': 'csharpier',
};

/** Formatter used when `editor.defaultFormatter` is not set for a language. */
const LANGUAGE_DEFAULTS: Record<string, string> = {
    go: 'lsp-or:gofmt',
    rust: 'lsp-or:rustfmt',
    python: 'lsp',
};

function formatterId(languageId: string): string {
    const configured = setting<string | null>('editor.defaultFormatter', languageId) ?? '';
    if (configured) return VSCODE_IDS[configured.toLowerCase()] ?? configured;
    return LANGUAGE_DEFAULTS[languageId] ?? 'lsp';
}

async function resolveCommand(command: string): Promise<string | undefined> {
    const root = workspaceRoot();
    if (root) {
        const local = join(root, 'node_modules', '.bin', command);
        const stat = await call<{ kind: string } | null>('fs.stat', { path: local });
        if (stat) return local;
    }
    return (await call<string | null>('proc.which', { command })) ?? undefined;
}

async function runExternal(model: monaco.editor.ITextModel, path: string, id: string): Promise<string | undefined> {
    const spec = EXTERNAL[id]?.(path, model.getLanguageId());
    if (!spec) throw new Error(`unknown formatter ${id}`);
    const command = await resolveCommand(spec.command);
    if (!command) throw new RpcError('notInstalled', `${spec.command} is not installed`);
    const result = await call<{ code: number | null; stdout: string; stderr: string }>('proc.run', {
        command,
        args: spec.args,
        cwd: workspaceRoot() ?? undefined,
        stdin: model.getValue(),
        timeoutMs: 20_000,
    });
    if (result.code !== 0) throw new Error(result.stderr.trim() || `${spec.command} exited with ${result.code}`);
    return result.stdout;
}

function hasProvider(model: monaco.editor.ITextModel): boolean {
    const editor = monaco.editor.getEditors().find((e) => e.getModel() === model);
    return Boolean(editor?.getAction('editor.action.formatDocument')?.isSupported());
}

async function runProvider(model: monaco.editor.ITextModel): Promise<boolean> {
    const editor = monaco.editor.getEditors().find((e) => e.getModel() === model);
    const action = editor?.getAction('editor.action.formatDocument');
    if (!action?.isSupported()) return false;
    await action.run();
    return true;
}

/** Replaces the model text with minimal edits so cursors and undo history survive. */
export function applyText(model: monaco.editor.ITextModel, text: string): void {
    const current = model.getValue();
    if (current === text) return;
    let start = 0;
    const max = Math.min(current.length, text.length);
    while (start < max && current.charCodeAt(start) === text.charCodeAt(start)) start += 1;
    let endCurrent = current.length;
    let endText = text.length;
    while (endCurrent > start && endText > start && current.charCodeAt(endCurrent - 1) === text.charCodeAt(endText - 1)) {
        endCurrent -= 1;
        endText -= 1;
    }
    const from = model.getPositionAt(start);
    const to = model.getPositionAt(endCurrent);
    model.pushEditOperations([], [{ range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column), text: text.slice(start, endText) }], () => null);
}

/** Formats a document with the configured formatter. Reports failures as notifications. */
export async function formatDocument(model: monaco.editor.ITextModel, path: string, quiet = false): Promise<void> {
    const id = formatterId(model.getLanguageId());
    if (id === 'none') return;
    try {
        if (id === 'lsp') {
            await runProvider(model);
            return;
        }
        if (id.startsWith('lsp-or:')) {
            if (hasProvider(model) && (await runProvider(model))) return;
            const formatted = await runExternal(model, path, id.slice('lsp-or:'.length));
            if (formatted !== undefined) applyText(model, formatted);
            return;
        }
        const formatted = await runExternal(model, path, id);
        if (formatted !== undefined) applyText(model, formatted);
    } catch (err) {
        if (quiet && err instanceof RpcError && err.code === 'notInstalled') return;
        notify.error(`Formatting failed: ${err instanceof Error ? err.message : String(err)}`);
    }
}

export function availableFormatters(): string[] {
    return ['lsp', ...Object.keys(EXTERNAL)];
}
