import { globToRegExp } from '../../../lib/glob';
import type { ConfigurationDto, DocumentDto, FileChangeDto, FileStatDto } from '../dto';
import { RemoteError } from '../protocol';
import { affects, ConfigurationModel, type Inspection } from './configuration';
import { fromWorkspaceEdit } from './convert';
import { documents, setSaveHook, type TextDocument } from './documents';
import { type Event, EventEmitter } from './events';
import { initData, rpc } from './host';
import { RelativePattern, type WorkspaceEdit } from './types';
import { ConfigurationTarget, FileSystemError, type FileType } from './ui-types';
import { Uri } from './uri';

export interface WorkspaceFolder {
    readonly uri: Uri;
    readonly name: string;
    readonly index: number;
}

let folders: WorkspaceFolder[] = [];

export function workspaceFolders(): WorkspaceFolder[] | undefined {
    return folders.length ? folders : undefined;
}

export function getWorkspaceFolder(uri: Uri): WorkspaceFolder | undefined {
    const path = uri.path.replace(/\/$/, '');
    return folders.find((f) => path === f.uri.path || path.startsWith(`${f.uri.path.replace(/\/$/, '')}/`));
}

export function asRelativePath(pathOrUri: string | Uri, includeWorkspaceFolder?: boolean): string {
    const uri = typeof pathOrUri === 'string' ? (pathOrUri.includes('://') ? Uri.parse(pathOrUri) : Uri.file(pathOrUri)) : pathOrUri;
    const folder = getWorkspaceFolder(uri);
    if (!folder) return typeof pathOrUri === 'string' ? pathOrUri : uri.fsPath;
    const rel = uri.path.slice(folder.uri.path.replace(/\/$/, '').length + 1);
    return (includeWorkspaceFolder ?? folders.length > 1) ? `${folder.name}/${rel}` : rel;
}

let configuration: ConfigurationModel;
const configurationChanged = new EventEmitter<{ affectsConfiguration(section: string, scope?: unknown): boolean }>();
export const onDidChangeConfiguration = configurationChanged.event;

/** A setting's current value, for runtime code that reads one key without a `WorkspaceConfiguration`. */
export function configurationValue(key: string): unknown {
    return configuration.get(key);
}

function scopeLanguage(scope: unknown): string | undefined {
    if (!scope || typeof scope !== 'object') return undefined;
    if ('languageId' in scope && typeof scope.languageId === 'string') return scope.languageId;
    if ('uri' in scope && Uri.isUri(scope.uri)) return documents.get(scope.uri.toString())?.languageId;
    return Uri.isUri(scope) ? documents.get(scope.toString())?.languageId : undefined;
}

function updateTarget(key: string, target: ConfigurationTarget | boolean | null | undefined): 'user' | 'workspace' {
    if (target === true || target === ConfigurationTarget.Global) return 'user';
    if (target === false || target === ConfigurationTarget.Workspace || target === ConfigurationTarget.WorkspaceFolder) return 'workspace';
    return configuration.hasWorkspaceValue(key) ? 'workspace' : 'user';
}

/** VS Code's `WorkspaceConfiguration`. The section's values are also readable as properties. */
export function getConfiguration(section?: string, scope?: unknown): Record<string, unknown> {
    const languageId = scopeLanguage(scope);
    const full = (key: string) => (section ? `${section}.${key}` : key);
    const values = section ? configuration.get(section, languageId) : configuration.get('', languageId);
    const api = {
        get: <T>(key: string, defaultValue?: T): T | undefined => {
            const value = configuration.get(full(key), languageId) as T | undefined;
            return value === undefined ? defaultValue : structuredClone(value);
        },
        has: (key: string) => configuration.has(full(key)),
        inspect: (key: string): Inspection => configuration.inspect(full(key), languageId),
        update: async (key: string, value: unknown, target?: ConfigurationTarget | boolean | null) => {
            await rpc().request('$updateConfiguration', full(key), value ?? null, updateTarget(full(key), target));
        },
    };
    const object: Record<string, unknown> = typeof values === 'object' && values !== null && !Array.isArray(values) ? structuredClone(values as Record<string, unknown>) : {};
    return Object.assign(object, api);
}

function acceptConfiguration(data: ConfigurationDto) {
    const next = new ConfigurationModel(data);
    const changed = next.changedKeys(configuration);
    configuration = next;
    if (changed.length) configurationChanged.fire({ affectsConfiguration: (section: string) => affects(changed, section) });
}

export interface GlobDto {
    base?: string;
    pattern: string;
}

export type GlobPattern = string | RelativePattern;

function globDto(pattern: GlobPattern): GlobDto {
    return typeof pattern === 'string' ? { pattern } : { base: pattern.base, pattern: pattern.pattern };
}

export async function findFiles(include: GlobPattern, exclude?: GlobPattern | null, maxResults?: number): Promise<Uri[]> {
    const uris = await rpc().request<string[]>('$findFiles', globDto(include), exclude ? globDto(exclude) : null, maxResults ?? null);
    return uris.map((u) => Uri.parse(u));
}

function matcher(pattern: GlobPattern): (uri: Uri) => boolean {
    const dto = globDto(pattern);
    const regex = globToRegExp(dto.pattern, !dto.pattern.includes('/'));
    if (dto.base) {
        const base = dto.base.replaceAll('\\', '/').replace(/\/$/, '');
        return (uri) => uri.path.startsWith(`${base}/`) && regex.test(uri.path.slice(base.length + 1));
    }
    return (uri) => regex.test(uri.path) || regex.test(asRelativePath(uri, false));
}

const watchers = new Set<(changes: FileChangeDto[]) => void>();
let watching = false;

export function createFileSystemWatcher(pattern: GlobPattern, ignoreCreate = false, ignoreChange = false, ignoreDelete = false) {
    const created = new EventEmitter<Uri>();
    const changed = new EventEmitter<Uri>();
    const deleted = new EventEmitter<Uri>();
    const matches = matcher(pattern);
    const listener = (changes: FileChangeDto[]) => {
        for (const change of changes) {
            const uri = Uri.parse(change.uri);
            if (!matches(uri)) continue;
            if (change.type === 2 && !ignoreCreate) created.fire(uri);
            else if (change.type === 1 && !ignoreChange) changed.fire(uri);
            else if (change.type === 3 && !ignoreDelete) deleted.fire(uri);
        }
    };
    watchers.add(listener);
    if (!watching) {
        watching = true;
        rpc().notify('$watchFiles');
    }
    return {
        ignoreCreateEvents: ignoreCreate,
        ignoreChangeEvents: ignoreChange,
        ignoreDeleteEvents: ignoreDelete,
        onDidCreate: created.event,
        onDidChange: changed.event,
        onDidDelete: deleted.event,
        dispose: () => {
            watchers.delete(listener);
            created.dispose();
            changed.dispose();
            deleted.dispose();
        },
    };
}

const FS_ERRORS: Record<string, true> = { FileNotFound: true, FileExists: true, FileNotADirectory: true, FileIsADirectory: true, NoPermissions: true, Unavailable: true };

async function fsCall<T>(method: string, ...args: unknown[]): Promise<T> {
    try {
        return await rpc().request<T>(method, ...args);
    } catch (err) {
        if (err instanceof RemoteError && Object.hasOwn(FS_ERRORS, err.name)) throw new FileSystemError(err.message, err.name);
        throw err;
    }
}

function toBase64(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

/** Bytes for an extension. A Buffer in the Node host, like VS Code, which extensions call `toString()` on. A worker has no Buffer. */
export function toExtensionBytes(bytes: Uint8Array): Uint8Array {
    return typeof Buffer === 'undefined' ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function fromBase64(text: string): Uint8Array {
    return toExtensionBytes(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
}

export const fs = {
    stat: (uri: Uri) => fsCall<FileStatDto>('$fsStat', uri.toString()),
    readDirectory: (uri: Uri) => fsCall<[string, FileType][]>('$fsReadDirectory', uri.toString()),
    createDirectory: (uri: Uri) => fsCall<void>('$fsCreateDirectory', uri.toString()),
    readFile: async (uri: Uri) => fromBase64(await fsCall<string>('$fsReadFile', uri.toString())),
    writeFile: (uri: Uri, content: Uint8Array) => fsCall<void>('$fsWriteFile', uri.toString(), toBase64(content)),
    delete: (uri: Uri, options?: { recursive?: boolean; useTrash?: boolean }) => fsCall<void>('$fsDelete', uri.toString(), options ?? {}),
    rename: (source: Uri, target: Uri, options?: { overwrite?: boolean }) => fsCall<void>('$fsRename', source.toString(), target.toString(), options ?? {}),
    copy: (source: Uri, target: Uri, options?: { overwrite?: boolean }) => fsCall<void>('$fsCopy', source.toString(), target.toString(), options ?? {}),
    isWritableFileSystem: (scheme: string) => (scheme === 'file' ? true : undefined),
};

export async function openTextDocument(arg?: Uri | string | { language?: string; content?: string; encoding?: string }): Promise<TextDocument> {
    let uri: string;
    if (arg === undefined || (typeof arg === 'object' && !Uri.isUri(arg))) {
        const options = (arg ?? {}) as { language?: string; content?: string };
        uri = await rpc().request<string>('$openUntitledDocument', options.language ?? 'plaintext', options.content ?? '');
    } else {
        uri = await rpc().request<string>('$openTextDocument', (typeof arg === 'string' ? Uri.file(arg) : arg).toString());
    }
    const document = documents.get(uri);
    if (!document) throw new Error(`Cannot open ${uri}`);
    return document;
}

export async function applyEdit(edit: WorkspaceEdit): Promise<boolean> {
    return rpc().request<boolean>('$applyWorkspaceEdit', fromWorkspaceEdit(edit));
}

export async function saveAll(includeUntitled?: boolean): Promise<boolean> {
    return rpc().request<boolean>('$saveAll', includeUntitled === true);
}

const willSave = new EventEmitter<unknown>();
const foldersChanged = new EventEmitter<{ added: readonly WorkspaceFolder[]; removed: readonly WorkspaceFolder[] }>();
export const onWillSaveTextDocument: Event<unknown> = willSave.event;
export const onDidChangeWorkspaceFolders = foldersChanged.event;

export function installWorkspaceHandlers(): void {
    const init = initData();
    folders = init.workspaceFolders.map((f, index) => ({ uri: Uri.parse(f.uri), name: f.name, index }));
    configuration = new ConfigurationModel(init.configuration);
    setSaveHook((document) => rpc().request<boolean>('$saveDocument', document.uri.toString()));
    rpc().handle('$acceptConfiguration', acceptConfiguration);
    rpc().handle('$fsChanged', (changes: FileChangeDto[]) => {
        for (const watcher of watchers) watcher(changes);
    });
    rpc().handle('$acceptDocument', (dto: DocumentDto) => void documents.open(dto));
}
