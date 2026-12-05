import * as monaco from 'monaco-editor';
import { createSignal } from 'solid-js';
import { dirname, isInside, join } from '@/lib/paths';
import { call } from '@/lib/rpc';
import { globToRegExp } from '@/lib/glob';
import { setting } from '@/lib/settings';
import { notify } from '@/workbench/notifications';
import { setStatusMessage } from '@/workbench/statusbar';
import { showOutput } from '@/contrib/output';
import { workspaceRoot } from '@/workspace';
import { type Candidate, type ServerSpec, serverSpecs } from './servers';
import { LanguageClient } from './client';

export interface MissingServer {
    server: string;
    install: string;
}

const clients = new Map<string, LanguageClient>();
const [clientList, setClientList] = createSignal<LanguageClient[]>([]);
const [missing, setMissing] = createSignal<Record<string, MissingServer>>({});
const resolvedCommands = new Map<string, Promise<Candidate | undefined>>();
const listings = new Map<string, Promise<string[]>>();
const listeners: ((client: LanguageClient) => void)[] = [];
export { clientList, missing as missingServers };

/** Runs for every client that gets created, so providers can follow its capabilities. */
export function onDidCreateClient(listener: (client: LanguageClient) => void): void {
    listeners.push(listener);
}

/** Running clients that sync the model, in server order. */
export function clientsForModel(model: monaco.editor.ITextModel): LanguageClient[] {
    return clientList().filter((c) => c.owns(model));
}

/** The client of a server that syncs the model. */
export function clientFor(server: string, model: monaco.editor.ITextModel): LanguageClient | undefined {
    return clientList().find((c) => c.name === server && c.owns(model) && c.state() === 'running');
}

async function onPath(command: string, root: string | undefined): Promise<string | undefined> {
    if (root) {
        const local = join(root, 'node_modules', '.bin', command);
        if ((await call<unknown>('fs.stat', { path: local })) !== null) return local;
    }
    return (await call<string | null>('lsp.which', { command })) ?? undefined;
}

/** The command that starts a server, or undefined when none of its candidates is installed. */
export function serverCommand(spec: ServerSpec, root: string | undefined): Promise<Candidate | undefined> {
    const key = `${spec.name}\u0000${spec.candidates.map((c) => c.command).join(',')}\u0000${root ?? ''}`;
    let pending = resolvedCommands.get(key);
    if (!pending) {
        pending = (async () => {
            for (const candidate of spec.candidates) {
                const path = await onPath(candidate.command, root);
                if (path) return { command: path, args: candidate.args };
            }
            return undefined;
        })();
        resolvedCommands.set(key, pending);
    }
    return pending;
}

function listDir(dir: string): Promise<string[]> {
    let pending = listings.get(dir);
    if (!pending) {
        pending = call<{ name: string }[]>('fs.readDir', { path: dir })
            .then((entries) => entries.map((e) => e.name))
            .catch(() => []);
        listings.set(dir, pending);
        setTimeout(() => listings.delete(dir), 10_000);
    }
    return pending;
}

/** Nearest folder from `start` up to `stop` holding a marker. Markers earlier in the list win. */
async function findMarker(markers: string[], start: string, stop: string | undefined): Promise<string | undefined> {
    const dirs: string[] = [];
    for (let dir = start; ; dir = dirname(dir)) {
        dirs.push(dir);
        if (dir === stop || dirname(dir) === dir) break;
    }
    const names = await Promise.all(dirs.map(listDir));
    for (const marker of markers) {
        const pattern = globToRegExp(marker);
        const index = names.findIndex((list) => list.some((name) => pattern.test(name)));
        if (index >= 0) return dirs[index];
    }
    return undefined;
}

async function findRoot(spec: ServerSpec, path: string): Promise<string | undefined> {
    const workspace = workspaceRoot();
    const inside = workspace !== undefined && isInside(workspace, path);
    if (!inside) {
        const existing = clientList().find((c) => c.name === spec.name && c.state() !== 'stopped');
        if (existing) return existing.root;
    }
    const found = spec.rootMarkers.length > 0 ? await findMarker(spec.rootMarkers, dirname(path), inside ? workspace : undefined) : undefined;
    if (spec.requires) return found && (await findMarker(spec.requires, found, found)) ? found : undefined;
    return found ?? (inside ? workspace : dirname(path));
}

function reportMissing(languageId: string, spec: ServerSpec) {
    if (missing()[languageId]) return;
    setMissing((current) => ({ ...current, [languageId]: { server: spec.candidates[0].command, install: spec.install } }));
    setStatusMessage(`${spec.candidates[0].command} is not installed. Install it with: ${spec.install}`, 10_000);
}

function clientForRoot(spec: ServerSpec, root: string, command: Candidate): LanguageClient {
    const key = `${spec.name}\u0000${root}`;
    let client = clients.get(key);
    if (client && client.state() !== 'stopped') return client;
    client = new LanguageClient(spec, root, command, (failed) => {
        notify.error(`The ${failed.name} language server crashed 3 times and will not be restarted.`, {
            source: failed.name,
            actions: [
                { label: 'Show Output', run: () => showOutput(failed.name) },
                { label: 'Restart', primary: true, run: () => void failed.restart() },
            ],
        });
    });
    clients.set(key, client);
    setClientList([...clients.values()]);
    for (const listener of listeners) listener(client);
    void client.start();
    return client;
}

async function attachTo(spec: ServerSpec, model: monaco.editor.ITextModel, languageId: string) {
    const path = model.uri.fsPath;
    const root = await findRoot(spec, path);
    if (root === undefined) return;
    const command = await serverCommand(spec, root);
    if (!command) {
        if (!spec.optional) reportMissing(languageId, spec);
        return;
    }
    if (model.isDisposed() || model.getLanguageId() !== languageId) return;
    clientForRoot(spec, root, command).attach(model);
}

/** The client of a server for a file without an editor, started when needed. Undefined when the server has no root for it or is not installed. */
export async function clientForFile(spec: ServerSpec, path: string): Promise<LanguageClient | undefined> {
    const root = await findRoot(spec, path);
    if (root === undefined) return undefined;
    const command = await serverCommand(spec, root);
    return command ? clientForRoot(spec, root, command) : undefined;
}

/** Connects a model to every server of its language. Only files on disk are synced. */
export function attachModel(model: monaco.editor.ITextModel): void {
    if (model.uri.scheme !== 'file' || !setting<boolean>('lsp.enabled')) return;
    const languageId = model.getLanguageId();
    for (const spec of serverSpecs()) {
        if (!spec.languages.includes(languageId)) continue;
        attachTo(spec, model, languageId).catch((err: unknown) => {
            // A server that cannot start already logged why in its Output channel.
            console.warn(`cannot attach ${spec.name}`, err);
        });
    }
}

export function detachModel(model: monaco.editor.ITextModel): void {
    for (const client of clients.values()) client.detach(model);
}

export async function stopClient(client: LanguageClient): Promise<void> {
    await client.stop();
    clients.delete(client.key);
    setClientList([...clients.values()]);
}

export async function stopAll(): Promise<void> {
    await Promise.all([...clients.values()].map(stopClient));
}

/** Restarts a client and attaches every model again, so changed `lsp.servers` settings apply. */
export async function restartClient(client: LanguageClient): Promise<void> {
    await stopClient(client);
    resolvedCommands.clear();
    setMissing({});
    for (const model of monaco.editor.getModels()) if (client.spec.languages.includes(model.getLanguageId())) attachModel(model);
}
