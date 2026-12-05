import type { Event } from './events';
import type { Location } from './types';

export class Breakpoint {
    #id: string | undefined;
    readonly enabled: boolean;
    readonly condition?: string;
    readonly hitCondition?: string;
    readonly logMessage?: string;
    readonly mode?: string;

    constructor(enabled?: boolean, condition?: string, hitCondition?: string, logMessage?: string, mode?: string) {
        this.enabled = enabled ?? true;
        this.condition = condition || undefined;
        this.hitCondition = hitCondition || undefined;
        this.logMessage = logMessage || undefined;
        this.mode = mode;
    }

    get id(): string {
        this.#id ??= crypto.randomUUID();
        return this.#id;
    }

    /** Gives a breakpoint that came from the window the window's id. */
    static withId<T extends Breakpoint>(breakpoint: T, id: string): T {
        breakpoint.#id = id;
        return breakpoint;
    }
}

export class SourceBreakpoint extends Breakpoint {
    readonly location: Location;

    constructor(location: Location, enabled?: boolean, condition?: string, hitCondition?: string, logMessage?: string, mode?: string) {
        super(enabled, condition, hitCondition, logMessage, mode);
        this.location = location;
    }
}

export class FunctionBreakpoint extends Breakpoint {
    readonly functionName: string;

    constructor(functionName: string, enabled?: boolean, condition?: string, hitCondition?: string, logMessage?: string, mode?: string) {
        super(enabled, condition, hitCondition, logMessage, mode);
        this.functionName = functionName;
    }
}

export class DataBreakpoint extends Breakpoint {
    readonly label: string;
    readonly dataId: string;
    readonly canPersist: boolean;

    constructor(label: string, dataId: string, canPersist: boolean, enabled?: boolean, condition?: string, hitCondition?: string, logMessage?: string, mode?: string) {
        super(enabled, condition, hitCondition, logMessage, mode);
        this.label = label;
        this.dataId = dataId;
        this.canPersist = canPersist;
    }
}

export interface DebugAdapterExecutableOptions {
    env?: Record<string, string>;
    cwd?: string;
}

export class DebugAdapterExecutable {
    readonly command: string;
    readonly args: string[];
    readonly options?: DebugAdapterExecutableOptions;

    constructor(command: string, args?: string[], options?: DebugAdapterExecutableOptions) {
        this.command = command;
        this.args = args ?? [];
        this.options = options;
    }
}

export class DebugAdapterServer {
    readonly port: number;
    readonly host?: string;

    constructor(port: number, host?: string) {
        this.port = port;
        this.host = host;
    }
}

export class DebugAdapterNamedPipeServer {
    readonly path: string;

    constructor(path: string) {
        this.path = path;
    }
}

/** The adapter an extension implements in the host, VS Code's `vscode.DebugAdapter`. */
export interface DebugAdapter {
    readonly onDidSendMessage: Event<unknown>;
    handleMessage(message: unknown): void;
    dispose(): unknown;
}

export class DebugAdapterInlineImplementation {
    readonly implementation: DebugAdapter;

    constructor(implementation: DebugAdapter) {
        this.implementation = implementation;
    }
}

export enum DebugConfigurationProviderTriggerKind {
    Initial = 1,
    Dynamic = 2,
}

export enum DebugConsoleMode {
    Separate = 0,
    MergeWithParent = 1,
}

/** The session part of a stack item. Kept structural so this file does not depend on the namespace. */
interface SessionLike {
    readonly id: string;
}

export class DebugThread {
    readonly session: SessionLike;
    readonly threadId: number;

    constructor(session: SessionLike, threadId: number) {
        this.session = session;
        this.threadId = threadId;
    }
}

export class DebugStackFrame {
    readonly session: SessionLike;
    readonly threadId: number;
    readonly frameId: number;

    constructor(session: SessionLike, threadId: number, frameId: number) {
        this.session = session;
        this.threadId = threadId;
        this.frameId = frameId;
    }
}

/** The debug classes the `vscode` module exports. */
export const debugTypes = {
    Breakpoint,
    SourceBreakpoint,
    FunctionBreakpoint,
    DataBreakpoint,
    DebugAdapterExecutable,
    DebugAdapterServer,
    DebugAdapterNamedPipeServer,
    DebugAdapterInlineImplementation,
    DebugConfigurationProviderTriggerKind,
    DebugConsoleMode,
    DebugThread,
    DebugStackFrame,
};
