import { EventEmitter } from './events';
import { rpc } from './host';
import { attachPseudoterminal, type Pseudoterminal } from './tasks';
import { TerminalExitReason } from './ui-types';
import type { Uri } from './uri';

/** A terminal as the extension hosts see it. `token` names the `createTerminal` call that made it. */
export interface TerminalDto {
    id: number;
    name: string;
    interacted: boolean;
    /** Set once the process exited, `null` when its exit code is unknown. */
    exitCode?: number | null;
    token?: string;
}

export interface TerminalsDto {
    terminals: TerminalDto[];
    active?: number;
}

export interface TerminalOptions {
    name?: string;
    cwd?: string | Uri;
    shellPath?: string;
    shellArgs?: string[] | string;
    env?: Record<string, string | null>;
    pty?: Pseudoterminal;
}

/** VS Code's `Terminal`, for terminals of extensions and the ones the user opened. */
export class Terminal {
    name: string;
    readonly creationOptions: TerminalOptions;
    readonly processId: Promise<number | undefined> = Promise.resolve(undefined);
    exitStatus: { code: number | undefined; reason: TerminalExitReason } | undefined;
    state = { isInteractedWith: false };
    readonly shellIntegration = undefined;
    readonly #id: Promise<number>;
    #disposed = false;

    constructor(options: TerminalOptions, id: Promise<number>) {
        this.name = options.name ?? 'Terminal';
        this.creationOptions = options;
        this.#id = id;
    }

    get disposedByExtension(): boolean {
        return this.#disposed;
    }

    sendText(text: string, shouldExecute = true): void {
        void this.#id.then((id) => rpc().notify('$terminalSendText', id, shouldExecute ? `${text}\r` : text));
    }

    show(preserveFocus?: boolean): void {
        void this.#id.then((id) => rpc().notify('$terminalShow', id, preserveFocus === true));
    }

    hide(): void {}

    dispose(): void {
        this.#disposed = true;
        void this.#id.then((id) => rpc().notify('$terminalDispose', id));
    }
}

const byId = new Map<number, Terminal>();
/** Terminals this host asked for, by the token of the request, until the window lists them. */
const pending = new Map<string, Terminal>();
let active: Terminal | undefined;
let started = false;

export const terminalEvents = {
    opened: new EventEmitter<Terminal>(),
    closed: new EventEmitter<Terminal>(),
    activeChanged: new EventEmitter<Terminal | undefined>(),
    stateChanged: new EventEmitter<Terminal>(),
    /** Tiny VSC has no shell integration, so these never fire. */
    shellIntegrationChanged: new EventEmitter<unknown>(),
    executionStarted: new EventEmitter<unknown>(),
    executionEnded: new EventEmitter<unknown>(),
};

function known(dto: TerminalDto, initial: boolean): Terminal {
    const existing = byId.get(dto.id);
    if (existing) return existing;
    const own = dto.token === undefined ? undefined : pending.get(dto.token);
    if (dto.token !== undefined) pending.delete(dto.token);
    const terminal = own ?? new Terminal({ name: dto.name }, Promise.resolve(dto.id));
    byId.set(dto.id, terminal);
    if (!initial) terminalEvents.opened.fire(terminal);
    return terminal;
}

function update(terminal: Terminal, dto: TerminalDto) {
    terminal.name = dto.name;
    if (dto.exitCode !== undefined && !terminal.exitStatus) terminal.exitStatus = { code: dto.exitCode ?? undefined, reason: TerminalExitReason.Process };
    if (dto.interacted && !terminal.state.isInteractedWith) {
        terminal.state = { isInteractedWith: true };
        terminalEvents.stateChanged.fire(terminal);
    }
}

/** Applies the window's terminal list. The first list describes terminals that were open before, so it fires no open events. */
function accept(state: TerminalsDto, initial = false) {
    const seen = new Set<number>();
    for (const dto of state.terminals) {
        seen.add(dto.id);
        update(known(dto, initial), dto);
    }
    for (const [id, terminal] of byId) {
        if (seen.has(id)) continue;
        byId.delete(id);
        terminal.exitStatus ??= { code: undefined, reason: terminal.disposedByExtension ? TerminalExitReason.Extension : TerminalExitReason.User };
        terminalEvents.closed.fire(terminal);
    }
    const next = state.active === undefined ? undefined : byId.get(state.active);
    if (next === active) return;
    active = next;
    terminalEvents.activeChanged.fire(next);
}

/** Subscribes to the window's terminals once per host. */
export function startTerminals(): void {
    if (started) return;
    started = true;
    rpc().handle('$acceptTerminals', (state: TerminalsDto) => accept(state));
    void rpc()
        .request<TerminalsDto>('$getTerminals')
        .then((state) => accept(state, true));
}

export function terminals(): Terminal[] {
    return [...byId.values()];
}

export function activeTerminal(): Terminal | undefined {
    return active;
}

export function createTerminal(nameOrOptions?: string | TerminalOptions): Terminal {
    startTerminals();
    const options = typeof nameOrOptions === 'string' ? { name: nameOrOptions } : (nameOrOptions ?? {});
    const pty = options.pty ? attachPseudoterminal(options.pty) : undefined;
    const cwd = typeof options.cwd === 'string' ? options.cwd : options.cwd?.fsPath;
    const token = crypto.randomUUID();
    const id = rpc().request<number>('$createTerminal', { name: options.name, cwd, pty, token });
    const terminal = new Terminal(options, id);
    pending.set(token, terminal);
    void id.then((key) => {
        if (byId.has(key)) return;
        pending.delete(token);
        byId.set(key, terminal);
        terminalEvents.opened.fire(terminal);
    });
    return terminal;
}
