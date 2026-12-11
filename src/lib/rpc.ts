import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { recordCall } from './perf';

export class RpcError extends Error {
    readonly code: string;

    constructor(code: string, message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'RpcError';
        this.code = code;
    }
}

/** True inside the desktop app. A plain browser talks to the tiny-vsc-web bridge instead. */
export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();
const subscribedTopics = new Set<string>();

function dispatch(topic: string, payload: unknown) {
    const set = listeners.get(topic);
    if (!set) return;
    for (const listener of set) {
        try {
            listener(payload);
        } catch (err) {
            // One broken listener must not starve the others, so report it and continue.
            console.error(`listener for ${topic} failed`, err);
        }
    }
}

function toRpcError(err: unknown): RpcError {
    if (err instanceof RpcError) return err;
    if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        return new RpcError(String(err.code), String(err.message));
    }
    return new RpcError('failed', String(err), { cause: err });
}

/** Bridge address and token for browser mode, taken from the URL once and kept for the tab's lifetime. */
function bridgeConfig(): { url: string; token: string } {
    if (typeof location === 'undefined' || typeof sessionStorage === 'undefined') return { url: '', token: '' };
    const query = new URLSearchParams(location.search);
    for (const key of ['bridge', 'token']) {
        const value = query.get(key);
        if (value) sessionStorage.setItem(`tiny-vsc.${key}`, value);
    }
    return { url: sessionStorage.getItem('tiny-vsc.bridge') ?? 'http://127.0.0.1:7071', token: sessionStorage.getItem('tiny-vsc.token') ?? '' };
}

const { url: bridgeUrl, token: bridgeToken } = bridgeConfig();

/** The tiny-vsc-web bridge's address and token in browser mode, for URLs the browser loads from it directly. */
export function bridgeAddress(): { url: string; token: string } {
    return { url: bridgeUrl, token: bridgeToken };
}

type SocketMessage = { id: number; ok?: unknown; err?: { code: string; message: string } } | { topic: string; payload: unknown };

interface PendingCall {
    resolve: (value: unknown) => void;
    reject: (err: RpcError) => void;
}

const pendingCalls = new Map<number, PendingCall>();
let nextCallId = 1;
let socket: Promise<WebSocket> | undefined;

function receive(message: SocketMessage) {
    if (!('id' in message)) return dispatch(message.topic, message.payload);
    const pending = pendingCalls.get(message.id);
    pendingCalls.delete(message.id);
    if (message.err) pending?.reject(new RpcError(message.err.code, message.err.message));
    else pending?.resolve(message.ok);
}

/**
 * The bridge's single WebSocket, which carries calls and events. Calls share it, so slow ones never
 * queue the rest behind the browser's limit of six connections per host.
 */
function bridgeSocket(): Promise<WebSocket> {
    socket ??= new Promise((resolve, reject) => {
        const ws = new WebSocket(`${bridgeUrl.replace(/^http/, 'ws')}/socket?token=${encodeURIComponent(bridgeToken)}`);
        ws.onopen = () => resolve(ws);
        ws.onmessage = (event) => receive(JSON.parse(String(event.data)) as SocketMessage);
        ws.onclose = () => {
            socket = undefined;
            reject(new RpcError('bridge', 'cannot connect to the tiny-vsc-web bridge'));
            for (const pending of pendingCalls.values()) pending.reject(new RpcError('bridge', 'the connection to the tiny-vsc-web bridge closed'));
            pendingCalls.clear();
            if (subscribedTopics.size > 0) setTimeout(reconnect, 1000);
        };
    });
    return socket;
}

/** Brings the event stream back after the bridge restarts. */
function reconnect() {
    bridgeSocket().catch(() => {
        // A failed attempt closes the socket, and closing schedules the next attempt.
    });
}

async function webCall<T>(method: string, params: unknown): Promise<T> {
    const ws = await bridgeSocket();
    if (ws.readyState !== WebSocket.OPEN) throw new RpcError('bridge', 'the connection to the tiny-vsc-web bridge closed');
    const id = nextCallId++;
    const reply = new Promise<unknown>((resolve, reject) => pendingCalls.set(id, { resolve, reject }));
    ws.send(JSON.stringify({ id, method, params }));
    // The core is the only producer of each method's result, so its type is part of the method contract.
    return (await reply) as T;
}

/** Calls a core method such as `fs.readDir`. Rejects with an {@link RpcError}. */
export async function call<T = unknown>(method: string, params: object = {}): Promise<T> {
    const started = performance.now();
    try {
        return isTauri ? await invoke<T>('rpc', { method, params }) : await webCall<T>(method, params);
    } catch (err) {
        throw toRpcError(err);
    } finally {
        recordCall(method, started);
    }
}

/** Subscribes to a core event topic. Returns an unsubscribe function. */
export function on<T>(topic: string, listener: (payload: T) => void): () => void {
    let set = listeners.get(topic);
    if (!set) {
        set = new Set();
        listeners.set(topic, set);
    }
    // The core is the only producer of each topic, so the payload type is part of the topic contract.
    const untyped = listener as Listener;
    set.add(untyped);
    if (!subscribedTopics.has(topic)) {
        subscribedTopics.add(topic);
        if (isTauri) {
            // Tauri event names allow no dots, so the shell sends `fs.changed` as `fs:changed`.
            listen(topic.replaceAll('.', ':'), (event) => dispatch(topic, event.payload)).catch((err: unknown) => console.error(`cannot listen to ${topic}`, err));
        } else {
            reconnect();
        }
    }
    return () => set.delete(untyped);
}

/**
 * Subscribes to an event the shell sends to this window alone, like a command from the native menu. Tauri hands an
 * event sent to one window to every listener that listens app-wide, so these listen on the window. Only the desktop
 * app sends them.
 */
export function onWindowEvent<T>(name: string, listener: (payload: T) => void): void {
    if (!isTauri) return;
    getCurrentWebviewWindow()
        .listen<T>(name, (event) => listener(event.payload))
        .catch((err: unknown) => console.error(`cannot listen to ${name}`, err));
}
