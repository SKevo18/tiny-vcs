import * as monaco from 'monaco-editor';
import { globToRegExp } from '../../../lib/glob';
import { fileUri, join } from '../../../lib/paths';
import { call, on, RpcError } from '../../../lib/rpc';
import { loadState, saveState } from '../../../lib/storage';
import { workspaceRoot } from '../../../workspace';
import type { FileChangeDto, FileStatDto } from '../dto';
import { activateById } from './activation';
import type { HostConnection } from './connection';
import { stateKey } from './hosts';
import { gitFileBase64 } from './git-api';

function fsError(name: string, message: string): Error {
    const error = new Error(message);
    error.name = name;
    return error;
}

function pathOf(uri: string): string {
    const parsed = monaco.Uri.parse(uri);
    if (parsed.scheme !== 'file') throw fsError('Unavailable', `Tiny VSC only has the file system of 'file' URIs, not '${parsed.scheme}'`);
    return parsed.fsPath;
}

/** Runs a core file call and turns its errors into the names `FileSystemError` uses. */
async function fsCall<T>(method: string, params: object, uri: string): Promise<T> {
    try {
        return await call<T>(method, params);
    } catch (err) {
        if (err instanceof RpcError) {
            const code = err.code.toLowerCase();
            if (code.includes('notfound')) throw fsError('FileNotFound', `${uri} does not exist`);
            if (code.includes('exists')) throw fsError('FileExists', `${uri} already exists`);
            if (code.includes('permission') || code.includes('denied')) throw fsError('NoPermissions', err.message);
        }
        throw err;
    }
}

interface CoreStat {
    kind: 'file' | 'dir' | 'other';
    size: number;
    mtime: number;
    symlink: boolean;
}

function fileType(kind: string, symlink: boolean): number {
    const base = kind === 'dir' ? 2 : kind === 'file' ? 1 : 0;
    return symlink ? base | 64 : base;
}

async function stat(uri: string): Promise<FileStatDto> {
    const result = await fsCall<CoreStat | null>('fs.stat', { path: pathOf(uri) }, uri);
    if (!result) throw fsError('FileNotFound', `${uri} does not exist`);
    return { type: fileType(result.kind, result.symlink), ctime: result.mtime, mtime: result.mtime, size: result.size };
}

async function exists(path: string): Promise<boolean> {
    return (await call<unknown>('fs.stat', { path })) !== null;
}

function installFileSystem(connection: HostConnection) {
    connection.rpc.handle('$fsStat', stat);
    connection.rpc.handle('$fsReadDirectory', async (uri: string) => {
        const entries = await fsCall<{ name: string; kind: string; symlink: boolean }[]>('fs.readDir', { path: pathOf(uri) }, uri);
        return entries.map((e) => [e.name, fileType(e.kind, e.symlink)]);
    });
    connection.rpc.handle('$fsReadFile', (uri: string) => (uri.startsWith('git:') ? gitFileBase64(uri) : fsCall<string>('fs.readBinary', { path: pathOf(uri) }, uri)));
    connection.rpc.handle('$fsWriteFile', (uri: string, base64: string) => fsCall('exthost.writeBinary', { path: pathOf(uri), base64 }, uri));
    connection.rpc.handle('$fsCreateDirectory', (uri: string) => fsCall('fs.createDir', { path: pathOf(uri) }, uri));
    connection.rpc.handle('$fsDelete', async (uri: string, options: { useTrash?: boolean }) => {
        if (!(await exists(pathOf(uri)))) throw fsError('FileNotFound', `${uri} does not exist`);
        await fsCall('fs.delete', { path: pathOf(uri), useTrash: options.useTrash === true }, uri);
    });
    connection.rpc.handle('$fsRename', async (from: string, to: string, options: { overwrite?: boolean }) => {
        if (!options.overwrite && (await exists(pathOf(to)))) throw fsError('FileExists', `${to} already exists`);
        await fsCall('fs.rename', { from: pathOf(from), to: pathOf(to), overwrite: options.overwrite === true }, from);
    });
    connection.rpc.handle('$fsCopy', async (from: string, to: string, options: { overwrite?: boolean }) => {
        if (!options.overwrite && (await exists(pathOf(to)))) throw fsError('FileExists', `${to} already exists`);
        await fsCall('fs.copy', { from: pathOf(from), to: pathOf(to), overwrite: options.overwrite === true }, from);
    });
}

interface GlobDto {
    base?: string;
    pattern: string;
}

function matcher(glob: GlobDto, root: string): (relative: string) => boolean {
    const regex = globToRegExp(glob.pattern, !glob.pattern.includes('/'));
    if (!glob.base) return (relative) => regex.test(relative);
    const base = glob.base.replaceAll('\\', '/').replace(/\/$/, '');
    const prefix = base.startsWith(root) ? base.slice(root.length).replace(/^\//, '') : undefined;
    if (prefix === undefined) return () => false;
    return (relative) => (prefix === '' ? regex.test(relative) : relative.startsWith(`${prefix}/`) && regex.test(relative.slice(prefix.length + 1)));
}

async function findFiles(include: GlobDto, exclude: GlobDto | null, maxResults: number | null): Promise<string[]> {
    const root = workspaceRoot();
    if (!root) return [];
    const files = await call<string[]>('index.list', { root });
    const prefix = root.endsWith('/') ? root : `${root}/`;
    const included = matcher(include, root);
    const excluded = exclude ? matcher(exclude, root) : () => false;
    const result: string[] = [];
    for (const file of files) {
        const relative = file.startsWith(prefix) ? file.slice(prefix.length) : file;
        if (!included(relative) || excluded(relative)) continue;
        result.push(fileUri(join(root, relative)));
        if (maxResults !== null && result.length >= maxResults) break;
    }
    return result;
}

const watching = new Set<HostConnection>();
let subscribed = false;

const CHANGE_TYPES: Record<string, 1 | 2 | 3> = { create: 2, modify: 1, remove: 3, rename: 2 };

function watchFiles(connection: HostConnection) {
    watching.add(connection);
    connection.onDispose(() => watching.delete(connection));
    if (subscribed) return;
    subscribed = true;
    on<{ changes: { path: string; kind: string }[] }>('fs.changed', ({ changes }) => {
        const dtos: FileChangeDto[] = changes.map((c) => ({ uri: fileUri(c.path), type: CHANGE_TYPES[c.kind] ?? 1 }));
        for (const host of watching) if (!host.exited) host.rpc.notify('$fsChanged', dtos);
    });
}

const storageQueues = new Map<string, Promise<void>>();

/** Updates one field of a stored object. Updates of a key run in order so none overwrites another. */
function updateStored(key: string, field: string, value: unknown): Promise<void> {
    const run = async () => {
        const next = { ...(await loadState<Record<string, unknown>>(key, {})) };
        if (value === null || value === undefined) delete next[field];
        else next[field] = value;
        saveState(key, next);
    };
    const queued = (storageQueues.get(key) ?? Promise.resolve()).then(run);
    storageQueues.set(key, queued);
    return queued;
}

export function installWorkspace(connection: HostConnection): void {
    installFileSystem(connection);
    connection.rpc.handle('$findFiles', findFiles);
    connection.rpc.handle('$watchFiles', () => watchFiles(connection));
    connection.rpc.handle('$storageSet', (scope: 'global' | 'workspace', id: string, key: string, value: unknown) => {
        const storage = stateKey(scope, id);
        if (storage) void updateStored(storage, key, value);
    });
    connection.rpc.handle('$secretSet', (id: string, key: string, value: string | null) => updateStored(`exthost.secrets.${id}`, key, value));
    connection.rpc.handle('$activateExtension', (id: string) => activateById(id));
}
