import { createResource, createRoot, createSignal } from 'solid-js';
import { errorMessage } from '../../lib/format';
import { extname } from '../../lib/paths';
import { call } from '../../lib/rpc';
import { notify, withProgress } from '../../workbench/notifications';
import { extensionFile } from '../contributions/resources';
import { installFromOpenVsx, type OpenVsxExtension, searchOpenVsx } from '../management';
import type { ExtensionDescription } from '../registry';

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };
const icons = new Map<string, Promise<string | undefined>>();

/** The manifest `icon` of an installed extension as a data URL, read once per extension. */
export function extensionIcon(extension: ExtensionDescription): Promise<string | undefined> {
    const icon = extension.manifest.icon;
    if (!icon || extension.kind !== 'user') return Promise.resolve(undefined);
    const path = extensionFile(extension, icon);
    let loading = icons.get(path);
    if (!loading) {
        loading = call<string>('fs.readBinary', { path })
            .then((base64) => `data:${IMAGE_TYPES[extname(path)] ?? 'image/png'};base64,${base64}`)
            .catch(() => undefined);
        icons.set(path, loading);
    }
    return loading;
}

export const [query, setQuery] = createSignal('');
const [debounced, setDebounced] = createSignal('');
let timer: ReturnType<typeof setTimeout> | undefined;

/** Updates the search text and starts an Open VSX search once typing pauses. */
export function updateQuery(value: string): void {
    setQuery(value);
    clearTimeout(timer);
    timer = setTimeout(() => setDebounced(value.trim()), 300);
}

const search = createRoot(() =>
    createResource(debounced, async (text) => {
        if (!text) return { extensions: [] as OpenVsxExtension[], totalSize: 0 };
        try {
            return await searchOpenVsx(text);
        } catch (err) {
            notify.error(`Open VSX search failed: ${errorMessage(err)}`);
            return { extensions: [] as OpenVsxExtension[], totalSize: 0 };
        }
    }),
);

export const [marketplace] = search;

const [installing, setInstalling] = createSignal<ReadonlySet<string>>(new Set());
export { installing };

/** Installs an extension from Open VSX by namespace and name, reporting progress and errors. */
export async function installOpenVsx(namespace: string, name: string, version?: string): Promise<ExtensionDescription | undefined> {
    const key = `${namespace}.${name}`.toLowerCase();
    setInstalling(new Set([...installing(), key]));
    try {
        const installed = await withProgress(`Installing ${namespace}.${name}`, () => installFromOpenVsx(namespace, name, version));
        notify.info(`Installed ${installed.manifest.displayName ?? installed.id} ${installed.manifest.version}.`);
        return installed;
    } catch (err) {
        notify.error(`Cannot install ${namespace}.${name}: ${errorMessage(err)}`);
        return undefined;
    } finally {
        setInstalling(new Set([...installing()].filter((id) => id !== key)));
    }
}
