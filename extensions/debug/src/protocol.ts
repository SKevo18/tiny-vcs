export interface DapRequest {
    seq: number;
    type: 'request';
    command: string;
    arguments?: unknown;
}

export interface DapResponse {
    seq: number;
    type: 'response';
    request_seq: number;
    success: boolean;
    command: string;
    message?: string;
    body?: unknown;
}

export interface DapEvent {
    seq: number;
    type: 'event';
    event: string;
    body?: unknown;
}

export type DapMessage = DapRequest | DapResponse | DapEvent;

export interface ExceptionBreakpointsFilter {
    filter: string;
    label: string;
    description?: string;
    default?: boolean;
    supportsCondition?: boolean;
}

export interface Capabilities {
    supportsConfigurationDoneRequest?: boolean;
    supportsConditionalBreakpoints?: boolean;
    supportsHitConditionalBreakpoints?: boolean;
    supportsLogPoints?: boolean;
    supportsEvaluateForHovers?: boolean;
    supportsSetVariable?: boolean;
    supportsSetExpression?: boolean;
    supportsRestartRequest?: boolean;
    supportsTerminateRequest?: boolean;
    supportsRestartFrame?: boolean;
    supportsStepBack?: boolean;
    supportsDelayedStackTraceLoading?: boolean;
    supportsSingleThreadExecutionRequests?: boolean;
    supportTerminateDebuggee?: boolean;
    supportsCompletionsRequest?: boolean;
    supportsValueFormattingOptions?: boolean;
    supportsFunctionBreakpoints?: boolean;
    supportsDataBreakpoints?: boolean;
    exceptionBreakpointFilters?: ExceptionBreakpointsFilter[];
}

export interface Source {
    name?: string;
    path?: string;
    sourceReference?: number;
    presentationHint?: 'normal' | 'emphasize' | 'deemphasize';
    origin?: string;
}

export interface StackFrame {
    id: number;
    name: string;
    source?: Source;
    line: number;
    column: number;
    endLine?: number;
    endColumn?: number;
    presentationHint?: 'normal' | 'label' | 'subtle';
}

export interface Thread {
    id: number;
    name: string;
}

export interface Scope {
    name: string;
    presentationHint?: string;
    variablesReference: number;
    expensive: boolean;
}

export interface VariablePresentationHint {
    kind?: string;
    attributes?: string[];
    visibility?: string;
    lazy?: boolean;
}

export interface Variable {
    name: string;
    value: string;
    type?: string;
    evaluateName?: string;
    variablesReference: number;
    namedVariables?: number;
    indexedVariables?: number;
    presentationHint?: VariablePresentationHint;
}

export interface DapBreakpoint {
    id?: number;
    verified: boolean;
    message?: string;
    source?: Source;
    line?: number;
    column?: number;
}

export interface SourceBreakpoint {
    line: number;
    column?: number;
    condition?: string;
    hitCondition?: string;
    logMessage?: string;
}

export interface StoppedEventBody {
    reason: string;
    description?: string;
    threadId?: number;
    allThreadsStopped?: boolean;
    text?: string;
    hitBreakpointIds?: number[];
}

export interface OutputEventBody {
    category?: string;
    output: string;
    group?: 'start' | 'startCollapsed' | 'end';
    variablesReference?: number;
    source?: Source;
    line?: number;
}

export interface EvaluateResponse {
    result: string;
    type?: string;
    variablesReference: number;
    namedVariables?: number;
    indexedVariables?: number;
}

export interface RunInTerminalArguments {
    kind?: 'integrated' | 'external';
    title?: string;
    cwd: string;
    args: string[];
    env?: Record<string, string | null>;
}

export interface StartDebuggingArguments {
    configuration: Record<string, unknown>;
    request: 'launch' | 'attach';
}

export interface ProgressEventBody {
    progressId: string;
    title?: string;
    message?: string;
}

/** Event bodies by event name, as the DAP specification defines them. */
export interface EventBodies {
    initialized: undefined;
    stopped: StoppedEventBody;
    continued: { threadId: number; allThreadsContinued?: boolean };
    output: OutputEventBody;
    terminated: { restart?: unknown } | undefined;
    exited: { exitCode: number };
    thread: { reason: string; threadId: number };
    breakpoint: { reason: string; breakpoint: DapBreakpoint };
    process: { name: string };
    capabilities: { capabilities: Capabilities };
    invalidated: unknown;
    progressStart: ProgressEventBody;
    progressUpdate: ProgressEventBody;
    progressEnd: ProgressEventBody;
    module: unknown;
    loadedSource: unknown;
}

export type TypedEvent = { [K in keyof EventBodies]: { event: K; body: EventBodies[K] } }[keyof EventBodies];

export interface DataBreakpointInfoResponse {
    dataId: string | null;
    description: string;
    accessTypes?: ('read' | 'write' | 'readWrite')[];
    canPersist?: boolean;
}
