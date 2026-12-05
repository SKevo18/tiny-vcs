import { call, on } from '@/lib/rpc';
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

export type AdapterEndpoint = StdioEndpoint | TcpEndpoint;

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
}

interface Pending {
    resolve: (body: unknown) => void;
    reject: (err: Error) => void;
}

const connections = new Map<number, AdapterConnection>();
let listening = false;

function listen() {
    if (listening) return;
    listening = true;
    on<{ id: number; json: string }>('dap.message', ({ id, json }) => connections.get(id)?.receive(json));
    on<{ id: number; line: string }>('dap.log', ({ id, line }) => connections.get(id)?.handlers.onLog(line));
    on<{ id: number; code: number | null }>('dap.exit', ({ id, code }) => connections.get(id)?.exited(code));
}

/** One running debug adapter. Sends requests with sequence numbers and routes replies, events and reverse requests. */
export class AdapterConnection {
    #seq = 1;
    #pending = new Map<number, Pending>();
    #closed = false;

    private constructor(
        readonly id: number,
        readonly handlers: Handlers,
    ) {}

    static async open(endpoint: AdapterEndpoint, handlers: Handlers): Promise<AdapterConnection> {
        listen();
        const { id } =
            endpoint.kind === 'stdio'
                ? await call<{ id: number }>('dap.start', { command: endpoint.command, args: endpoint.args, cwd: endpoint.cwd, env: endpoint.env ?? {} })
                : await call<{ id: number }>('dap.connect', { host: endpoint.host, port: endpoint.port, spawn: endpoint.spawn ? { ...endpoint.spawn, env: endpoint.spawn.env ?? {} } : undefined });
        const connection = new AdapterConnection(id, handlers);
        connections.set(id, connection);
        return connection;
    }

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
        await call('dap.send', { id: this.id, json: JSON.stringify(message) });
    }

    receive(json: string): void {
        let message: DapMessage;
        try {
            message = JSON.parse(json) as DapMessage;
        } catch {
            this.handlers.onLog(`Malformed message from the debug adapter: ${json.slice(0, 200)}`);
            return;
        }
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
        connections.delete(this.id);
        for (const pending of this.#pending.values()) pending.reject(new DapError('The debug adapter exited.', 'exit'));
        this.#pending.clear();
        this.handlers.onExit(code);
    }

    async stop(): Promise<void> {
        if (this.#closed) return;
        await call('dap.stop', { id: this.id });
        this.exited(null);
    }
}

function errorText(response: DapResponse): string {
    const body = response.body as { error?: { format?: string; variables?: Record<string, string> } } | undefined;
    const format = body?.error?.format;
    if (format) return format.replaceAll(/\{(\w+)\}/g, (match, key: string) => body.error?.variables?.[key] ?? match);
    return response.message ?? `${response.command} failed`;
}
