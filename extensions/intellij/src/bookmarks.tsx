import * as monaco from 'monaco-editor';
import { createEffect, createRoot, createSignal, For, on, Show } from 'solid-js';
import { registerEditorContribution, trackLineMarkers } from '@/editor/contributions';
import { allDocuments } from '@/editor/documents';
import { activeCodeEditor, activeInput, openFile } from '@/editor/editors';
import { registerCommands } from '@/lib/commands';
import { keybindingFor, registerDefaultKeybindings } from '@/lib/keybindings';
import { basename, dirname, relative } from '@/lib/paths';
import { loadState, saveState } from '@/lib/storage';
import { showContextMenu } from '@/workbench/contextmenu';
import { notify } from '@/workbench/notifications';
import { type QuickPickItem, showQuickPick } from '@/workbench/quickinput';
import { Codicon, EmptyState, FileIcon, ViewSection } from '@/workbench/ui';
import { registerExplorerSection } from '@/views/explorer/Explorer';
import { workspaceRoot } from '@/workspace';

interface Bookmark {
    path: string;
    line: number;
    mnemonic?: string;
}

interface TrackedModel {
    path: string;
    /** Decoration ids in the same order as `bookmarks`. */
    decorations: string[];
    bookmarks: Bookmark[];
}

const MNEMONICS = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const [bookmarks, setBookmarks] = createSignal<Bookmark[]>([]);
const tracked = new Map<monaco.editor.ITextModel, TrackedModel>();
let storageKey: string | undefined;

function persist(list: Bookmark[]) {
    setBookmarks(list);
    if (storageKey) saveState(storageKey, list);
}

function decorationFor(bookmark: Bookmark): monaco.editor.IModelDeltaDecoration {
    return {
        range: new monaco.Range(bookmark.line, 1, bookmark.line, 1),
        options: {
            isWholeLine: true,
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            glyphMarginClassName: bookmark.mnemonic ? `bookmark-glyph bookmark-mnemonic bookmark-mnemonic-${bookmark.mnemonic}` : 'bookmark-glyph codicon codicon-bookmark',
            glyphMarginHoverMessage: { value: bookmark.mnemonic ? `Bookmark ${bookmark.mnemonic}` : 'Bookmark' },
            overviewRuler: { color: { id: 'editorInfo.foreground' }, position: monaco.editor.OverviewRulerLane.Left },
        },
    };
}

/** Redraws the bookmark glyphs of one model from the bookmark list. */
function render(model: monaco.editor.ITextModel, state: TrackedModel) {
    state.bookmarks = bookmarks().filter((b) => b.path === state.path);
    state.decorations = model.deltaDecorations(state.decorations, state.bookmarks.map(decorationFor));
}

/** Reads the lines back from the decorations after an edit moved them. */
function syncLines(model: monaco.editor.ITextModel, state: TrackedModel) {
    const moved = new Map<Bookmark, number>();
    for (const [index, id] of state.decorations.entries()) {
        const range = model.getDecorationRange(id);
        const bookmark = state.bookmarks[index];
        if (range && bookmark && range.startLineNumber !== bookmark.line) moved.set(bookmark, range.startLineNumber);
    }
    if (moved.size === 0) return;
    const seen = new Set<string>();
    const next = bookmarks().flatMap((b) => {
        const line = moved.get(b) ?? b.line;
        const key = `${b.path}:${line}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ ...b, line }];
    });
    persist(next);
}

function pathOfModel(model: monaco.editor.ITextModel): string | undefined {
    return allDocuments().find((d) => d.model === model)?.path;
}

function track(model: monaco.editor.ITextModel) {
    if (tracked.has(model)) return;
    const path = pathOfModel(model);
    if (!path) return;
    trackLineMarkers(tracked, model, { path, decorations: [], bookmarks: [] }, { sync: syncLines, render });
}

function redrawAll() {
    for (const [model, state] of tracked) render(model, state);
}

function activeLocation(): { path: string; line: number } | undefined {
    const editor = activeCodeEditor();
    const input = activeInput();
    const line = editor?.getPosition()?.lineNumber;
    if (input?.kind !== 'file' || !line || input.path.startsWith('untitled:')) return undefined;
    return { path: input.path, line };
}

function toggle() {
    const location = activeLocation();
    if (!location) return;
    const existing = bookmarks().find((b) => b.path === location.path && b.line === location.line);
    persist(existing ? bookmarks().filter((b) => b !== existing) : [...bookmarks(), location]);
}

async function toggleMnemonic() {
    const location = activeLocation();
    if (!location) return;
    const existing = bookmarks().find((b) => b.path === location.path && b.line === location.line);
    const used = new Map(bookmarks().flatMap((b) => (b.mnemonic ? [[b.mnemonic, b] as const] : [])));
    const items: (QuickPickItem & { mnemonic?: string })[] = MNEMONICS.map((m) => {
        const owner = used.get(m);
        return { label: m, mnemonic: m, description: owner ? `${basename(owner.path)}:${owner.line}` : undefined, picked: owner === existing && owner !== undefined };
    });
    if (existing) items.unshift({ label: 'Remove Bookmark', icon: 'trash', alwaysShow: true });
    const picked = await showQuickPick({ placeholder: 'Choose a mnemonic (0-9, A-Z) for the bookmark on this line', items });
    if (!picked) return;
    const rest = bookmarks().filter((b) => b !== existing && (!picked.mnemonic || b.mnemonic !== picked.mnemonic));
    if (!picked.mnemonic) return persist(rest);
    persist([...rest, { ...location, mnemonic: picked.mnemonic }]);
}

async function reveal(bookmark: Bookmark) {
    await openFile(bookmark.path, { selection: { line: bookmark.line } });
}

function jumpToMnemonic(mnemonic?: unknown) {
    const target = bookmarks().find((b) => b.mnemonic === String(mnemonic).toUpperCase());
    if (target) void reveal(target);
    else notify.info(`No bookmark with mnemonic ${String(mnemonic)}.`);
}

function bookmarkPreview(bookmark: Bookmark): string {
    const doc = allDocuments().find((d) => d.path === bookmark.path);
    if (!doc || bookmark.line > doc.model.getLineCount()) return '';
    return doc.model.getLineContent(bookmark.line).trim();
}

async function listBookmarks() {
    const root = workspaceRoot();
    const items = bookmarks().map((b) => ({
        label: `${b.mnemonic ? `[${b.mnemonic}] ` : ''}${basename(b.path)}:${b.line}`,
        description: root ? (relative(root, dirname(b.path)) ?? dirname(b.path)) : dirname(b.path),
        detail: bookmarkPreview(b) || undefined,
        fileIcon: basename(b.path),
        bookmark: b,
    }));
    if (items.length === 0) {
        notify.info(`No bookmarks. Toggle one with ${keybindingFor('bookmarks.toggle') ?? 'Toggle Bookmark'}.`);
        return;
    }
    const picked = await showQuickPick({ placeholder: 'Go to bookmark', items, matchOnDescription: true });
    if (picked) await reveal(picked.bookmark);
}

function BookmarksSection() {
    const sorted = () => bookmarks().toSorted((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
    const menu = (event: MouseEvent, bookmark: Bookmark) =>
        showContextMenu(event, [
            { label: 'Go to Bookmark', run: () => reveal(bookmark) },
            { label: 'Remove Bookmark', run: () => persist(bookmarks().filter((b) => b !== bookmark)) },
            { separator: true },
            { label: 'Remove All Bookmarks', run: () => persist([]) },
        ]);
    return (
        <ViewSection title="Bookmarks" open={false} badge={sorted().length} actions={[{ icon: 'clear-all', title: 'Remove All Bookmarks', run: () => persist([]) }]}>
            <Show when={sorted().length > 0} fallback={<EmptyState>No bookmarks. Press {keybindingFor('bookmarks.toggle') ?? 'Toggle Bookmark'} in the editor to toggle one.</EmptyState>}>
                <div class="list bookmarks-list" role="listbox" tabIndex={0}>
                    <For each={sorted()}>
                        {(bookmark) => (
                            <div class="list-row bookmark-row" onClick={() => void reveal(bookmark)} onContextMenu={(e) => menu(e, bookmark)} title={bookmark.path}>
                                <Show when={bookmark.mnemonic} fallback={<Codicon name="bookmark" class="bookmark-row-icon" />}>
                                    <span class="bookmark-row-mnemonic">{bookmark.mnemonic}</span>
                                </Show>
                                <FileIcon name={basename(bookmark.path)} />
                                <span class="bookmark-row-name">{basename(bookmark.path)}</span>
                                <span class="bookmark-row-line">:{bookmark.line}</span>
                                <span class="bookmark-row-preview">{bookmarkPreview(bookmark)}</span>
                                <button type="button" class="action-button bookmark-row-remove" title="Remove Bookmark" onClick={(e) => {
                                    e.stopPropagation();
                                    persist(bookmarks().filter((b) => b !== bookmark));
                                }}>
                                    <Codicon name="close" />
                                </button>
                            </div>
                        )}
                    </For>
                </div>
            </Show>
        </ViewSection>
    );
}

function installMnemonicStyles() {
    const style = document.createElement('style');
    style.textContent = MNEMONICS.map((m) => `.bookmark-mnemonic-${m}::before { content: '${m}'; }`).join('\n');
    document.head.append(style);
}

function registerBookmarkCommands() {
    registerCommands([
        { id: 'bookmarks.toggle', title: 'Toggle Bookmark', category: 'Bookmarks', icon: 'bookmark', run: toggle },
        { id: 'bookmarks.toggleMnemonic', title: 'Toggle Bookmark with Mnemonic', category: 'Bookmarks', run: toggleMnemonic },
        { id: 'bookmarks.jumpToMnemonic', title: 'Go to Mnemonic Bookmark', category: 'Bookmarks', palette: false, run: jumpToMnemonic },
        { id: 'bookmarks.list', title: 'Show Bookmarks', category: 'Bookmarks', run: listBookmarks },
        { id: 'bookmarks.clearAll', title: 'Remove All Bookmarks', category: 'Bookmarks', run: () => persist([]) },
    ]);
    // VS Code keeps F3 for Find Next and Alt+F3 for the next change, so bookmarks use the keys of the popular Bookmarks extension.
    registerDefaultKeybindings([
        { key: 'mod+alt+k', command: 'bookmarks.toggle', when: 'editorTextFocus' },
        { key: 'mod+alt+shift+k', command: 'bookmarks.toggleMnemonic', when: 'editorTextFocus' },
        { key: 'mod+alt+j', command: 'bookmarks.list' },
    ]);
}

/** IntelliJ-style bookmarks with mnemonics 0-9 and A-Z, glyphs that follow edits, and a BOOKMARKS explorer section. */
export function registerBookmarks(): void {
    installMnemonicStyles();
    registerBookmarkCommands();
    registerEditorContribution((editor) => {
        // Code editors start without a glyph margin, and VS Code always shows one for bookmarks and breakpoints.
        editor.updateOptions({ glyphMargin: true });
        const attach = () => {
            const model = editor.getModel();
            if (model) track(model);
        };
        attach();
        const subscription = editor.onDidChangeModel(attach);
        return () => subscription.dispose();
    });
    registerExplorerSection({ id: 'bookmarks', title: 'Bookmarks', order: 20, open: false, icon: 'bookmark', component: BookmarksSection });
    createRoot(() => {
        createEffect(
            on(workspaceRoot, async (root) => {
                storageKey = root ? `bookmarks:${root}` : undefined;
                setBookmarks(storageKey ? await loadState<Bookmark[]>(storageKey, []) : []);
                redrawAll();
            }),
        );
        createEffect(on(bookmarks, redrawAll, { defer: true }));
    });
}
