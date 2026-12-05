import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { type ITerminalOptions, Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { type Accessor, createSignal } from 'solid-js';
import { setContext } from '../../lib/context';
import { errorMessage } from '../../lib/format';
import { call, on } from '../../lib/rpc';
import { setting } from '../../lib/settings';
import { terminalOptions } from './config';
import { FileLinkProvider } from './links';

export interface TerminalLaunch {
    cwd: string;
    name: string;
    shell?: string;
    /** Typed into the shell once it printed its first output. */
    command?: string;
    /** Folders that relative file links resolve against, after `cwd`. */
    linkRoots: string[];
}

export interface TerminalHooks {
    onFocus: (instance: TerminalInstance) => void;
    /** The user pressed a key after the process exited. */
    onClose: (instance: TerminalInstance) => void;
}

const byPty = new Map<number, TerminalInstance>();
const early = new Map<number, { data: string; exit?: number | null }>();
let spawning = 0;

/** Routes `pty.*` events to their terminals. Events that arrive before `pty.spawn` returns wait in `early`. */
export function installPtyRouting(): void {
    on<{ id: number; data: string }>('pty.data', ({ id, data }) => {
        const instance = byPty.get(id);
        if (instance) instance.receive(data);
        else if (spawning > 0) early.set(id, { data: (early.get(id)?.data ?? '') + data });
    });
    on<{ id: number; code: number | null }>('pty.exit', ({ id, code }) => {
        const instance = byPty.get(id);
        if (instance) instance.processExited(code);
        else if (spawning > 0) early.set(id, { data: early.get(id)?.data ?? '', exit: code });
    });
}

let nextKey = 1;

export class TerminalInstance {
    readonly key = nextKey++;
    readonly host = document.createElement('div');
    readonly term: Terminal;
    readonly search = new SearchAddon({ highlightLimit: 1000 });
    readonly launch: TerminalLaunch;
    readonly name: Accessor<string>;
    readonly setName: (name: string) => void;
    readonly exited: Accessor<boolean>;
    readonly findOpen: Accessor<boolean>;
    readonly setFindOpen: (open: boolean) => void;
    /** Relative width within a split group. */
    readonly weight: Accessor<number>;
    readonly setWeight: (weight: number) => void;
    #setExited: (exited: boolean) => void;
    #hooks: TerminalHooks;
    #fit = new FitAddon();
    #ptyId: number | undefined;
    #started = false;
    #disposed = false;
    #incoming = '';
    #flushQueued = false;
    #outgoing = '';
    #writing = false;
    #fitQueued = false;
    #focusOnAttach = false;
    #command: string | undefined;

    constructor(launch: TerminalLaunch, hooks: TerminalHooks) {
        this.launch = launch;
        this.#hooks = hooks;
        this.#command = launch.command;
        [this.name, this.setName] = createSignal(launch.name);
        [this.exited, this.#setExited] = createSignal(false);
        [this.findOpen, this.setFindOpen] = createSignal(false);
        [this.weight, this.setWeight] = createSignal(1);
        this.host.className = 'terminal-host';
        this.term = new Terminal({ ...terminalOptions(), allowProposedApi: true });
        this.#loadAddons();
        this.#listen();
    }

    get ptyId(): number | undefined {
        return this.#ptyId;
    }

    #loadAddons() {
        const term = this.term;
        term.loadAddon(this.#fit);
        term.loadAddon(this.search);
        term.loadAddon(new Unicode11Addon());
        term.unicode.activeVersion = '11';
        term.loadAddon(new WebLinksAddon((_event, uri) => void call('fs.openExternal', { target: uri })));
        term.registerLinkProvider(new FileLinkProvider(term, () => [this.launch.cwd, ...this.launch.linkRoots]));
    }

    #listen() {
        const term = this.term;
        term.onData((data) => {
            if (this.exited()) this.#hooks.onClose(this);
            else this.send(data);
        });
        term.onSelectionChange(() => {
            const selected = term.hasSelection();
            if (this.host.contains(document.activeElement)) setContext('terminalTextSelected', selected);
            if (selected && setting<boolean>('terminal.integrated.copyOnSelection')) void this.copySelection();
        });
        this.host.addEventListener('focusin', () => {
            setContext('terminalTextSelected', term.hasSelection());
            this.#hooks.onFocus(this);
        });
    }

    #loadRenderer() {
        try {
            const webgl = new WebglAddon();
            webgl.onContextLoss(() => webgl.dispose());
            this.term.loadAddon(webgl);
        } catch {
            // WebGL is unavailable here, so xterm keeps rendering with its DOM renderer.
        }
    }

    /** Opens xterm into its host the first time the host is in the DOM, then starts the shell. */
    attach(): void {
        if (this.#disposed) return;
        if (!this.term.element) {
            this.term.open(this.host);
            this.#loadRenderer();
            void document.fonts.ready.then(() => !this.#disposed && this.term.clearTextureAtlas());
        }
        this.fitNow();
        if (!this.#started) void this.#spawn();
        if (this.#focusOnAttach) {
            this.#focusOnAttach = false;
            this.term.focus();
        }
    }

    async #spawn() {
        this.#started = true;
        spawning += 1;
        const { cols, rows } = this.term;
        try {
            const { id } = await call<{ id: number }>('pty.spawn', { cwd: this.launch.cwd, cols, rows, shell: this.launch.shell });
            this.#ptyId = id;
            if (this.#disposed) {
                void this.#kill();
                return;
            }
            byPty.set(id, this);
            this.#drainEarly(id);
            if (this.term.cols !== cols || this.term.rows !== rows) this.#resizePty();
            void this.#drain();
        } catch (err) {
            this.term.write(`\x1b[31m${errorMessage(err)}\x1b[0m\r\n`);
            this.processExited(null);
        } finally {
            spawning -= 1;
        }
    }

    #drainEarly(id: number) {
        const pending = early.get(id);
        if (!pending) return;
        early.delete(id);
        if (pending.data) this.receive(pending.data);
        if (pending.exit !== undefined) this.processExited(pending.exit);
    }

    /** Queues shell output. Writes reach xterm once per animation frame. */
    receive(data: string): void {
        this.#incoming += data;
        if (this.#command !== undefined) {
            const command = this.#command;
            this.#command = undefined;
            this.send(`${command}\r`);
        }
        if (this.#flushQueued) return;
        this.#flushQueued = true;
        requestAnimationFrame(() => this.#flush());
    }

    #flush() {
        this.#flushQueued = false;
        if (this.#disposed || !this.#incoming) return;
        this.term.write(this.#incoming);
        this.#incoming = '';
    }

    processExited(code: number | null): void {
        if (this.exited()) return;
        this.#flush();
        this.#setExited(true);
        if (this.#ptyId !== undefined) byPty.delete(this.#ptyId);
        this.term.write(`\r\n\x1b[0m[Process completed with exit code ${code ?? 'unknown'}]\r\n`);
        this.term.options.cursorBlink = false;
    }

    /** Sends input to the shell. Writes go out one at a time so keystrokes keep their order. */
    send(data: string): void {
        if (this.exited()) return;
        this.#outgoing += data;
        void this.#drain();
    }

    async #drain() {
        if (this.#writing || this.#ptyId === undefined) return;
        this.#writing = true;
        while (this.#outgoing && !this.exited()) {
            const data = this.#outgoing;
            this.#outgoing = '';
            try {
                await call('pty.write', { id: this.#ptyId, data });
            } catch {
                // The shell exited between the keystroke and the write, and pty.exit reports that.
                break;
            }
        }
        this.#writing = false;
    }

    /** Fits on the next frame. Several resize observations collapse into one fit. */
    scheduleFit(): void {
        if (this.#fitQueued) return;
        this.#fitQueued = true;
        requestAnimationFrame(() => {
            this.#fitQueued = false;
            this.fitNow();
        });
    }

    fitNow(): void {
        if (this.#disposed || !this.term.element || !this.host.isConnected) return;
        const dims = this.#fit.proposeDimensions();
        if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows) || dims.cols < 2 || dims.rows < 1) return;
        if (dims.cols === this.term.cols && dims.rows === this.term.rows) return;
        this.term.resize(dims.cols, dims.rows);
        this.#resizePty();
    }

    #resizePty() {
        if (this.#ptyId === undefined || this.exited()) return;
        call('pty.resize', { id: this.#ptyId, cols: this.term.cols, rows: this.term.rows }).catch((err: unknown) => {
            // A resize racing with the exit of the shell fails harmlessly, so it is only logged.
            console.debug('terminal resize failed', err);
        });
    }

    applyOptions(options: ITerminalOptions): void {
        this.term.options = this.exited() ? { ...options, cursorBlink: false } : options;
        this.scheduleFit();
    }

    focus(): void {
        if (this.term.element && this.host.isConnected) this.term.focus();
        else this.#focusOnAttach = true;
    }

    hasFocus(): boolean {
        return this.host.contains(document.activeElement);
    }

    async copySelection(): Promise<void> {
        const text = this.term.getSelection();
        if (text) await navigator.clipboard.writeText(text);
    }

    async #kill() {
        if (this.#ptyId === undefined || this.exited()) return;
        try {
            await call('pty.kill', { id: this.#ptyId });
        } catch (err) {
            // The process may already be gone, which is the state we want anyway.
            console.debug('terminal kill failed', err);
        }
    }

    dispose(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        void this.#kill();
        if (this.#ptyId !== undefined) byPty.delete(this.#ptyId);
        this.term.dispose();
        this.host.remove();
    }
}
