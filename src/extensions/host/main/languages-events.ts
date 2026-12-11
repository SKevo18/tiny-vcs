import * as monaco from 'monaco-editor';
import type { HostConnection } from './connection';

/** Fires when an extension provider reports new results, like `onDidChangeSemanticTokens`. */
const emitters = new Map<string, monaco.Emitter<void>>();

function emitter(connection: HostConnection, handle: number): monaco.Emitter<void> {
    const key = `${connection.id}:${handle}`;
    let found = emitters.get(key);
    if (!found) emitters.set(key, (found = new monaco.Emitter<void>()));
    return found;
}

export function providerChanged(connection: HostConnection, handle: number): monaco.IEvent<void> {
    return emitter(connection, handle).event;
}

export function fireProviderChanged(connection: HostConnection, handle: number): void {
    emitters.get(`${connection.id}:${handle}`)?.fire();
}

export function disposeProviderEvents(connection: HostConnection, handle?: number): void {
    const prefix = `${connection.id}:`;
    for (const [key, found] of [...emitters]) {
        if (handle === undefined ? key.startsWith(prefix) : key === `${prefix}${handle}`) {
            found.dispose();
            emitters.delete(key);
        }
    }
}

let nextCall = -1;

/** Call ids for requests sent without `ask`. They count down, so they never meet the ids `ask` counts up. */
export function callId(): number {
    return nextCall--;
}
