import { createSignal } from 'solid-js';
import type { Repository } from '@ext/git/src/repository';
import type { GroupId, Resource, ResourceGroup, ViewMode } from './model';

export type Row =
    | { kind: 'group'; key: string; repo: Repository; group: ResourceGroup; depth: 0; collapsed: boolean }
    | { kind: 'folder'; key: string; repo: Repository; groupId: GroupId; path: string; label: string; depth: number; resources: Resource[]; collapsed: boolean }
    | { kind: 'resource'; key: string; resource: Resource; depth: number };

const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());

export function toggleCollapsed(key: string): void {
    setCollapsed((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
    });
}

export function isCollapsed(key: string): boolean {
    return collapsed().has(key);
}

export function setRowCollapsed(key: string, value: boolean): void {
    if (collapsed().has(key) === value) return;
    toggleCollapsed(key);
}

export function groupKey(repo: Repository, group: GroupId): string {
    return `${repo.root}\0${group}`;
}

export function resourceKey(resource: Resource): string {
    return `${resource.repo.root}\0${resource.group}\0${resource.path}`;
}

interface FolderNode {
    name: string;
    path: string;
    folders: Map<string, FolderNode>;
    files: Resource[];
    all: Resource[];
}

function buildTree(resources: Resource[]): FolderNode {
    const root: FolderNode = { name: '', path: '', folders: new Map(), files: [], all: [] };
    for (const resource of resources) {
        const parts = resource.path.split('/');
        let node = root;
        node.all.push(resource);
        for (const part of parts.slice(0, -1)) {
            const path = node.path ? `${node.path}/${part}` : part;
            let child = node.folders.get(part);
            if (!child) {
                child = { name: part, path, folders: new Map(), files: [], all: [] };
                node.folders.set(part, child);
            }
            child.all.push(resource);
            node = child;
        }
        node.files.push(resource);
    }
    return root;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function emitTree(node: FolderNode, repo: Repository, groupId: GroupId, depth: number, out: Row[], closed: ReadonlySet<string>) {
    for (const start of [...node.folders.values()].toSorted((a, b) => byName(a.name, b.name))) {
        let folder = start;
        let label = folder.name;
        while (folder.files.length === 0 && folder.folders.size === 1) {
            const [only] = folder.folders.values();
            folder = only;
            label = `${label}/${folder.name}`;
        }
        const key = `${repo.root}\0${groupId}\0${folder.path}/`;
        const isCollapsed = closed.has(key);
        out.push({ kind: 'folder', key, repo, groupId, path: folder.path, label, depth, resources: folder.all, collapsed: isCollapsed });
        if (!isCollapsed) emitTree(folder, repo, groupId, depth + 1, out, closed);
    }
    const files = node.files.toSorted((a, b) => byName(a.path.slice(a.path.lastIndexOf('/') + 1), b.path.slice(b.path.lastIndexOf('/') + 1)));
    for (const resource of files) out.push({ kind: 'resource', key: resourceKey(resource), resource, depth });
}

/** Flattens the groups of a repository into visible rows, honoring collapsed groups and folders. */
export function buildRows(repo: Repository, groups: ResourceGroup[], mode: ViewMode): Row[] {
    const closed = collapsed();
    const out: Row[] = [];
    for (const group of groups) {
        const key = groupKey(repo, group.id);
        const isCollapsed = closed.has(key);
        out.push({ kind: 'group', key, repo, group, depth: 0, collapsed: isCollapsed });
        if (isCollapsed) continue;
        if (mode === 'tree') emitTree(buildTree(group.resources), repo, group.id, 1, out, closed);
        else for (const resource of group.resources) out.push({ kind: 'resource', key: resourceKey(resource), resource, depth: 1 });
    }
    return out;
}

/** Resources a row stands for. Groups and folders stand for everything inside them. */
export function rowResources(row: Row): Resource[] {
    if (row.kind === 'resource') return [row.resource];
    if (row.kind === 'folder') return row.resources;
    return row.group.resources;
}
