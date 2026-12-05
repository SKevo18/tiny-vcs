import { call, RpcError } from '../lib/rpc';
import type { ExtensionManifest } from './manifest';
import { type ExtensionDescription, getExtension, installExtension, removeExtension } from './registry';

/** An extension folder as the `extensions` service reports it. */
export interface InstalledExtension {
    id: string;
    path: string;
    manifest: ExtensionManifest;
}

export type Compatibility = 'declarative' | 'web' | 'node';

/** One result of an Open VSX search. */
export interface OpenVsxExtension {
    namespace: string;
    name: string;
    version: string;
    displayName?: string;
    description?: string;
    downloadCount?: number;
    averageRating?: number;
    files?: { icon?: string };
}

export interface OpenVsxSearchResult {
    offset: number;
    totalSize: number;
    extensions: OpenVsxExtension[];
}

export interface OpenVsxDetails {
    metadata: OpenVsxExtension & { publishedBy?: { loginName?: string }; repository?: string; license?: string };
    readme: string | null;
    changelog: string | null;
}

/** Where users of a deprecated extension should go instead. `id` is set when the replacement is an extension. */
export interface Replacement {
    id?: string;
    displayName?: string;
    url?: string;
}

/** The newest release of an extension on Open VSX. */
export interface OpenVsxLatest {
    namespace: string;
    name: string;
    version: string;
    preRelease: boolean;
    deprecated: boolean;
    replacement?: Replacement;
}

/** An entry of VS Code's list of deprecated extensions. `settings` name editor settings that replace it. */
export interface Deprecation {
    replacement?: Replacement;
    settings?: string[];
    /** Markdown explaining what to use instead. */
    additionalInfo?: string;
}

/** VS Code's marketplace control list, with lowercase ids. */
export interface ControlList {
    malicious: readonly string[];
    deprecated: ReadonlyMap<string, Deprecation>;
}

/**
 * How Tiny VSC runs an extension. Declarative ones only contribute data. Like VS Code desktop, an extension with a
 * `main` entry runs in the Node extension host even when it also has a `browser` entry, and only browser-only
 * extensions run in a web worker.
 */
export function compatibility(manifest: ExtensionManifest): Compatibility {
    if (manifest.main) return 'node';
    return manifest.browser ? 'web' : 'declarative';
}

function toDescription(installed: InstalledExtension): ExtensionDescription {
    return { id: installed.id, manifest: installed.manifest, kind: 'user', path: installed.path };
}

/** The extension source for installed extensions. A core without the `extensions` service has none. */
export async function listInstalledExtensions(): Promise<ExtensionDescription[]> {
    try {
        return (await call<InstalledExtension[]>('extensions.list')).map(toDescription);
    } catch (err) {
        if (err instanceof RpcError && err.code === 'unknownMethod') return [];
        throw err;
    }
}

/** Adds a freshly installed extension. A new version replaces the old one, restarting its host if they share one. */
async function register(installed: InstalledExtension): Promise<ExtensionDescription> {
    const description = toDescription(installed);
    await installExtension(description);
    return description;
}

export async function installVsix(path: string): Promise<ExtensionDescription> {
    return register(await call<InstalledExtension>('extensions.installVsix', { path }));
}

export async function installFromFolder(path: string): Promise<ExtensionDescription> {
    return register(await call<InstalledExtension>('extensions.installFromFolder', { path }));
}

export async function installFromOpenVsx(namespace: string, name: string, version?: string): Promise<ExtensionDescription> {
    return register(await call<InstalledExtension>('extensions.openVsxInstall', { namespace, name, version }));
}

/** Stops the extension first, so its code and contributions are gone before its files are. */
export async function uninstallExtension(id: string): Promise<void> {
    const extension = getExtension(id);
    await removeExtension(id);
    try {
        await call('extensions.uninstall', { id });
    } catch (err) {
        if (extension) await installExtension(extension);
        throw err;
    }
}

export function searchOpenVsx(query: string, offset = 0, size = 30): Promise<OpenVsxSearchResult> {
    return call<OpenVsxSearchResult>('extensions.openVsxSearch', { query, offset, size });
}

export function openVsxDetails(namespace: string, name: string): Promise<OpenVsxDetails> {
    return call<OpenVsxDetails>('extensions.openVsxDetails', { namespace, name });
}

/** The latest Open VSX release of each id. Ids Open VSX does not know are missing from the result. */
export async function openVsxLatest(ids: readonly string[]): Promise<Map<string, OpenVsxLatest>> {
    if (ids.length === 0) return new Map();
    return new Map(Object.entries(await call<Record<string, OpenVsxLatest>>('extensions.openVsxLatest', { ids })));
}

/** VS Code's list of malicious and deprecated extensions. The core keeps it for a few hours. */
export async function controlList(): Promise<ControlList> {
    const list = await call<{ malicious: string[]; deprecated: Record<string, Deprecation> }>('extensions.controlList');
    return { malicious: list.malicious, deprecated: new Map(Object.entries(list.deprecated)) };
}

export function vscodeInstalledExtensions(): Promise<InstalledExtension[]> {
    return call<InstalledExtension[]>('extensions.vscodeInstalled');
}
