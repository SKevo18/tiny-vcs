import { call, on } from '@/lib/rpc';
import { ErrorCodes, type Message, type ResponseError } from './protocol';

export interface CancellationLike {
    readonly isCancellationRequested: boolean;
    onCancellationRequested(listener: () => void): { dispose(): void };
}

/** A JSON-RPC error answered by the server, or a request the client cancelled. */
export class LspError extends Error {
    readonly code: number;
    readonly data: unknown;

    constructor(error: ResponseError) {
        super(error.message);
        this.name = 'LspError';
        this.code = error.code;
        this.data = error.data;
    }

    get cancelled(): boolean {
        return this.code === ErrorCodes.RequestCancelled || this.code === ErrorCodes.ContentModified || this.code === ErrorCodes.ServerCancelled;
    }
}

type RequestHandler = (params: unknown) => unknown;
type NotificationHandler = (params: unknown) => void;

interface Pending {
    method: string;
    resolve: (value: unknown) => void;
    reject: (error: unknown) => void;
}

interface ConnectionEvents {
    message(json: string): void;
    log(line: string): void;
    exit(code: number | null): void;
}

const connections = new Map<number, ConnectionEvents>();
/** Events of a server that arrive before `lsp.start` returned its id. */
const early = new Map<number, ((target: ConnectionEvents) => void)[]>();
let subscribed = false;

function route(id: number, deliver: (target: ConnectionEvents) => void) {
    const target = connections.get(id);
    if (target) deliver(target);
    else early.set(id, [...(early.get(id) ?? []), deliver]);
}

const SESSION_KEY = 'tiny-vsc.lspSession';
let previousStopped: Promise<unknown> | undefined;

/**
 * Identifies this window across reloads. The core keeps servers running when a window reloads, so the
 * first start of a load stops the servers its previous load left behind.
 */
function windowSession(): string {
    let session = sessionStorage.getItem(SESSION_KEY);
    if (!session) {
        session = crypto.randomUUID();
        sessionStorage.setItem(SESSION_KEY, session);
    }
    return session;
}

function stopPreviousLoad(): Promise<unknown> {
    previousStopped ??= call('lsp.stopSession', { session: windowSession() }).catch((err: unknown) => {
        // An older core has no sessions, and its servers stop when the app exits.
        console.debug('lsp.stopSession failed', err);
    });
    return previousStopped;
}

/** Stops every server this window started. Runs when the desktop window closes. */
export function stopWindowSession(): Promise<unknown> {
    return call('lsp.stopSession', { session: windowSession() });
}

function subscribe() {
    if (subscribed) return;
    subscribed = true;
    on<{ id: number; json: string }>('lsp.message', ({ id, json }) => route(id, (c) => c.message(json)));
    on<{ id: number; line: string }>('lsp.log', ({ id, line }) => route(id, (c) => c.log(line)));
    on<{ id: number; code: number | null }>('lsp.exit', ({ id, code }) => route(id, (c) => c.exit(code)));
}

export interface StartOptions {
    command: string;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
}

export interface ConnectionHooks {
    onLog(line: string): void;
    onExit(code: number | null): void;
    onTrace?(direction: 'send' | 'receive', message: Message): void;
}

/** JSON-RPC 2.0 over a language server process that the core runs. */
export class Connection {
    readonly #id: number;
    readonly #hooks: ConnectionHooks;
    readonly #pending = new Map<number, Pending>();
    readonly #requests = new Map<string, RequestHandler>();
    readonly #notifications = new Map<string, NotificationHandler>();
    #nextId = 1;
    #queue: Promise<void> = Promise.resolve();
    #closed = false;

    private constructor(id: number, hooks: ConnectionHooks) {
        this.#id = id;
        this.#hooks = hooks;
    }

    static async start(options: StartOptions, hooks: ConnectionHooks): Promise<Connection> {
        subscribe();
        await stopPreviousLoad();
        const { id } = await call<{ id: number }>('lsp.start', { command: options.command, args: options.args, cwd: options.cwd, env: options.env ?? {}, session: windowSession() });
        const connection = new Connection(id, hooks);
        const events: ConnectionEvents = {
            message: (json) => connection.#receive(json),
            log: (line) => hooks.onLog(line),
            exit: (code) => connection.#exited(code),
        };
        connections.set(id, events);
        for (const deliver of early.get(id) ?? []) deliver(events);
        early.delete(id);
        return connection;
    }

    get closed(): boolean {
        return this.#closed;
    }

    /** Handles a server to client request. The LSP specification fixes the params shape of each method. */
    onRequest<P>(method: string, handler: (params: P) => unknown): void {
        this.#requests.set(method, handler as RequestHandler);
    }

    onNotification<P>(method: string, handler: (params: P) => void): void {
        this.#notifications.set(method, handler as NotificationHandler);
    }

    request<T>(method: string, params: unknown, token?: CancellationLike): Promise<T> {
        if (this.#closed) return Promise.reject(new LspError({ code: ErrorCodes.RequestCancelled, message: 'language server stopped' }));
        const id = this.#nextId++;
        const { promise, resolve, reject } = Promise.withResolvers<T>();
        this.#pending.set(id, { method, resolve: (value) => resolve(value as T), reject });
        this.#send({ jsonrpc: '2.0', id, method, params });
        if (token) {
            const cancel = () => {
                if (!this.#pending.has(id)) return;
                this.#pending.delete(id);
                this.notify('$/cancelRequest', { id });
                reject(new LspError({ code: ErrorCodes.RequestCancelled, message: `${method} was cancelled` }));
            };
            if (token.isCancellationRequested) cancel();
            else {
                const subscription = token.onCancellationRequested(cancel);
                void promise.finally(() => subscription.dispose()).catch(() => undefined);
            }
        }
        return promise;
    }

    notify(method: string, params?: unknown): void {
        if (!this.#closed) this.#send({ jsonrpc: '2.0', method, params });
    }

    /** Stops the process without the shutdown handshake. */
    kill(): void {
        if (this.#closed) return;
        void call('lsp.stop', { id: this.#id }).catch((err: unknown) => {
            // The process is usually gone already when stopping fails.
            console.debug('lsp.stop failed', err);
        });
    }

    #send(message: Message) {
        this.#hooks.onTrace?.('send', message);
        const json = JSON.stringify(message);
        // Messages go out one at a time so the server sees edits and requests in order.
        this.#queue = this.#queue.then(() =>
            call('lsp.send', { id: this.#id, json }).catch((err: unknown) => {
                // The exit event reports a dead server, so a failed write needs no second report.
                console.debug(`lsp.send ${message.method ?? 'response'} failed`, err);
            }),
        ) as Promise<void>;
    }

    #receive(json: string) {
        let message: Message;
        try {
            message = JSON.parse(json) as Message;
        } catch (err) {
            this.#hooks.onLog(`cannot parse message from server: ${String(err)}`);
            return;
        }
        this.#hooks.onTrace?.('receive', message);
        if (message.method !== undefined && message.id !== undefined && message.id !== null) void this.#answer(message.id, message.method, message.params);
        else if (message.method !== undefined) this.#notifications.get(message.method)?.(message.params);
        else if (typeof message.id === 'number') this.#settle(message.id, message);
    }

    #settle(id: number, message: Message) {
        const pending = this.#pending.get(id);
        if (!pending) return;
        this.#pending.delete(id);
        if (message.error) pending.reject(new LspError(message.error));
        else pending.resolve(message.result ?? null);
    }

    async #answer(id: number | string, method: string, params: unknown) {
        const handler = this.#requests.get(method);
        if (!handler) {
            this.#send({ jsonrpc: '2.0', id, error: { code: ErrorCodes.MethodNotFound, message: `unhandled method ${method}` } });
            return;
        }
        try {
            const result = await handler(params);
            this.#send({ jsonrpc: '2.0', id, result: result ?? null });
        } catch (err) {
            this.#send({ jsonrpc: '2.0', id, error: { code: ErrorCodes.InternalError, message: err instanceof Error ? err.message : String(err) } });
        }
    }

    #exited(code: number | null) {
        this.#closed = true;
        connections.delete(this.#id);
        for (const pending of this.#pending.values()) pending.reject(new LspError({ code: ErrorCodes.RequestCancelled, message: `language server exited while waiting for ${pending.method}` }));
        this.#pending.clear();
        this.#hooks.onExit(code);
    }
}
