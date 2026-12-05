import { createRoot, createSignal } from 'solid-js';
import { activeCodeEditor, inputPath, inputTitle, openFile, openInputs, activateInput } from '../editor/editors';
import { bus } from '../lib/bus';
import { commandLabel, executeCommand, paletteCommands } from '../lib/commands';
import { fuzzyMatch } from '../lib/fuzzy';
import { keybindingFor } from '../lib/keybindings';
import { basename, dirname, relative, resolve } from '../lib/paths';
import { call } from '../lib/rpc';
import { loadState, saveState } from '../lib/storage';
import { filterItems, type QuickPickItem, quickAccessProviders, registerQuickAccess, showQuickPick } from '../workbench/quickinput';
import { workspaceRoot } from '../workspace';

interface FileMatch {
    path: string;
    score: number;
    positions: number[];
}

interface FileItem extends QuickPickItem {
    path: string;
}

interface CommandItem extends QuickPickItem {
    commandId: string;
}

const RECENT_LIMIT = 50;
const [recentFiles, setRecentFiles] = createSignal<string[]>([]);
let recentKey = '';

/** Loads the per-workspace list of recently opened files. */
export async function loadRecentFiles(root: string): Promise<void> {
    recentKey = `recentFiles:${root}`;
    setRecentFiles(await loadState<string[]>(recentKey, []));
}

export { recentFiles };

export function clearRecentFiles(): void {
    setRecentFiles([]);
    if (recentKey) saveState(recentKey, []);
}

export function noteRecentFile(path: string): void {
    if (!recentKey || path.startsWith('untitled:')) return;
    setRecentFiles((list) => [path, ...list.filter((p) => p !== path)].slice(0, RECENT_LIMIT));
    saveState(recentKey, recentFiles());
}

let commandHistory: string[] = [];
void loadState<string[]>('commandHistory', []).then((h) => (commandHistory = h));

function noteCommand(id: string) {
    commandHistory = [id, ...commandHistory.filter((c) => c !== id)].slice(0, 30);
    saveState('commandHistory', commandHistory);
}

/** Splits `src/app.ts:12:4` into the path query and a position. */
function parseLineSuffix(query: string): { query: string; line?: number; column?: number } {
    const match = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(query.trim());
    if (!match?.[2]) return { query: query.trim() };
    return { query: match[1], line: Number(match[2]), column: match[3] ? Number(match[3]) : undefined };
}

function fileItem(root: string, rel: string, positions: number[] = []): FileItem {
    const slash = rel.lastIndexOf('/');
    const name = rel.slice(slash + 1);
    const dir = slash === -1 ? '' : rel.slice(0, slash);
    return {
        path: resolve(root, rel),
        label: name,
        description: dir,
        fileIcon: name,
        labelHighlights: positions.filter((p) => p > slash).map((p) => p - slash - 1),
        descriptionHighlights: positions.filter((p) => p < slash),
    };
}

async function findFiles(query: string, limit = 60): Promise<FileItem[]> {
    const root = workspaceRoot();
    if (!root) return [];
    const { query: text } = parseLineSuffix(query);
    if (!text) {
        return recentFiles()
            .map((path) => ({ path, rel: relative(root, path) }))
            .filter((f): f is { path: string; rel: string } => f.rel !== undefined)
            .map((f, i) => ({ ...fileItem(root, f.rel), separator: i === 0 ? 'recently opened' : undefined }));
    }
    const matches = await call<FileMatch[]>('index.find', { root, query: text, limit });
    return matches.map((m) => fileItem(root, m.path, m.positions));
}

function openFileItem(item: QuickPickItem, query: string, sideBySide = false) {
    const { line, column } = parseLineSuffix(query);
    void openFile((item as FileItem).path, { selection: line ? { line, column } : undefined, sideBySide });
}

function commandItems(query: string): CommandItem[] {
    const all = paletteCommands().map<CommandItem>((c) => ({ commandId: c.id, label: commandLabel(c), keybinding: keybindingFor(c.id), icon: undefined }));
    if (!query.trim()) {
        const recent = commandHistory.flatMap((id) => all.filter((c) => c.commandId === id));
        const rest = all.filter((c) => !commandHistory.includes(c.commandId)).toSorted((a, b) => a.label.localeCompare(b.label));
        return [...recent.map((c, i) => ({ ...c, separator: i === 0 ? 'recently used' : undefined })), ...rest.map((c, i) => ({ ...c, separator: i === 0 && recent.length > 0 ? 'other commands' : undefined }))];
    }
    return filterItems(all, query);
}

function runCommandItem(item: QuickPickItem) {
    const id = (item as CommandItem).commandId;
    noteCommand(id);
    void executeCommand(id);
}

export function registerQuickAccessProviders(): void {
    registerQuickAccess({ prefix: '', placeholder: 'Search files by name (append : to go to line or @ to go to symbol)', help: 'Go to File', provide: (q) => findFiles(q), accept: (item, q) => openFileItem(item, q) });
    registerQuickAccess({ prefix: '>', placeholder: 'Type the name of a command to run', help: 'Show and Run Commands', provide: commandItems, accept: runCommandItem });
    registerQuickAccess({
        prefix: ':',
        placeholder: 'Type a line number, followed by an optional colon and a character number',
        help: 'Go to Line/Column',
        provide: (q) => {
            const editor = activeCodeEditor();
            const lines = editor?.getModel()?.getLineCount() ?? 0;
            const [line, column] = q.split(':').map((n) => Number.parseInt(n, 10));
            const label = Number.isNaN(line) ? `Current line: ${editor?.getPosition()?.lineNumber ?? 1}. Type a line number between 1 and ${lines} to navigate to.` : `Go to line ${line}${column ? `, character ${column}` : ''}.`;
            return [{ label, icon: 'arrow-right' }];
        },
        accept: (_, q) => {
            const editor = activeCodeEditor();
            const [line, column] = q.split(':').map((n) => Number.parseInt(n, 10));
            if (!editor || Number.isNaN(line)) return;
            editor.setPosition({ lineNumber: line, column: column || 1 });
            editor.revealLineInCenter(line);
            editor.focus();
        },
    });
    registerQuickAccess({
        prefix: '@',
        placeholder: 'Go to symbol in editor',
        help: 'Go to Symbol in Editor',
        provide: () => [{ label: 'Press Enter to open the symbol list of the current file', icon: 'symbol-class' }],
        accept: () => void executeCommand('editor.action.quickOutline'),
    });
    registerQuickAccess({
        prefix: '?',
        placeholder: 'Help',
        help: 'Help',
        provide: () => quickAccessProviders().map((p) => ({ label: p.prefix || '...', description: p.help, icon: 'info' })),
        accept: (item) => queueMicrotask(() => void executeCommand('workbench.action.quickOpen', item.label === '...' ? '' : item.label)),
    });
    createRoot(() => {
        bus.fileSaved.on(({ path }) => noteRecentFile(path));
    });
}

/** IntelliJ's Search Everywhere. Lists files, commands and open editors together. */
export function openSearchEverywhere(initial = ''): void {
    void showQuickPick<QuickPickItem & { run: () => void }>({
        title: 'Search Everywhere',
        placeholder: 'Type to search files, actions and open editors',
        value: initial,
        items: async (query) => {
            const files = (await findFiles(query, 12)).map((f, i) => ({ ...f, separator: i === 0 ? 'files' : undefined, run: () => openFileItem(f, query) }));
            const commands = commandItems(query)
                .slice(0, query ? 10 : 6)
                .map((c, i) => ({ ...c, icon: 'symbol-event', separator: i === 0 ? 'actions' : undefined, run: () => runCommandItem(c) }));
            const editors = openInputs()
                .map(({ group, input }) => ({ label: inputTitle(input), description: inputPath(input) ? dirname(inputPath(input) ?? '') : '', fileIcon: basename(inputPath(input) ?? inputTitle(input)), run: () => activateInput(group.id, input.id) }))
                .filter((e) => !query || fuzzyMatch(query, e.label))
                .slice(0, 6)
                .map((e, i) => ({ ...e, separator: i === 0 ? 'open editors' : undefined }));
            return [...files, ...commands, ...editors];
        },
        onAccept: (item) => item?.run(),
    });
}

/** IntelliJ's Recent Files (Cmd+E). */
export function openRecentFiles(): void {
    const root = workspaceRoot();
    void showQuickPick<FileItem>({
        placeholder: 'Recent files',
        items: root
            ? recentFiles()
                  .map((path) => ({ path, rel: relative(root, path) }))
                  .filter((f): f is { path: string; rel: string } => f.rel !== undefined)
                  .map((f) => fileItem(root, f.rel))
            : [],
        matchOnDescription: true,
        onAccept: (item) => {
            if (item) void openFile(item.path);
        },
    });
}
