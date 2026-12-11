import type { StatusBarItemDto } from '../dto';
import { type Command, fromCommand } from './commands';
import { fromMarkdown } from './convert';
import { CancellationTokenSource, Disposable, EventEmitter } from './events';
import { rpc } from './host';
import { type MarkdownString, ThemeColor } from './types';
import { LogLevel, ProgressLocation, StatusBarAlignment } from './ui-types';

/** Methods are bound, because VS Code's channels are closures and extensions pass `channel.info` around detached. */
export class OutputChannel {
    readonly name: string;

    constructor(name: string) {
        this.name = name;
    }

    append = (value: string): void => {
        rpc().notify('$outputAppend', this.name, value);
    };

    appendLine = (value: string): void => {
        this.append(`${value}\n`);
    };

    replace = (value: string): void => {
        rpc().notify('$outputClear', this.name);
        this.append(value);
    };

    clear = (): void => {
        rpc().notify('$outputClear', this.name);
    };

    show = (): void => {
        rpc().notify('$outputShow', this.name);
    };

    hide = (): void => {
        // Tiny VSC's Output panel has no per-channel hide, the panel stays as the user left it.
    };

    dispose = (): void => {
        // Output channels keep their text in the window until it reloads, like closed VS Code channels.
    };
}

const LEVEL_NAMES: Record<number, string> = { [LogLevel.Trace]: 'trace', [LogLevel.Debug]: 'debug', [LogLevel.Info]: 'info', [LogLevel.Warning]: 'warning', [LogLevel.Error]: 'error' };

export class LogOutputChannel extends OutputChannel {
    readonly logLevel = LogLevel.Info;
    readonly onDidChangeLogLevel = new EventEmitter<LogLevel>().event;

    #log(level: LogLevel, message: string | Error, args: unknown[]) {
        if (level < this.logLevel) return;
        const text = message instanceof Error ? (message.stack ?? message.message) : message;
        const extra = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
        const stamp = new Date().toISOString().replace('T', ' ').replace('Z', '');
        this.appendLine(`${stamp} [${LEVEL_NAMES[level]}] ${text}${extra ? ` ${extra}` : ''}`);
    }

    trace = (message: string, ...args: unknown[]): void => {
        this.#log(LogLevel.Trace, message, args);
    };

    debug = (message: string, ...args: unknown[]): void => {
        this.#log(LogLevel.Debug, message, args);
    };

    info = (message: string, ...args: unknown[]): void => {
        this.#log(LogLevel.Info, message, args);
    };

    warn = (message: string, ...args: unknown[]): void => {
        this.#log(LogLevel.Warning, message, args);
    };

    error = (error: string | Error, ...args: unknown[]): void => {
        this.#log(LogLevel.Error, error, args);
    };
}

interface StatusState {
    text: string;
    tooltip?: string | MarkdownString;
    command?: string | Command;
    color?: string | ThemeColor;
    backgroundColor?: ThemeColor;
    name?: string;
}

let nextStatusItem = 1;

export class StatusBarItem {
    readonly id: string;
    readonly alignment: StatusBarAlignment;
    readonly priority: number | undefined;
    #extensionId: string;
    #state: StatusState = { text: '' };
    #visible = false;
    #scheduled = false;
    accessibilityInformation: unknown;

    constructor(extensionId: string, id: string | undefined, alignment = StatusBarAlignment.Left, priority?: number) {
        this.#extensionId = extensionId;
        this.id = id ?? `${extensionId}.${nextStatusItem++}`;
        this.alignment = alignment;
        this.priority = priority;
    }

    #set<K extends keyof StatusState>(key: K, value: StatusState[K]) {
        this.#state[key] = value;
        this.#schedule();
    }

    get text(): string {
        return this.#state.text;
    }

    set text(value: string) {
        this.#set('text', value);
    }

    get tooltip(): string | MarkdownString | undefined {
        return this.#state.tooltip;
    }

    set tooltip(value: string | MarkdownString | undefined) {
        this.#set('tooltip', value);
    }

    get command(): string | Command | undefined {
        return this.#state.command;
    }

    set command(value: string | Command | undefined) {
        this.#set('command', value);
    }

    get color(): string | ThemeColor | undefined {
        return this.#state.color;
    }

    set color(value: string | ThemeColor | undefined) {
        this.#set('color', value);
    }

    get backgroundColor(): ThemeColor | undefined {
        return this.#state.backgroundColor;
    }

    set backgroundColor(value: ThemeColor | undefined) {
        this.#set('backgroundColor', value);
    }

    get name(): string | undefined {
        return this.#state.name;
    }

    set name(value: string | undefined) {
        this.#set('name', value);
    }

    show(): void {
        this.#visible = true;
        this.#schedule();
    }

    hide(): void {
        this.#visible = false;
        this.#schedule();
    }

    dispose(): void {
        this.#visible = false;
        rpc().notify('$statusBarDispose', this.id);
    }

    #schedule() {
        if (this.#scheduled) return;
        this.#scheduled = true;
        queueMicrotask(() => {
            this.#scheduled = false;
            rpc().notify('$statusBarUpdate', this.#dto());
        });
    }

    #dto(): StatusBarItemDto {
        const { text, tooltip, command, color, backgroundColor, name } = this.#state;
        const commandDto = typeof command === 'string' ? { id: command, title: '' } : fromCommand(command);
        const background = backgroundColor?.id;
        return {
            id: this.id,
            extensionId: this.#extensionId,
            name,
            text,
            tooltip: tooltip === undefined ? undefined : typeof tooltip === 'string' ? tooltip : fromMarkdown(tooltip).value,
            command: commandDto,
            alignment: this.alignment === StatusBarAlignment.Right ? 'right' : 'left',
            priority: this.priority ?? 0,
            visible: this.#visible,
            kind: background === 'statusBarItem.errorBackground' ? 'error' : background === 'statusBarItem.warningBackground' ? 'warning' : undefined,
            color: color instanceof ThemeColor ? `var(--vscode-${color.id.replaceAll('.', '-')})` : color,
        };
    }
}

export function setStatusBarMessage(text: string, hideAfterOrThenable?: number | Promise<unknown>): Disposable {
    const timeout = typeof hideAfterOrThenable === 'number' ? hideAfterOrThenable : 0;
    rpc().notify('$setStatusBarMessage', text, timeout);
    const clear = () => rpc().notify('$setStatusBarMessage', undefined, 0);
    if (hideAfterOrThenable instanceof Promise) void hideAfterOrThenable.finally(clear);
    return new Disposable(clear);
}

let nextProgress = 1;

interface ProgressOptions {
    location: ProgressLocation | { viewId: string };
    title?: string;
    cancellable?: boolean;
}

type ProgressTask<R> = (progress: { report(value: { message?: string; increment?: number }): void }, token: CancellationTokenSource['token']) => Promise<R>;

/** `window.withProgress` of one extension. Progress without a title shows the extension's name. */
export function withProgress(extensionId: string) {
    return async <R>(options: ProgressOptions, task: ProgressTask<R>): Promise<R> => {
        const handle = nextProgress++;
        const source = new CancellationTokenSource();
        const location = typeof options.location === 'number' ? options.location : ProgressLocation.Window;
        rpc().notify('$progressStart', handle, { title: options.title, location, cancellable: options.cancellable === true, extensionId });
        progressTokens.set(handle, source);
        try {
            return await task({ report: (value) => rpc().notify('$progressReport', handle, value) }, source.token);
        } finally {
            progressTokens.delete(handle);
            rpc().notify('$progressEnd', handle);
        }
    };
}

const progressTokens = new Map<number, CancellationTokenSource>();

export function installUiHandlers(): void {
    rpc().handle('$progressCancel', (handle: number) => progressTokens.get(handle)?.cancel());
}
