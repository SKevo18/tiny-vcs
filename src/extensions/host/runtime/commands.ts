import type { CommandDto } from '../dto';
import { reviveArgs } from './convert';
import { Disposable } from './events';
import { rpc } from './host';

export interface Command {
    title: string;
    command: string;
    tooltip?: string;
    arguments?: unknown[];
}

type Callback = (...args: never[]) => unknown;

interface Registration {
    callback: Callback;
    thisArg: unknown;
    extensionId: string;
}

const registry = new Map<string, Registration>();

/** Commands the host answers without asking the window, because their arguments only make sense here. */
const local = new Map<string, Callback>();

export function registerLocalCommand(id: string, callback: Callback): void {
    local.set(id, callback);
}

export function registerCommand(extensionId: string, id: string, callback: Callback, thisArg?: unknown): Disposable {
    if (registry.has(id)) throw new Error(`command '${id}' already exists`);
    registry.set(id, { callback, thisArg, extensionId });
    rpc().notify('$registerCommand', id, extensionId);
    return new Disposable(() => {
        if (registry.get(id)?.callback !== callback) return;
        registry.delete(id);
        rpc().notify('$unregisterCommand', id);
    });
}

export function hasCommand(id: string): boolean {
    return registry.has(id) || local.has(id);
}

/** Runs a command of this host, the way the window does when it forwards one. */
export async function runCommand(id: string, args: unknown[]): Promise<unknown> {
    const registration = registry.get(id);
    if (registration) return (registration.callback as (...a: unknown[]) => unknown).apply(registration.thisArg, args);
    const callback = local.get(id);
    if (callback) return (callback as (...a: unknown[]) => unknown)(...args);
    throw new Error(`command '${id}' not found`);
}

export async function executeCommand<T>(id: string, ...args: unknown[]): Promise<T> {
    if (hasCommand(id)) return (await runCommand(id, args)) as T;
    return rpc().request<T>('$executeCommand', id, args);
}

export async function getCommands(filterInternal = false): Promise<string[]> {
    const remote = await rpc().request<string[]>('$getCommands');
    const all = [...new Set([...registry.keys(), ...local.keys(), ...remote])];
    return filterInternal ? all.filter((id) => !id.startsWith('_')) : all;
}

const CACHE_LIMIT = 4000;
const cache = new Map<number, Command>();
let nextCacheId = 1;

/**
 * Converts a command that a provider returned. Its arguments stay in the host, the window gets an id it
 * hands back to run the command, like VS Code's command converter.
 */
export function fromCommand(command: Command | undefined): CommandDto | undefined {
    if (!command) return undefined;
    const dto: CommandDto = { id: command.command, title: command.title, tooltip: command.tooltip };
    if (command.arguments?.length) {
        dto.cacheId = nextCacheId++;
        cache.set(dto.cacheId, command);
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as number);
    }
    return dto;
}

export function installCommandHandlers(): void {
    rpc().handle('$executeCommand', (id: string, args: unknown[]) => runCommand(id, reviveArgs(args)));
    rpc().handle('$executeCachedCommand', (cacheId: number, extraArgs: unknown[] = []) => {
        const command = cache.get(cacheId);
        if (!command) throw new Error('This command is no longer available. Try the action again.');
        return executeCommand(command.command, ...(command.arguments ?? []), ...reviveArgs(extraArgs));
    });
}
