import * as monaco from 'monaco-editor';
import { executeCommand, getCommand, paletteCommands, registerCommand } from '../../../lib/commands';
import { setContext } from '../../../lib/context';
import { call } from '../../../lib/rpc';
import type { Disposer } from '../../../lib/emitter';
import type { CommandDto } from '../dto';
import { fireActivationEvent } from './activation';
import type { HostConnection } from './connection';
import { type ShowOptions, showUri } from './documents';
import { liveConnections } from './hosts';

const owners = new Map<string, HostConnection>();
const ownWrappers = new Map<string, Disposer>();
const ownerWaiters = new Map<string, (() => void)[]>();

/** Turns arguments for a host command into JSON, keeping Monaco URIs, also inside arrays, in VS Code's Uri JSON form. */
function marshal(args: unknown[]): unknown[] {
    return args.map((arg) => (arg instanceof monaco.Uri ? arg.toJSON() : Array.isArray(arg) ? marshal(arg) : arg));
}

function isUriJson(value: unknown): value is { scheme: string; authority?: string; path: string; query?: string; fragment?: string } {
    return typeof value === 'object' && value !== null && '$mid' in value && value.$mid === 1 && 'scheme' in value;
}

/** VS Code's `columnOrOptions` argument of `vscode.open` and `vscode.openWith`. */
function showOptions(columnOrOptions: unknown): ShowOptions {
    if (typeof columnOrOptions === 'object' && columnOrOptions !== null) return columnOrOptions;
    return { viewColumn: typeof columnOrOptions === 'number' ? columnOrOptions : undefined };
}

/** Tiny VSC's own commands take file paths where VS Code passes Uris. */
function toTinyVscArgs(args: unknown[]): unknown[] {
    return args.map((arg) => (isUriJson(arg) && arg.scheme === 'file' ? monaco.Uri.from({ scheme: 'file', path: arg.path }).fsPath : arg));
}

function waitForOwner(id: string, timeoutMs: number): Promise<HostConnection | undefined> {
    const owner = owners.get(id);
    if (owner) return Promise.resolve(owner);
    const { promise, resolve } = Promise.withResolvers<HostConnection | undefined>();
    const timer = setTimeout(() => resolve(owners.get(id)), timeoutMs);
    ownerWaiters.set(id, [...(ownerWaiters.get(id) ?? []), () => (clearTimeout(timer), resolve(owners.get(id)))]);
    return promise;
}

/** Runs a command an extension contributed, activating the extension first. */
export async function runContributedCommand(id: string, args: unknown[]): Promise<unknown> {
    await fireActivationEvent(`onCommand:${id}`);
    const owner = await waitForOwner(id, 10_000);
    if (!owner) throw new Error(`command '${id}' was contributed, but its extension did not register it`);
    return owner.rpc.request('$executeCommand', id, marshal(args));
}

/** Runs a command a provider returned, in the host that holds its arguments. */
export function runCommandDto(connection: HostConnection, command: CommandDto | undefined, extraArgs: unknown[] = []): Promise<unknown> {
    if (!command) return Promise.resolve(undefined);
    if (command.cacheId !== undefined) return connection.rpc.request('$executeCachedCommand', command.cacheId, marshal(extraArgs));
    return executeCommand(command.id, ...extraArgs);
}

async function executeFromHost(caller: HostConnection, id: string, args: unknown[]): Promise<unknown> {
    if (id === 'setContext') return setContext(String(args[0]), args[1]);
    if ((id === 'vscode.open' || id === 'vscode.openWith') && isUriJson(args[0])) {
        const { scheme, authority, path, query, fragment } = args[0];
        const uri = monaco.Uri.from({ scheme, authority, path, query, fragment });
        if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') return call('fs.openExternal', { target: uri.toString(true) });
        await showUri(uri, showOptions(id === 'vscode.open' ? args[1] : args[2]));
        return undefined;
    }
    const owner = owners.get(id);
    if (owner && owner !== caller) return owner.rpc.request('$executeCommand', id, args);
    if (!owner && !getCommand(id)) await fireActivationEvent(`onCommand:${id}`);
    const lateOwner = owners.get(id);
    if (lateOwner && lateOwner !== caller) return lateOwner.rpc.request('$executeCommand', id, args);
    return executeCommand(id, ...toTinyVscArgs(args));
}

export function installCommands(connection: HostConnection): void {
    connection.rpc.handle('$registerCommand', (id: string) => {
        owners.set(id, connection);
        for (const wake of ownerWaiters.get(id)?.splice(0) ?? []) wake();
        if (getCommand(id)) return;
        ownWrappers.set(id, registerCommand({ id, title: id, palette: false, run: (...args: unknown[]) => connection.rpc.request('$executeCommand', id, marshal(args)) }));
    });
    connection.rpc.handle('$unregisterCommand', (id: string) => {
        if (owners.get(id) === connection) owners.delete(id);
        ownWrappers.get(id)?.();
        ownWrappers.delete(id);
    });
    connection.rpc.handle('$executeCommand', (id: string, args: unknown[]) => executeFromHost(connection, id, args ?? []));
    connection.onDispose(() => {
        for (const [id, owner] of owners) {
            if (owner !== connection) continue;
            owners.delete(id);
            ownWrappers.get(id)?.();
            ownWrappers.delete(id);
        }
    });
    connection.rpc.handle('$getCommands', () => [...new Set([...paletteCommands().map((c) => c.id), ...owners.keys()])]);
}

export const RUN_HOST_COMMAND = 'tiny-vsc.exthost.runCommand';

/** The Monaco command that code lenses, code actions and completions of extensions run. */
export function registerMonacoHostCommand(): void {
    monaco.editor.registerCommand(RUN_HOST_COMMAND, (_accessor, connectionId: number, command: CommandDto) => {
        const connection = liveConnections().find((c) => c.id === connectionId);
        return connection ? runCommandDto(connection, command) : undefined;
    });
}
