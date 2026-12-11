export type Message =
    | { kind: 'request'; id: number; method: string; params: unknown[] }
    | { kind: 'response'; id: number; result?: unknown; error?: ErrorDto }
    | { kind: 'notify'; method: string; params: unknown[] };

export interface ErrorDto {
    message: string;
    name?: string;
    stack?: string;
}

/** Moves serialized messages. The transport never parses them. */
export interface Transport {
    send(data: string): void;
    onMessage(listener: (data: string) => void): void;
}

/**
 * Turns an asynchronous send, like one core call per message, into a transport `send` that delivers messages
 * in order. Each send starts after the previous one settled, and a failed one is reported without stopping the rest.
 */
export function orderedSender(send: (data: string) => Promise<unknown>, onError: (err: unknown) => void): (data: string) => void {
    let sending: Promise<unknown> = Promise.resolve();
    return (data) => {
        sending = sending.then(() => send(data)).catch(onError);
    };
}

export type Handler = (...params: never[]) => unknown;

export class RemoteError extends Error {
    constructor(dto: ErrorDto) {
        super(dto.message);
        this.name = dto.name ?? 'Error';
        if (dto.stack) this.stack = dto.stack;
    }
}

export function toErrorDto(err: unknown): ErrorDto {
    if (err instanceof Error) return { message: err.message, name: err.name, stack: err.stack };
    return { message: String(err) };
}

interface Pending {
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
}

/**
 * The message protocol between the window and an extension host. Both sides hold one that sends requests
 * and notifications over a string transport, a Web Worker port or the stdio of a Node process.
 */
export class Rpc {
    readonly #transport: Transport;
    readonly #pending = new Map<number, Pending>();
    readonly #handlers = new Map<string, Handler>();
    #nextId = 1;
    #closed: Error | undefined;

    constructor(transport: Transport) {
        this.#transport = transport;
        transport.onMessage((data) => this.#receive(data));
    }

    /** Registers the function that answers `method`. Its return value or promise becomes the response. */
    handle(method: string, handler: Handler): void {
        this.#handlers.set(method, handler);
    }

    request<T = unknown>(method: string, ...params: unknown[]): Promise<T> {
        if (this.#closed) return Promise.reject(this.#closed);
        const id = this.#nextId++;
        const { promise, resolve, reject } = Promise.withResolvers<T>();
        this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
        this.#send({ kind: 'request', id, method, params });
        return promise;
    }

    notify(method: string, ...params: unknown[]): void {
        if (!this.#closed) this.#send({ kind: 'notify', method, params });
    }

    /** Rejects every pending request and drops later calls, for example after the host exited. */
    close(reason: Error): void {
        this.#closed = reason;
        for (const pending of this.#pending.values()) pending.reject(reason);
        this.#pending.clear();
    }

    #send(message: Message) {
        this.#transport.send(JSON.stringify(message));
    }

    #receive(data: string) {
        const message = JSON.parse(data) as Message;
        if (message.kind === 'response') {
            const pending = this.#pending.get(message.id);
            this.#pending.delete(message.id);
            if (message.error) pending?.reject(new RemoteError(message.error));
            else pending?.resolve(message.result);
            return;
        }
        void this.#dispatch(message);
    }

    async #dispatch(message: Extract<Message, { kind: 'request' | 'notify' }>) {
        const handler = this.#handlers.get(message.method);
        let result: unknown;
        let error: ErrorDto | undefined;
        try {
            if (!handler) throw new Error(`Unknown method ${message.method}`);
            result = await (handler as (...params: unknown[]) => unknown)(...message.params);
        } catch (err) {
            error = toErrorDto(err);
        }
        if (message.kind === 'notify') {
            if (error) console.error(`notification ${message.method} failed: ${error.message}`);
            return;
        }
        if (!this.#closed) this.#send(error ? { kind: 'response', id: message.id, error } : { kind: 'response', id: message.id, result: result ?? null });
    }
}
