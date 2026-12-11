import { createMemo, For, Show } from 'solid-js';
import { registerCommand } from '../lib/commands';
import { registerDefaultKeybindings } from '../lib/keybindings';
import { basename, dirname, join, relative } from '../lib/paths';
import { call } from '../lib/rpc';
import { type MenuItem, showMenuAt } from '../workbench/contextmenu';
import { Codicon, FileIcon } from '../workbench/ui';
import { workspaceRoot } from '../workspace';
import { openFile } from './editors';

interface DirEntry {
    name: string;
    kind: 'file' | 'dir' | 'other';
}

interface Segment {
    name: string;
    path: string;
    isFile: boolean;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

async function folderItems(folder: string, x: number, y: number): Promise<MenuItem[]> {
    let entries: DirEntry[] = [];
    try {
        entries = await call<DirEntry[]>('fs.readDir', { path: folder });
    } catch (err) {
        // An unreadable folder shows as an empty dropdown with a note instead of failing the click.
        console.debug(`cannot read ${folder}`, err);
        return [{ label: 'Cannot read folder', disabled: true }];
    }
    const sorted = entries.toSorted((a, b) => (a.kind === 'dir') === (b.kind === 'dir') ? collator.compare(a.name, b.name) : a.kind === 'dir' ? -1 : 1);
    const root = workspaceRoot();
    const items: MenuItem[] = [];
    if (dirname(folder) !== folder && (!root || relative(root, folder) !== '')) {
        items.push({ label: '..', icon: 'arrow-up', title: dirname(folder), run: () => void openFolderDropdown(dirname(folder), x, y) }, { separator: true });
    }
    for (const entry of sorted) {
        const path = join(folder, entry.name);
        items.push(
            entry.kind === 'dir'
                ? { label: entry.name, icon: 'folder', title: path, run: () => void openFolderDropdown(path, x, y) }
                : { label: entry.name, fileIcon: entry.name, title: path, run: () => void openFile(path) },
        );
    }
    if (sorted.length === 0) items.push({ label: 'Empty folder', disabled: true });
    return items;
}

/** Shows the entries of a folder as a dropdown. Folders navigate into the dropdown and files open. */
async function openFolderDropdown(folder: string, x: number, y: number): Promise<void> {
    showMenuAt(x, y, await folderItems(folder, x, y));
}

function openSegmentDropdown(segment: Segment, element: HTMLElement): void {
    const rect = element.getBoundingClientRect();
    void openFolderDropdown(dirname(segment.path), rect.left, rect.bottom);
}

function onSegmentKey(event: KeyboardEvent, segment: Segment) {
    const element = event.currentTarget as HTMLElement;
    const move = (sibling: Element | null | undefined) => (sibling as HTMLElement | null)?.focus();
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') openSegmentDropdown(segment, element);
    else if (event.key === 'ArrowLeft') move(element.previousElementSibling?.previousElementSibling);
    else if (event.key === 'ArrowRight') move(element.nextElementSibling?.nextElementSibling);
    else if (event.key === 'Escape') element.blur();
    else return;
    event.preventDefault();
}

export function Breadcrumbs(props: { path: string }) {
    const segments = createMemo<Segment[]>(() => {
        const root = workspaceRoot();
        const rel = root ? relative(root, props.path) : undefined;
        const inRoot = root !== undefined && rel !== undefined && rel !== '';
        const parts = (inRoot ? rel : props.path).split(/[\\/]/).filter(Boolean);
        let current = inRoot ? root : props.path.startsWith('/') ? '/' : '';
        return parts.map((name, index) => {
            current = current ? join(current, name) : name;
            return { name, path: current, isFile: index === parts.length - 1 };
        });
    });
    return (
        <div class="breadcrumbs" role="navigation" aria-label="Breadcrumbs">
            <For each={segments()}>
                {(segment, index) => (
                    <>
                        <Show when={index() > 0}>
                            <Codicon name="chevron-right" class="breadcrumb-separator" />
                        </Show>
                        <span
                            class="breadcrumb-item"
                            tabIndex={0}
                            role="button"
                            title={segment.path}
                            onClick={(e) => openSegmentDropdown(segment, e.currentTarget)}
                            onKeyDown={(e) => onSegmentKey(e, segment)}
                        >
                            <Show when={segment.isFile} fallback={<Codicon name="folder" class="breadcrumb-folder-icon" />}>
                                <FileIcon name={basename(segment.path)} />
                            </Show>
                            {segment.name}
                        </span>
                    </>
                )}
            </For>
        </div>
    );
}

registerCommand({
    id: 'breadcrumbs.focusAndSelect',
    title: 'Focus and Select Breadcrumbs',
    category: 'View',
    run: () => {
        const last = [...document.querySelectorAll<HTMLElement>('.editor-group.active .breadcrumbs .breadcrumb-item')].at(-1);
        if (!last) return;
        last.focus();
        last.click();
    },
});

registerDefaultKeybindings([{ key: 'mod+shift+.', command: 'breadcrumbs.focusAndSelect' }]);
