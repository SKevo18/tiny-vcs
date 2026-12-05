import { type Debounced, debounce } from './emitter';
import { call } from './rpc';

const cache = new Map<string, unknown>();
const writers = new Map<string, Debounced<[unknown]>>();
const inflight = new Set<Promise<void>>();

/** Reads a persisted value. Values live in the app data directory and survive restarts. */
export async function loadState<T>(key: string, fallback: T): Promise<T> {
    if (cache.has(key)) return cache.get(key) as T;
    const value = await call<T | null>('store.get', { key });
    const result = value ?? fallback;
    cache.set(key, result);
    return result;
}

/** Persists a value. Writes are debounced per key. */
export function saveState(key: string, value: unknown): void {
    cache.set(key, value);
    let writer = writers.get(key);
    if (!writer) {
        writer = debounce((v: unknown) => {
            const request: Promise<void> = call('store.set', { key, value: v })
                .then(() => undefined)
                // The next save of this key retries, so a failed write only needs a trace in the console.
                .catch((err: unknown) => console.error(`cannot save ${key}`, err))
                .finally(() => inflight.delete(request));
            inflight.add(request);
        }, 400);
        writers.set(key, writer);
    }
    writer(value);
}

/** Writes every pending value now and waits for the writes. Runs before a window closes. */
export async function flushState(): Promise<void> {
    for (const writer of writers.values()) writer.flush();
    await Promise.all(inflight);
}
