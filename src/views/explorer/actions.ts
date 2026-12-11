import { createSignal } from 'solid-js';
import { closeEditor, editorState, inputPath, openFile } from '../../editor/editors';
import { copyToClipboard } from '../../lib/clipboard';
import { type Command, executeCommand, registerCommands } from '../../lib/commands';
import { errorMessage } from '../../lib/format';
import { basename, dirname, extname, join, relative } from '../../lib/paths';
import { call } from '../../lib/rpc';
import { setting } from '../../lib/settings';
import { confirm } from '../../workbench/dialog';
import { notify } from '../../workbench/notifications';
import { workspaceRoot } from '../../workspace';
import { loadChildren, revealPath, setExpanded, tree, visibleRows } from './model';

export interface EditState {
    mode: 'rename' | 'newFile' | 'newFolder';
    /** Row being renamed, or the folder that receives the new entry. */
    path: string;
}

const [selection, setSelection] = createSignal<string[]>([]);
const [focused, setFocused] = createSignal<string | undefined>();
const [editing, setEditing] = createSignal<EditState | undefined>();
const [clipboard, setClipboard] = createSignal<{ paths: string[]; cut: boolean } | undefined>();
const [compareSource, setCompareSource] = createSignal<string | undefined>();
export { clipboard, compareSource, editing, focused, selection, setEditing, setFocused, setSelection };

/** Selected paths, or the focused row when nothing is selected. */
export function targets(): string[] {
    const selected = selection();
    if (selected.length > 0) return selected;
    const focus = focused();
    return focus ? [focus] : [];
}

/** Folder that new or pasted entries go into, from the focused row. */
export function targetFolder(): string | undefined {
    const focus = focused();
    const root = workspaceRoot();
    if (!focus) return root;
    return tree.nodes[focus]?.kind === 'dir' ? focus : dirname(focus);
}

export async function startCreate(mode: 'newFile' | 'newFolder', folder = targetFolder()): Promise<void> {
    if (!folder) return;
    if (folder !== workspaceRoot()) await setExpanded(folder, true);
    setEditing({ mode, path: folder });
}

export function startRename(path = focused()): void {
    if (path && path !== workspaceRoot()) setEditing({ mode: 'rename', path });
}

function validName(name: string): string | undefined {
    if (!name.trim()) return 'A file or folder name must be provided.';
    if (/[\\:*?"<>|]/.test(name) && !name.includes('/')) return 'The name contains characters that are not allowed.';
    return undefined;
}

/** Finishes inline editing. `name` may contain `/` to create nested folders, like VS Code. */
export async function commitEdit(name: string): Promise<void> {
    const edit = editing();
    setEditing(undefined);
    if (!edit || !name.trim()) return;
    const problem = validName(name);
    if (problem) {
        notify.error(problem);
        return;
    }
    try {
        if (edit.mode === 'rename') {
            const target = join(dirname(edit.path), name);
            if (target === edit.path) return;
            await call('fs.rename', { from: edit.path, to: target });
            await renameOpenEditors(edit.path, target);
            setFocused(target);
            setSelection([target]);
        } else {
            const target = join(edit.path, ...name.split('/').filter(Boolean));
            await call(edit.mode === 'newFile' ? 'fs.createFile' : 'fs.createDir', { path: target });
            await loadChildren(dirname(target));
            const root = workspaceRoot();
            if (root) await revealPath(root, target);
            setFocused(target);
            setSelection([target]);
            if (edit.mode === 'newFile') await openFile(target);
        }
    } catch (err) {
        notify.error(errorMessage(err));
    }
}

/** Reopens editors of renamed files under their new path. */
async function renameOpenEditors(from: string, to: string) {
    for (const group of editorState.groups) {
        for (const input of group.inputs) {
            const path = inputPath(input);
            if (!path || input.kind !== 'file' || (path !== from && !path.startsWith(`${from}/`) && !path.startsWith(`${from}\\`))) continue;
            const renamed = to + path.slice(from.length);
            const wasActive = group.activeId === input.id;
            await openFile(renamed, { groupId: group.id, preserveFocus: !wasActive });
            await closeEditor(group.id, input.id, true);
        }
    }
}

/** The row that takes the focus when `path` goes away. That is the next visible row that stays, else the one before it. */
function survivingNeighbor(root: string, path: string, gone: (path: string) => boolean): string | undefined {
    const rows = visibleRows(root).map((row) => row.node.path);
    const index = rows.indexOf(path);
    if (index === -1) return undefined;
    return rows.slice(index + 1).find((p) => !gone(p)) ?? rows.slice(0, index).findLast((p) => !gone(p));
}

export async function deletePaths(paths = targets()): Promise<void> {
    const root = workspaceRoot();
    const list = paths.filter((p) => p !== root);
    if (list.length === 0) return;
    if (setting<boolean>('explorer.confirmDelete')) {
        const what = list.length === 1 ? `'${basename(list[0])}'` : `the following ${list.length} files`;
        if (!(await confirm(`Are you sure you want to delete ${what}?`, 'You can restore from the Trash.', 'Move to Trash'))) return;
    }
    const gone = (path: string) => list.some((p) => path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}\\`));
    const focus = focused();
    const next = root && focus && gone(focus) ? survivingNeighbor(root, focus, gone) : undefined;
    for (const path of list) {
        try {
            await call('fs.delete', { path, useTrash: true });
            for (const group of editorState.groups) {
                for (const input of group.inputs) {
                    const p = inputPath(input);
                    if (p === path || p?.startsWith(`${path}/`)) await closeEditor(group.id, input.id, true);
                }
            }
        } catch (err) {
            notify.error(`Failed to delete '${basename(path)}': ${errorMessage(err)}`);
        }
    }
    // Reload right away instead of waiting for the file watcher.
    await Promise.all([...new Set(list.map(dirname))].map(loadChildren));
    const current = focused();
    if (current && gone(current)) {
        setFocused(next);
        setSelection(next ? [next] : []);
    } else {
        setSelection(selection().filter((p) => !gone(p)));
    }
}

async function uniqueTarget(folder: string, name: string): Promise<string> {
    const ext = extname(name);
    const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
    let candidate = join(folder, name);
    for (let i = 1; await call<unknown>('fs.stat', { path: candidate }); i += 1) {
        candidate = join(folder, `${stem} copy${i > 1 ? ` ${i}` : ''}${ext ? `.${ext}` : ''}`);
    }
    return candidate;
}

export async function paste(folder = targetFolder()): Promise<void> {
    const clip = clipboard();
    if (!clip || !folder) return;
    for (const path of clip.paths) {
        try {
            if (clip.cut) {
                const target = join(folder, basename(path));
                if (target !== path) {
                    await call('fs.rename', { from: path, to: target });
                    await renameOpenEditors(path, target);
                }
            } else {
                await call('fs.copy', { from: path, to: await uniqueTarget(folder, basename(path)) });
            }
        } catch (err) {
            notify.error(errorMessage(err));
        }
    }
    if (clip.cut) setClipboard(undefined);
    await loadChildren(folder);
}

/** Moves dragged paths into a folder. */
export async function moveInto(paths: string[], folder: string): Promise<void> {
    const movable = paths.filter((p) => p !== folder && dirname(p) !== folder && !folder.startsWith(`${p}/`) && !folder.startsWith(`${p}\\`));
    if (movable.length === 0) return;
    if (setting<boolean>('explorer.confirmDragAndDrop') && !(await confirm(`Are you sure you want to move ${movable.length === 1 ? `'${basename(movable[0])}'` : `${movable.length} files`} into '${basename(folder)}'?`))) return;
    for (const path of movable) {
        const target = join(folder, basename(path));
        try {
            await call('fs.rename', { from: path, to: target });
            await renameOpenEditors(path, target);
        } catch (err) {
            notify.error(errorMessage(err));
        }
    }
}

/** Puts dropped files in a folder. Entries of the open folder move like a drag in the explorer, others are copied in. */
export async function dropInto(paths: string[], folder: string): Promise<void> {
    const root = workspaceRoot();
    const own = paths.filter((path) => root !== undefined && relative(root, path) !== undefined);
    const outside = paths.filter((path) => !own.includes(path));
    await moveInto(own, folder);
    for (const path of outside) {
        try {
            await call('fs.copy', { from: path, to: await uniqueTarget(folder, basename(path)) });
        } catch (err) {
            notify.error(`Failed to copy '${basename(path)}': ${errorMessage(err)}`);
        }
    }
    if (outside.length > 0) await loadChildren(folder);
}

export function registerExplorerCommands(): void {
    const commands: Command[] = [
        { id: 'explorer.newFile', title: 'New File...', category: 'File', icon: 'new-file', run: () => startCreate('newFile') },
        { id: 'explorer.newFolder', title: 'New Folder...', category: 'File', icon: 'new-folder', run: () => startCreate('newFolder') },
        { id: 'explorer.rename', title: 'Rename', category: 'File', palette: false, run: () => startRename() },
        { id: 'explorer.delete', title: 'Delete', category: 'File', palette: false, run: () => deletePaths() },
        { id: 'explorer.copy', title: 'Copy', palette: false, run: () => setClipboard({ paths: targets(), cut: false }) },
        { id: 'explorer.cut', title: 'Cut', palette: false, run: () => setClipboard({ paths: targets(), cut: true }) },
        { id: 'explorer.paste', title: 'Paste', palette: false, run: () => paste() },
        {
            id: 'copyFilePath',
            title: 'Copy Path of Active File',
            category: 'File',
            run: (path?: string) => {
                const target = path ?? targets()[0];
                if (target) void copyToClipboard(target);
            },
        },
        {
            id: 'copyRelativeFilePath',
            title: 'Copy Relative Path of Active File',
            category: 'File',
            run: (path?: string) => {
                const root = workspaceRoot();
                const target = path ?? targets()[0];
                if (target && root) void copyToClipboard(relative(root, target) ?? target);
            },
        },
        {
            id: 'revealFileInOS',
            title: 'Reveal in Finder',
            category: 'File',
            run: (path?: string) => {
                const target = path ?? targets()[0] ?? workspaceRoot();
                if (target) void call('fs.reveal', { path: target });
            },
        },
        { id: 'explorer.openToSide', title: 'Open to the Side', palette: false, run: () => targets().forEach((p) => void openFile(p, { sideBySide: true })) },
        { id: 'explorer.findInFolder', title: 'Find in Folder...', palette: false, run: () => executeCommand('workbench.action.findInFiles', { folder: targetFolder() }) },
        { id: 'explorer.openInTerminal', title: 'Open in Integrated Terminal', palette: false, run: () => executeCommand('workbench.action.terminal.new', { cwd: targetFolder() }) },
        { id: 'explorer.selectForCompare', title: 'Select for Compare', palette: false, run: () => setCompareSource(targets()[0]) },
        {
            id: 'explorer.compareWithSelected',
            title: 'Compare with Selected',
            palette: false,
            run: () => {
                const source = compareSource();
                const target = targets()[0];
                if (source && target) void executeCommand('workbench.files.action.compareFiles', source, target);
            },
        },
    ];
    registerCommands(commands);
}
