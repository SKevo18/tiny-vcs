import nodeRuntime from 'virtual:tiny-vsc-exthost/node';
import workerRuntime from 'virtual:tiny-vsc-exthost/worker';
import { appendHostLog as log } from './log';
import { errorMessage } from '../../../lib/format';
import { join } from '../../../lib/paths';
import { appInfo } from '../../../lib/platform';
import { call, on } from '../../../lib/rpc';
import type { ExtensionDescription } from '../../registry';
import type { InitData } from '../dto';
import { orderedSender, Rpc, type Transport } from '../protocol';
import { workerScript } from '../require-shim';

export type HostKind = 'worker' | 'node';

let nextConnectionId = 1;

/** One running extension host, a Web Worker or a Node process, and the RPC to it. */
export class HostConnection {
    readonly id = nextConnectionId++;
    readonly kind: HostKind;
    readonly name: string;
    readonly rpc: Rpc;
    readonly extensions = new Set<string>();
    readonly #ready: Promise<void>;
    readonly #dispose: () => void;
    readonly #cleanups: (() => void)[] = [];
    #exited: string | undefined;
    #disposed = false;

    constructor(kind: HostKind, name: string, transport: Transport & { ready: Promise<void>; dispose(): void }) {
        this.kind = kind;
        this.name = name;
        this.rpc = new Rpc(transport);
        const { promise, resolve } = Promise.withResolvers<void>();
        this.rpc.handle('$ready', () => resolve());
        this.#ready = Promise.all([promise, transport.ready]).then(() => undefined);
        this.#dispose = transport.dispose;
    }

    /** Waits for the runtime, then sends it the window state. Handlers must be installed before. */
    async start(init: InitData): Promise<void> {
        await this.#ready;
        await this.rpc.request('$init', init);
    }

    get exited(): string | undefined {
        return this.#exited;
    }

    /** True when the window stopped the host, as opposed to the host exiting on its own. */
    get disposed(): boolean {
        return this.#disposed;
    }

    /**
     * Runs `cleanup` once when the host stops or exits on its own, so window state it created, like
     * commands, providers and status bar items, goes away with it.
     */
    onDispose(cleanup: () => void): void {
        if (this.#exited) cleanup();
        else this.#cleanups.push(cleanup);
    }

    markExited(reason: string): void {
        if (this.#exited) return;
        this.#exited = reason;
        this.rpc.close(new Error(reason));
        for (const cleanup of this.#cleanups.splice(0).toReversed()) {
            try {
                cleanup();
            } catch (err) {
                // One failing cleanup must not keep the rest of the host's window state alive.
                log(`[${this.name}] cleanup failed: ${errorMessage(err)}`);
            }
        }
    }

    dispose(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        this.#dispose();
        this.markExited('The extension host was stopped');
    }
}

/** Starts a worker that runs one web extension. The code is read through the core and runs from a blob URL. */
export async function startWorkerHost(extension: ExtensionDescription): Promise<HostConnection> {
    const entry = (extension.manifest.browser ?? '').replace(/^\.\//, '');
    const candidates = [entry, `${entry}.js`];
    let code: string | undefined;
    for (const candidate of candidates) {
        try {
            code = (await call<{ content: string }>('fs.readFile', { path: join(extension.path, candidate) })).content;
            break;
        } catch (err) {
            // A browser entry may omit the .js extension, so the next candidate is tried.
            console.debug(`no browser entry at ${candidate}`, err);
        }
    }
    if (code === undefined) throw new Error(`Cannot read the browser entry '${entry}' of ${extension.id}`);
    const url = URL.createObjectURL(new Blob([workerScript(workerRuntime, code, `tiny-vsc-extension://${extension.id}/${entry}`)], { type: 'text/javascript' }));
    const worker = new Worker(url, { name: extension.id });
    const listeners: ((data: string) => void)[] = [];
    const connection = new HostConnection('worker', extension.id, {
        send: (data) => worker.postMessage(data),
        onMessage: (listener) => listeners.push(listener),
        ready: Promise.resolve(),
        dispose: () => {
            worker.terminate();
            URL.revokeObjectURL(url);
        },
    });
    worker.onmessage = (event) => {
        for (const listener of listeners) listener(String(event.data));
    };
    worker.onerror = (event) => {
        log(`[${extension.id}] ${event.message}`);
        if (event.message?.includes('SyntaxError') || event.lineno === 0) connection.markExited(`The worker of ${extension.id} failed: ${event.message}`);
    };
    return connection;
}

const SESSION_KEY = 'tiny-vsc.exthostSession';

function windowSession(): string {
    let session = sessionStorage.getItem(SESSION_KEY);
    if (!session) {
        session = crypto.randomUUID();
        sessionStorage.setItem(SESSION_KEY, session);
    }
    return session;
}

function hash(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16);
}

let previousStopped: Promise<unknown> | undefined;

/** Starts the Node process that runs every extension with only a `main` entry. */
export async function startNodeHost(cwd: string): Promise<HostConnection> {
    previousStopped ??= call('exthost.stopSession', { session: windowSession() }).catch((err: unknown) => console.debug('exthost.stopSession failed', err));
    await previousStopped;
    const script = join(appInfo().dataDir, 'exthost', `node-host-${hash(nodeRuntime)}.cjs`);
    await call('fs.createDir', { path: join(appInfo().dataDir, 'exthost') }).catch((err: unknown) => console.debug('exthost dir exists', err));
    await call('fs.writeFile', { path: script, content: nodeRuntime });
    const listeners: ((data: string) => void)[] = [];
    let id: number | undefined;
    const early: string[] = [];
    let connection: HostConnection | undefined;
    const unsubscribe = [
        on<{ id: number; json: string }>('exthost.message', (event) => {
            if (id === undefined) early.push(JSON.stringify(event));
            else if (event.id === id) for (const listener of listeners) listener(event.json);
        }),
        on<{ id: number; line: string }>('exthost.log', (event) => {
            if (event.id === id) log(`[node] ${event.line}`);
        }),
        on<{ id: number; code: number | null }>('exthost.exit', (event) => {
            if (event.id !== id) return;
            // A process killed by a signal has no exit code.
            const reason = event.code === null ? 'The Node extension host stopped unexpectedly' : `The Node extension host exited with code ${event.code}`;
            log(`[node] ${reason}`);
            connection?.markExited(reason);
        }),
    ];
    const started = call<{ id: number }>('exthost.start', { script, cwd, env: { VSCODE_PID: '0', ELECTRON_RUN_AS_NODE: '1' }, session: windowSession() });
    // Each message is its own core call, and the core runs calls concurrently, so sends wait for the previous one.
    const sendInOrder = orderedSender(
        (data) => call('exthost.send', { id, json: data }),
        (err) => log(`[node] cannot send: ${errorMessage(err)}`),
    );
    connection = new HostConnection('node', 'node', {
        send: (data) => {
            if (id !== undefined) sendInOrder(data);
        },
        onMessage: (listener) => listeners.push(listener),
        ready: started.then((result) => {
            id = result.id;
            for (const raw of early.splice(0)) {
                const event = JSON.parse(raw) as { id: number; json: string };
                if (event.id === id) for (const listener of listeners) listener(event.json);
            }
        }),
        dispose: () => {
            // A host that already exited has no process left to stop.
            if (id !== undefined) call('exthost.stop', { id }).catch((err: unknown) => console.debug('exthost.stop after exit', err));
            for (const off of unsubscribe) off();
        },
    });
    return connection;
}
