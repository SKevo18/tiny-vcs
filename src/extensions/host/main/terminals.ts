import { createEffect, createRoot, createSignal } from 'solid-js';
import type { TerminalInstance } from '../../../contrib/terminal/instance';
import { activeTerminal, allTerminals, createTerminal, killTerminal, revealTerminal } from '../../../contrib/terminal/state';
import { debounce } from '../../../lib/emitter';
import type { TerminalDto, TerminalsDto } from '../runtime/terminals';
import type { HostConnection } from './connection';
import { createPseudoTerminal } from './tasks';

const subscribers = new Set<HostConnection>();
const tokens = new Map<number, string>();
const interacted = new Set<number>();
const exitCodes = new Map<number, number | null>();
const watched = new WeakSet<TerminalInstance>();
const [version, setVersion] = createSignal(0);
let watching = false;

function snapshot(): TerminalsDto {
    const terminals = allTerminals().map((t): TerminalDto => ({ id: t.key, name: t.name(), interacted: interacted.has(t.key), exitCode: exitCodes.get(t.key), token: tokens.get(t.key) }));
    return { terminals, active: activeTerminal()?.key };
}

const push = debounce(() => {
    const state = snapshot();
    for (const connection of subscribers) connection.rpc.notify('$acceptTerminals', state);
}, 30);

function markInteracted(key: number) {
    if (interacted.has(key)) return;
    interacted.add(key);
    setVersion((v) => v + 1);
}

/** Notes keystrokes and the exit of a terminal, whoever opened it. */
function watchTerminal(terminal: TerminalInstance) {
    if (watched.has(terminal)) return;
    watched.add(terminal);
    terminal.term.onData(() => markInteracted(terminal.key));
    terminal.onExit((code) => {
        exitCodes.set(terminal.key, code);
        setVersion((v) => v + 1);
    });
}

/** Sends the terminal list to subscribed hosts whenever terminals open, close, rename, exit or take focus. Runs once. */
function watch() {
    if (watching) return;
    watching = true;
    createRoot(() =>
        createEffect(() => {
            version();
            activeTerminal();
            const live = new Set<number>();
            for (const terminal of allTerminals()) {
                live.add(terminal.key);
                terminal.name();
                watchTerminal(terminal);
            }
            for (const map of [tokens, exitCodes]) for (const key of map.keys()) if (!live.has(key)) map.delete(key);
            for (const key of interacted) if (!live.has(key)) interacted.delete(key);
            push();
        }),
    );
}

const terminalById = (id: number) => allTerminals().find((t) => t.key === id);

export function installTerminals(connection: HostConnection): void {
    connection.rpc.handle('$getTerminals', () => {
        watch();
        subscribers.add(connection);
        return snapshot();
    });
    connection.onDispose(() => subscribers.delete(connection));
    connection.rpc.handle('$createTerminal', (options: { name?: string; cwd?: string; pty?: number; token?: string }) => {
        const terminal = options.pty === undefined ? createTerminal({ name: options.name, cwd: options.cwd }) : createPseudoTerminal(connection, options.pty, options.name);
        if (options.token) tokens.set(terminal.key, options.token);
        return terminal.key;
    });
    connection.rpc.handle('$terminalSendText', (id: number, text: string) => {
        terminalById(id)?.send(text);
        markInteracted(id);
    });
    connection.rpc.handle('$terminalShow', (id: number, preserveFocus: boolean) => {
        const terminal = terminalById(id);
        if (terminal) revealTerminal(terminal, !preserveFocus);
    });
    connection.rpc.handle('$terminalDispose', (id: number) => killTerminal(terminalById(id)));
}
