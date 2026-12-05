import type { InitData } from '../dto';
import type { Rpc } from '../protocol';

let current: { rpc: Rpc; init: InitData } | undefined;

/** Connects the runtime to the window. Runs once, when the host receives `$init`. */
export function connectHost(rpc: Rpc, init: InitData): void {
    current = { rpc, init };
}

export function rpc(): Rpc {
    if (!current) throw new Error('The extension host is not connected yet');
    return current.rpc;
}

export function initData(): InitData {
    if (!current) throw new Error('The extension host is not connected yet');
    return current.init;
}

/** The error unimplemented parts of the API throw, so the Extensions view can name the missing piece. */
export class NotSupportedError extends Error {
    constructor(api: string) {
        super(`Not supported in Tiny VSC yet: vscode.${api}`);
        this.name = 'NotSupportedError';
    }
}

const warned = new Set<string>();

/** Records an API an extension used that Tiny VSC accepts but ignores. The window lists them per extension. */
export function reportIgnored(extensionId: string, api: string): void {
    const key = `${extensionId}:${api}`;
    if (warned.has(key)) return;
    warned.add(key);
    current?.rpc.notify('$reportIgnored', extensionId, `vscode.${api}`);
}
