import { createSignal } from 'solid-js';
import { dirname, fileUri, pathFromUri } from '../../../lib/paths';
import { type FileDecoration, registerDecorationProvider } from '../../../workbench/decorations';
import type { FileDecorationDto } from '../runtime/file-decorations';
import type { HostConnection } from './connection';
import { appendHostLog } from './log';

/** One extension's provider and what it answered so far, by path. */
interface Provider {
    connection: HostConnection;
    handle: number;
    results: Map<string, FileDecorationDto | null>;
    /** Colors that `propagate` decorations pass up to the folders above them, by folder path. */
    propagated: Map<string, string>;
    queued: Set<string>;
}

const providers = new Map<string, Provider>();
const [version, setVersion] = createSignal(0);
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function cssColor(id: string | undefined): string | undefined {
    return id ? `var(--vscode-${id.replaceAll('.', '-')})` : undefined;
}

/** Recomputes the folder colors that `propagate` decorations pass up from the answers so far. */
function propagate(provider: Provider) {
    provider.propagated.clear();
    for (const [path, answer] of provider.results) {
        if (!answer?.propagate || !answer.color) continue;
        for (let folder = dirname(path); folder.length > 1 && !provider.propagated.has(folder); folder = dirname(folder)) provider.propagated.set(folder, answer.color);
    }
}

async function query(provider: Provider, paths: string[]) {
    try {
        const answers = await provider.connection.rpc.request<(FileDecorationDto | null)[]>('$provideFileDecorations', provider.handle, paths.map(fileUri));
        for (const [index, path] of paths.entries()) provider.results.set(path, answers[index] ?? null);
    } catch (err) {
        appendHostLog(`[${provider.connection.name}] file decorations failed: ${String(err)}`);
        for (const path of paths) provider.results.set(path, null);
    }
    propagate(provider);
    setVersion((v) => v + 1);
}

/** Asks every provider for the paths the Explorer showed since the last flush, in one request each. */
function flush() {
    flushTimer = undefined;
    for (const provider of providers.values()) {
        if (provider.queued.size === 0) continue;
        const paths = [...provider.queued];
        provider.queued.clear();
        void query(provider, paths);
    }
}

function decoration(path: string): FileDecoration | undefined {
    version();
    let result: FileDecoration | undefined;
    for (const provider of providers.values()) {
        if (!provider.results.has(path)) {
            provider.queued.add(path);
            flushTimer ??= setTimeout(flush, 50);
            continue;
        }
        const answer = provider.results.get(path);
        const color = cssColor(answer?.color ?? provider.propagated.get(path));
        if (!answer && !color) continue;
        result = {
            color: result?.color ?? color,
            badge: [result?.badge, answer?.badge].filter(Boolean).join(',') || undefined,
            tooltip: [result?.tooltip, answer?.tooltip].filter(Boolean).join('\n') || undefined,
        };
    }
    return result;
}

function forget(provider: Provider, uris: string[] | null) {
    if (uris === null) provider.results.clear();
    else for (const uri of uris) provider.results.delete(pathFromUri(uri));
    propagate(provider);
    setVersion((v) => v + 1);
}

/** Shows the badges and colors of `window.registerFileDecorationProvider` in the Explorer. Runs once. */
export function registerFileDecorations(): void {
    registerDecorationProvider((path) => (providers.size ? decoration(path) : undefined));
}

export function installFileDecorations(connection: HostConnection): void {
    const key = (handle: number) => `${connection.id}:${handle}`;
    connection.rpc.handle('$registerFileDecorationProvider', (handle: number) => {
        providers.set(key(handle), { connection, handle, results: new Map(), propagated: new Map(), queued: new Set() });
        setVersion((v) => v + 1);
    });
    connection.rpc.handle('$unregisterFileDecorationProvider', (handle: number) => {
        providers.delete(key(handle));
        setVersion((v) => v + 1);
    });
    connection.rpc.handle('$fileDecorationsChanged', (handle: number, uris: string[] | null) => {
        const provider = providers.get(key(handle));
        if (provider) forget(provider, uris);
    });
    connection.onDispose(() => {
        for (const [id, provider] of [...providers]) if (provider.connection === connection) providers.delete(id);
        setVersion((v) => v + 1);
    });
}
