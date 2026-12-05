import { call, on } from '@/lib/rpc';
import type { InlineAdapter } from '@/extensions/host/main/debug';
import type { DapEvent, DapMessage, DapRequest, DapResponse } from './protocol';

export interface StdioEndpoint {
    kind: 'stdio';
    command: string;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
}

export interface TcpEndpoint {
    kind: 'tcp';
    host: string;
    port: number;
    /** Adapter process started before connecting. */
    spawn?: { command: string; args: string[]; cwd: string; env?: Record<string, string> };
}

/** An adapter listening on a Unix domain socket or a Windows named pipe. */
export interface PipeEndpoint {
    kind: 'pipe';
    path: string;
}

/** An adapter an extension implements in its extension host. */
export interface InlineEndpoint {
    kind: 'inline';
    adapter: InlineAdapter;
}

export type AdapterEndpoint = StdioEndpoint | TcpEndpoint | PipeEndpoint | InlineEndpoint;

export class DapError extends Error {
    constructor(
        message: string,
        readonly command: string,
        readonly body?: unknown,
    ) {
        super(message);
        this.name = 'DapError';
    }
}

interface Handlers {
    onEvent: (event: DapEvent) => void;
    onRequest: (request: DapRequest) => Promise<unknown>;
    onLog: (line: string) => void;
    onExit: (code: number | null) => void;
    /** Sees every message, `toAdapter` before it goes out and `fromAdapter` before it is handled. */
    onTrack?: (direction: 'toAdapter' | 'fromAdapter', message: DapMessage) => void;
}

interface Pending {
    resolve: (body: unknown) => void;
    reject: (err: Error) => void;
}

/** Moves DAP messages to one adapter, through the core or through an extension host. */
interface Channel {
    send(message: DapMessage): Promise<void>;
    stop(): Promise<void>;
}

const connections = new Map<number, AdapterConnection>();
let listening = false;

function listen() {
    if (listening) return;
    listening = true;
    on<{ id: number; json: string }>('dap.message', ({ id, json }) => connections.get(id)?.receiveJson(json));
    on<{ id: number; line: string }>('dap.log', ({ id, line }) => connections.get(id)?.handlers.onLog(line));
    on<{ id: number; code: number | null }>('dap.exit', ({ id, code }) => connections.get(id)?.exited(code));
}

async function openCore(endpoint: Exclude<AdapterEndpoint, InlineEndpoint>): Promise<number> {
    listen();
    if (endpoint.kind === 'stdio') return (await call<{ id: number }>('dap.start', { command: endpoint.command, args: endpoint.args, cwd: endpoint.cwd, env: endpoint.env ?? {} })).id;
    if (endpoint.kind === 'pipe') return (await call<{ id: number }>('dap.connectPipe', { path: endpoint.path })).id;
    const spawn = endpoint.spawn ? { ...endpoint.spawn, env: endpoint.spawn.env ?? {} } : undefined;
    return (await call<{ id: number }>('dap.connect', { host: endpoint.host, port: endpoint.port, spawn })).id;
}

/** One running debug adapter. Sends requests with sequence numbers and routes replies, events and reverse requests. */
export class AdapterConnection {
    #seq = 1;
    #pending = new Map<number, Pending>();
    #closed = false;
    #channel: Channel | undefined;

    private constructor(readonly handlers: Handlers) {}

    static async open(endpoint: AdapterEndpoint, handlers: Handlers): Promise<AdapterConnection> {
        const connection = new AdapterConnection(handlers);
        if (endpoint.kind === 'inline') {
            const { adapter } = endpoint;
            adapter.onMessage((message) => connection.receive(message as DapMessage));
            adapter.onClose(() => connection.exited(null));
            connection.#channel = {
                send: async (message) => adapter.send(message),
                stop: async () => adapter.dispose(),
            };
            return connection;
        }
        const id = await openCore(endpoint);
        connection.#channel = {
            send: async (message) => void (await call('dap.send', { id, json: JSON.stringify(message) })),
            stop: async () => void (await call('dap.stop', { id })),
        };
        connections.set(id, connection);
        connection.#forget = () => connections.delete(id);
        return connection;
    }

    #forget: () => void = () => undefined;

    get closed(): boolean {
        return this.#closed;
    }

    request<T = unknown>(command: string, args?: unknown): Promise<T> {
        if (this.#closed) return Promise.reject(new DapError('The debug adapter is not running.', command));
        const seq = this.#seq++;
        const { promise, resolve, reject } = Promise.withResolvers<T>();
        this.#pending.set(seq, { resolve: (body) => resolve(body as T), reject });
        this.#write({ seq, type: 'request', command, arguments: args }).catch((err: unknown) => {
            this.#pending.delete(seq);
            reject(err instanceof Error ? err : new Error(String(err)));
        });
        return promise;
    }

    async #write(message: DapMessage): Promise<void> {
        this.handlers.onTrack?.('toAdapter', message);
        await this.#channel?.send(message);
    }

    receiveJson(json: string): void {
        let message: DapMessage;
        try {
            message = JSON.parse(json) as DapMessage;
        } catch {
            this.handlers.onLog(`Malformed message from the debug adapter: ${json.slice(0, 200)}`);
            return;
        }
        this.receive(message);
    }

    receive(message: DapMessage): void {
        if (this.#closed) return;
        this.handlers.onTrack?.('fromAdapter', message);
        if (message.type === 'response') this.#settle(message);
        else if (message.type === 'event') this.handlers.onEvent(message);
        else void this.#answer(message);
    }

    #settle(response: DapResponse) {
        const pending = this.#pending.get(response.request_seq);
        if (!pending) return;
        this.#pending.delete(response.request_seq);
        if (response.success) pending.resolve(response.body);
        else pending.reject(new DapError(errorText(response), response.command, response.body));
    }

    async #answer(request: DapRequest) {
        const reply = (success: boolean, body?: unknown, message?: string) =>
            this.#write({ seq: this.#seq++, type: 'response', request_seq: request.seq, command: request.command, success, body, message });
        try {
            await reply(true, await this.handlers.onRequest(request));
        } catch (err) {
            await reply(false, undefined, err instanceof Error ? err.message : String(err)).catch((sendErr: unknown) => {
                // The adapter is gone when the error reply cannot be sent, and the exit event reports that.
                console.warn('cannot answer debug adapter request', sendErr);
            });
        }
    }

    exited(code: number | null): void {
        if (this.#closed) return;
        this.#closed = true;
        this.#forget();
        for (const pending of this.#pending.values()) pending.reject(new DapError('The debug adapter exited.', 'exit'));
        this.#pending.clear();
        this.handlers.onExit(code);
    }

    async stop(): Promise<void> {
        if (this.#closed) return;
        await this.#channel?.stop();
        this.exited(null);
    }
}

function errorText(response: DapResponse): string {
    const body = response.body as { error?: { format?: string; variables?: Record<string, string> } } | undefined;
    const format = body?.error?.format;
    if (format) return format.replaceAll(/\{(\w+)\}/g, (match, key: string) => body.error?.variables?.[key] ?? match);
    return response.message ?? `${response.command} failed`;
}
