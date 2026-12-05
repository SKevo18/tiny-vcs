import { createSignal } from 'solid-js';
import type { Disposer } from './emitter';
import { evaluateWhen } from './context';

export interface Command {
    id: string;
    title: string;
    /** Prefix shown in the command palette, like `Git` or `View`. */
    category?: string;
    /** Codicon name. */
    icon?: string;
    /** Hide the command unless this `when` clause holds. */
    when?: string;
    /** Set false to keep the command out of the command palette. */
    palette?: boolean;
    run: (...args: never[]) => unknown;
}

type Fallback = (id: string, args: unknown[]) => boolean;

const registry = new Map<string, Command>();
const fallbacks: Fallback[] = [];
const [version, setVersion] = createSignal(0);
let errorReporter: (err: unknown, command: string) => void = (err) => console.error(err);

export function registerCommand(command: Command): Disposer {
    registry.set(command.id, command);
    setVersion((v) => v + 1);
    return () => {
        if (registry.get(command.id) === command) registry.delete(command.id);
        setVersion((v) => v + 1);
    };
}

export function registerCommands(commands: Command[]): Disposer {
    const disposers = commands.map(registerCommand);
    return () => disposers.forEach((d) => d());
}

/** Handles ids that are not registered, such as Monaco editor actions. */
export function registerCommandFallback(fallback: Fallback): void {
    fallbacks.push(fallback);
}

export function setCommandErrorReporter(reporter: (err: unknown, command: string) => void): void {
    errorReporter = reporter;
}

export function getCommand(id: string): Command | undefined {
    return registry.get(id);
}

/** Commands visible in the palette right now. Reactive. */
export function paletteCommands(): Command[] {
    version();
    return [...registry.values()].filter((c) => c.palette !== false && evaluateWhen(c.when));
}

export async function executeCommand(id: string, ...args: unknown[]): Promise<unknown> {
    const command = registry.get(id);
    if (!command) {
        if (fallbacks.some((fallback) => fallback(id, args))) return undefined;
        errorReporter(new Error(`command '${id}' not found`), id);
        return undefined;
    }
    try {
        return await (command.run as (...a: unknown[]) => unknown)(...args);
    } catch (err) {
        errorReporter(err, id);
        return undefined;
    }
}

export function commandLabel(command: Command): string {
    return command.category ? `${command.category}: ${command.title}` : command.title;
}
