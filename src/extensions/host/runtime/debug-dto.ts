import type { UriDto } from '../dto';

/** A launch configuration. `type`, `name` and `request` are required by VS Code but extensions also pass partial ones. */
export type DebugConfigurationDto = Record<string, unknown> & { type?: string; name?: string; request?: string };

export interface DebugSessionDto {
    id: string;
    type: string;
    name: string;
    folderUri?: UriDto;
    configuration: DebugConfigurationDto;
    parentId?: string;
}

interface BreakpointFields {
    id: string;
    enabled: boolean;
    condition?: string;
    hitCondition?: string;
    logMessage?: string;
}

/** A breakpoint in the window. Lines are 1-based like the debug views. Data breakpoints stay in the window. */
export type BreakpointDto = BreakpointFields & ({ kind: 'source'; path: string; line: number } | { kind: 'function'; functionName: string });

export interface BreakpointsChangeDto {
    added: BreakpointDto[];
    removed: BreakpointDto[];
    changed: BreakpointDto[];
}

export interface StackItemDto {
    sessionId: string;
    threadId: number;
    frameId?: number;
}

export interface DebugSnapshotDto {
    breakpoints: BreakpointDto[];
    sessions: DebugSessionDto[];
    activeSessionId?: string;
    stackItem?: StackItemDto;
}

/** How to reach a debug adapter, as an extension's descriptor factory returned it. */
export type AdapterDescriptorDto =
    | { kind: 'executable'; command: string; args: string[]; cwd?: string; env?: Record<string, string> }
    | { kind: 'server'; port: number; host?: string }
    | { kind: 'pipe'; path: string }
    | { kind: 'inline' };

export interface ConfigProviderDto {
    handle: number;
    type: string;
    /** VS Code's DebugConfigurationProviderTriggerKind, Initial 1 and Dynamic 2. */
    triggerKind: number;
    provides: boolean;
    resolves: boolean;
    resolvesSubstituted: boolean;
}

export interface StartDebuggingOptionsDto {
    parentSessionId?: string;
    noDebug?: boolean;
    lifecycleManagedByParent?: boolean;
    compact?: boolean;
    suppressDebugToolbar?: boolean;
    suppressDebugView?: boolean;
    suppressSaveBeforeStart?: boolean;
}

export type TrackerEventDto = 'willStart' | 'willReceive' | 'didSend' | 'willStop' | 'error' | 'exit';
