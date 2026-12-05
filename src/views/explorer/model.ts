import { batch, createMemo, createRoot } from 'solid-js';
import { globToRegExp } from '../../lib/glob';
import { createStore, produce } from 'solid-js/store';
import { basename, dirname, join, relative } from '../../lib/paths';
import { call, on } from '../../lib/rpc';
import { setting } from '../../lib/settings';
import { decorationFor } from '../../workbench/decorations';
import { workspaceRoot } from '../../workspace';

export interface TreeNode {
    path: string;
    name: string;
    kind: 'file' | 'dir' | 'other';
    symlink: boolean;
    /** Where a symlink points, as stored in the link. */
    symlinkTarget?: string;
    /** Hard link count of a file, on Unix. */
    links?: number;
    readonly?: boolean;
    /** Child paths, once loaded. */
    children?: string[];
    expanded: boolean;
}

export interface Row {
    node: TreeNode;
    depth: number;
    /** Paths of a compacted folder chain shown on this row, root-most first. */
    chain: TreeNode[];
}

interface DirEntry {
    name: string;
    kind: 'file' | 'dir' | 'other';
    symlink: boolean;
    symlinkTarget?: string;
    links?: number;
    readonly?: boolean;
}

const [tree, setTree] = createStore<{ nodes: Record<string, TreeNode> }>({ nodes: {} });
export { tree };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const excludeMatchers = createRoot(() =>
    createMemo(() =>
        Object.entries(setting<Record<string, boolean>>('files.exclude'))
            .filter(([, enabled]) => enabled === true)
            .map(([glob]) => globToRegExp(glob)),
    ),
);

function isExcluded(path: string): boolean {
    const root = workspaceRoot();
    const rel = root ? relative(root, path) : undefined;
    if (rel === undefined) return false;
    return excludeMatchers().some((re) => re.test(rel));
}

function sortEntries(entries: DirEntry[]): DirEntry[] {
    const order = setting<string>('explorer.sortOrder');
    return entries.toSorted((a, b) => {
        const aDir = a.kind === 'dir';
        const bDir = b.kind === 'dir';
        if (order !== 'mixed' && aDir !== bDir) return (order === 'filesFirst' ? aDir : bDir) ? 1 : -1;
        if (order === 'type') {
            const byType = collator.compare(a.name.split('.').pop() ?? '', b.name.split('.').pop() ?? '');
            if (byType !== 0) return byType;
        }
        return collator.compare(a.name, b.name);
    });
}

export function ensureRoot(root: string): void {
    if (tree.nodes[root]) return;
    setTree('nodes', root, { path: root, name: basename(root), kind: 'dir', symlink: false, expanded: true });
    void loadChildren(root);
}

/** Loads (or reloads) a folder's children, keeping the state of children that still exist. */
export async function loadChildren(path: string): Promise<void> {
    let entries: DirEntry[];
    try {
        entries = await call<DirEntry[]>('fs.readDir', { path });
    } catch (err) {
        // The folder vanished between the change event and the read. Its parent reload removes it.
        console.debug(`cannot read ${path}`, err);
        return;
    }
    const children = sortEntries(entries)
        .map((entry) => ({ ...entry, path: join(path, entry.name) }))
        .filter((entry) => !isExcluded(entry.path));
    batch(() => {
        setTree(
            'nodes',
            produce((nodes) => {
                const previous = new Set(nodes[path]?.children ?? []);
                for (const child of children) {
                    previous.delete(child.path);
                    const existing = nodes[child.path];
                    const info = { kind: child.kind, symlink: child.symlink, symlinkTarget: child.symlinkTarget, links: child.links, readonly: child.readonly };
                    if (existing) Object.assign(existing, info);
                    else nodes[child.path] = { path: child.path, name: child.name, ...info, expanded: false };
                }
                for (const removed of previous) removeSubtree(nodes, removed);
                if (nodes[path]) nodes[path].children = children.map((c) => c.path);
            }),
        );
    });
}

function removeSubtree(nodes: Record<string, TreeNode>, path: string) {
    for (const child of nodes[path]?.children ?? []) removeSubtree(nodes, child);
    delete nodes[path];
}

export async function setExpanded(path: string, expanded: boolean): Promise<void> {
    const node = tree.nodes[path];
    if (!node || node.kind !== 'dir') return;
    setTree('nodes', path, 'expanded', expanded);
    if (!expanded) return;
    if (!node.children) await loadChildren(path);
    await expandSingleChildChain(path);
}

/** With compact folders, expands a folder's single-child folder chain so it shows as one row with its contents. */
async function expandSingleChildChain(path: string): Promise<void> {
    if (!setting<boolean>('explorer.compactFolders')) return;
    let current = tree.nodes[path];
    while (current?.children?.length === 1) {
        const only = tree.nodes[current.children[0]];
        if (only?.kind !== 'dir') return;
        setTree('nodes', only.path, 'expanded', true);
        if (!only.children) await loadChildren(only.path);
        current = tree.nodes[only.path];
    }
}

const EXPAND_ALL_CAP = 2000;

/** True when no folder below the root is expanded. */
export function allCollapsed(root: string): boolean {
    return (tree.nodes[root]?.children ?? []).every((child) => !tree.nodes[child]?.expanded);
}

/** Expands folders breadth first, loading lazily, skipping gitignored folders and stopping after a cap. */
export async function expandAll(root: string): Promise<void> {
    let queue = [...(tree.nodes[root]?.children ?? [])];
    let count = 0;
    while (queue.length > 0 && count < EXPAND_ALL_CAP) {
        const folders = queue.filter((path) => tree.nodes[path]?.kind === 'dir' && !decorationFor(path, true)?.faded).slice(0, EXPAND_ALL_CAP - count);
        count += folders.length;
        await Promise.all(
            folders.map(async (path) => {
                setTree('nodes', path, 'expanded', true);
                if (!tree.nodes[path]?.children) await loadChildren(path);
            }),
        );
        queue = folders.flatMap((path) => tree.nodes[path]?.children ?? []);
    }
}

export function collapseAll(root: string): void {
    setTree(
        'nodes',
        produce((nodes) => {
            for (const node of Object.values(nodes)) if (node.path !== root) node.expanded = false;
        }),
    );
}

/** Expands every ancestor of `path` so it becomes visible. */
export async function revealPath(root: string, path: string): Promise<void> {
    const rel = relative(root, path);
    if (rel === undefined) return;
    let current = root;
    for (const part of rel.split('/').slice(0, -1)) {
        current = join(current, part);
        if (!tree.nodes[current]) await loadChildren(dirname(current));
        await setExpanded(current, true);
    }
    if (!tree.nodes[path]) await loadChildren(dirname(path));
    if (tree.nodes[path]?.kind === 'dir' && tree.nodes[path]?.expanded) await expandSingleChildChain(path);
}

/** Visible rows in display order. Single-child folder chains collapse into one row when enabled. */
export function visibleRows(root: string): Row[] {
    const rows: Row[] = [];
    const compact = setting<boolean>('explorer.compactFolders');
    const visit = (path: string, depth: number) => {
        const node = tree.nodes[path];
        if (!node?.children) return;
        for (const childPath of node.children) {
            let child = tree.nodes[childPath];
            if (!child) continue;
            const chain = [child];
            while (compact && child.kind === 'dir' && child.expanded && child.children?.length === 1) {
                const only = tree.nodes[child.children[0]];
                if (!only || only.kind !== 'dir') break;
                child = only;
                chain.push(child);
            }
            rows.push({ node: child, depth, chain });
            if (child.kind === 'dir' && child.expanded) visit(child.path, depth + 1);
        }
    };
    visit(root, 0);
    return rows;
}

/** Reloads the parent folders of changed paths that are currently loaded. */
on<{ root: string; changes: { path: string; kind: string }[]; overflow: boolean }>('fs.changed', ({ changes, overflow }) => {
    const root = workspaceRoot();
    if (!root) return;
    if (overflow) {
        for (const node of Object.values(tree.nodes)) if (node.children) void loadChildren(node.path);
        return;
    }
    const parents = new Set<string>();
    for (const change of changes) {
        if (change.kind === 'modify') continue;
        const parent = dirname(change.path);
        if (tree.nodes[parent]?.children) parents.add(parent);
    }
    for (const parent of parents) void loadChildren(parent);
});
