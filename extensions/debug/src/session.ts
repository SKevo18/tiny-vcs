import { batch, createSignal } from 'solid-js';
import { basename } from '@/lib/paths';
import { notify, withProgress } from '@/workbench/notifications';
import { appendOutput } from '@/contrib/output';
import { adapterKind } from './adapters';
import { breakpoints, breakpointsActive, breakpointsFor, dataBreakpoints, enabledExceptionFilters, functionBreakpoints, setBreakpointStatus, setExceptionFilters } from './breakpoints';
import type { LaunchConfig } from './config';
import { appendConsoleOutput, appendConsoleResult } from './console';
import type { Capabilities, DapBreakpoint, DapEvent, DapRequest, OutputEventBody, ProgressEventBody, RunInTerminalArguments, StackFrame, StartDebuggingArguments, StoppedEventBody, Thread, TypedEvent } from './protocol';
import type { AdapterTracker } from '@/extensions/host/main/debug';
import { AdapterConnection, type AdapterEndpoint } from './transport';

export type SessionState = 'initializing' | 'running' | 'stopped' | 'terminated';

export interface ThreadInfo {
    id: number;
    name: string;
    stopped: boolean;
    reason?: string;
    description?: string;
    frames: StackFrame[];
    totalFrames?: number;
}

/** What a session needs from the session manager. Passed in so this file does not import the manager. */
export interface SessionHost {
    onStopped(session: DebugSession, threadId: number | undefined): void;
    onChanged(session: DebugSession): void;
    onEnded(session: DebugSession): void;
    runInTerminal(args: RunInTerminalArguments): Promise<unknown>;
    startChild(parent: DebugSession, args: StartDebuggingArguments): Promise<void>;
    /** An event the DAP specification does not define, which extensions receive. */
    onCustomEvent(session: DebugSession, event: DapEvent): void;
}

/** Events the views handle. Every other event goes to extensions as a custom event, like in VS Code. */
const STANDARD_EVENTS = new Set(['initialized', 'stopped', 'continued', 'output', 'terminated', 'exited', 'thread', 'breakpoint', 'process', 'capabilities', 'invalidated', 'progressStart', 'progressUpdate', 'progressEnd', 'loadedSource', 'module', 'memory']);

const FRAME_PAGE = 50;
let nextSessionId = 1;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
    const { promise: timer, resolve } = Promise.withResolvers<undefined>();
    const handle = setTimeout(() => resolve(undefined), ms);
    return Promise.race([promise.finally(() => clearTimeout(handle)), timer]);
}

export class DebugSession {
    readonly id = nextSessionId++;
    readonly #capabilities = createSignal<Capabilities>({});
    readonly #threads = createSignal<ThreadInfo[]>([]);
    readonly #state = createSignal<SessionState>('initializing');
    readonly #processName = createSignal<string | undefined>();
    #connection: AdapterConnection | undefined;
    #adapterIds = new Map<number, string>();
    /** The adapter's view of each breakpoint, by breakpoint id. */
    #protocolBreakpoints = new Map<string, DapBreakpoint>();
    #progress = new Map<string, { report: (message: string) => void; done: () => void }>();
    #stopping = false;
    #ended = false;
    #configured = false;
    /** One-shot breakpoint for Run to Cursor. */
    tempBreakpoint: { path: string; line: number } | undefined;
    /** How the adapter is reached. Set by `start`. */
    endpoint: AdapterEndpoint | undefined;
    /** Whether the adapter came from an extension's descriptor factory, which then also serves child sessions. */
    fromExtension = false;
    /** The trackers extensions attached, which see every message. */
    tracker: AdapterTracker | undefined;

    constructor(
        readonly name: string,
        /** The configuration as written, kept for restarts. */
        readonly launchConfig: LaunchConfig,
        /** Arguments of the launch or attach request after variable substitution. */
        public args: LaunchConfig,
        readonly noDebug: boolean,
        readonly host: SessionHost,
        readonly parent?: DebugSession,
    ) {}

    get type(): string {
        return this.args.type;
    }

    capabilities = (): Capabilities => this.#capabilities[0]();
    threads = (): ThreadInfo[] => this.#threads[0]();
    state = (): SessionState => this.#state[0]();
    processName = (): string | undefined => this.#processName[0]();

    get isAttach(): boolean {
        return this.args.request === 'attach';
    }

    get exceptionKey(): string {
        return adapterKind(this.type) ?? this.type;
    }

    request<T = unknown>(command: string, args?: unknown): Promise<T> {
        if (!this.#connection) return Promise.reject(new Error('The debug session has not started.'));
        return this.#connection.request<T>(command, args);
    }

    /** The adapter's breakpoint for a breakpoint id, for `DebugSession.getDebugProtocolBreakpoint`. */
    protocolBreakpoint(id: string): DapBreakpoint | undefined {
        return this.#protocolBreakpoints.get(id);
    }

    async start(endpoint: AdapterEndpoint): Promise<void> {
        this.endpoint = endpoint;
        this.tracker?.notify('willStart');
        this.#connection = await AdapterConnection.open(endpoint, {
            onEvent: (event) => this.#onEvent(event),
            onRequest: (request) => this.#onReverseRequest(request),
            onLog: (line) => appendOutput('Debug Adapter', `[${this.name}] ${line}\n`),
            onExit: (code) => {
                this.tracker?.notify('exit', code ?? undefined);
                this.end();
            },
            onTrack: this.tracker ? (direction, message) => this.tracker?.notify(direction === 'toAdapter' ? 'willReceive' : 'didSend', message) : undefined,
        });
        const capabilities = await this.request<Capabilities | undefined>('initialize', {
            clientID: 'tiny-vsc',
            clientName: 'Tiny VSC',
            adapterID: this.type,
            locale: navigator.language,
            pathFormat: 'path',
            linesStartAt1: true,
            columnsStartAt1: true,
            supportsVariableType: true,
            supportsVariablePaging: false,
            supportsRunInTerminalRequest: true,
            supportsProgressReporting: true,
            supportsInvalidatedEvent: true,
            supportsStartDebuggingRequest: true,
            supportsArgsCanBeInterpretedByShell: true,
        });
        this.#setCapabilities(capabilities ?? {});
        const request = { ...this.args, noDebug: this.noDebug || undefined };
        await this.request(this.args.request, request);
        if (!this.#configured && this.state() === 'initializing') this.#state[1]('running');
        this.host.onChanged(this);
    }

    #setCapabilities(capabilities: Capabilities) {
        this.#capabilities[1]((current) => ({ ...current, ...capabilities }));
        if (capabilities.exceptionBreakpointFilters) setExceptionFilters(this.exceptionKey, capabilities.exceptionBreakpointFilters);
    }

    /** Sends breakpoints and exception filters after the adapter reported `initialized`. */
    async #configure() {
        const paths = new Set(breakpoints().map((b) => b.path));
        await Promise.all([...paths].map((path) => this.sendBreakpoints(path)));
        await Promise.all([this.sendFunctionBreakpoints(), this.sendDataBreakpoints()]);
        await this.sendExceptionBreakpoints();
        if (this.capabilities().supportsConfigurationDoneRequest) await this.request('configurationDone');
        this.#configured = true;
        if (this.state() === 'initializing') this.#state[1]('running');
        this.host.onChanged(this);
    }

    async sendBreakpoints(path: string): Promise<void> {
        if (this.noDebug || !this.#connection || this.#connection.closed) return;
        const caps = this.capabilities();
        const list = breakpointsActive() ? breakpointsFor(path).filter((b) => b.enabled) : [];
        const temp = this.tempBreakpoint?.path === path ? [{ line: this.tempBreakpoint.line }] : [];
        const body = await this.request<{ breakpoints: DapBreakpoint[] }>('setBreakpoints', {
            source: { path, name: basename(path) },
            breakpoints: [
                ...list.map((b) => ({
                    line: b.line,
                    condition: caps.supportsConditionalBreakpoints ? b.condition || undefined : undefined,
                    hitCondition: caps.supportsHitConditionalBreakpoints ? b.hitCondition || undefined : undefined,
                    logMessage: caps.supportsLogPoints ? b.logMessage || undefined : undefined,
                })),
                ...temp,
            ],
            lines: [...list.map((b) => b.line), ...temp.map((t) => t.line)],
            sourceModified: false,
        });
        this.#applyResults(list, body.breakpoints);
    }

    /** Records what the adapter answered for each breakpoint, in the order they were sent. */
    #applyResults(list: readonly { id: string }[], results: readonly DapBreakpoint[]) {
        const updates = list.map((b, index): [string, { verified: boolean; message?: string; line?: number }] => {
            const result = results[index] as DapBreakpoint | undefined;
            if (result?.id !== undefined) this.#adapterIds.set(result.id, b.id);
            if (result) this.#protocolBreakpoints.set(b.id, result);
            return [b.id, { verified: result?.verified ?? false, message: result?.message, line: result?.line }];
        });
        setBreakpointStatus(updates);
    }

    #canSend(): boolean {
        return !this.noDebug && this.#connection !== undefined && !this.#connection.closed;
    }

    async sendFunctionBreakpoints(): Promise<void> {
        const caps = this.capabilities();
        if (!this.#canSend() || !caps.supportsFunctionBreakpoints) return;
        const list = breakpointsActive() ? functionBreakpoints().filter((b) => b.enabled) : [];
        const body = await this.request<{ breakpoints: DapBreakpoint[] }>('setFunctionBreakpoints', {
            breakpoints: list.map((b) => ({ name: b.name, condition: caps.supportsConditionalBreakpoints ? b.condition : undefined, hitCondition: caps.supportsHitConditionalBreakpoints ? b.hitCondition : undefined })),
        });
        this.#applyResults(list, body.breakpoints);
    }

    async sendDataBreakpoints(): Promise<void> {
        if (!this.#canSend() || !this.capabilities().supportsDataBreakpoints) return;
        const list = breakpointsActive() ? dataBreakpoints().filter((b) => b.enabled && b.sessionId === this.id) : [];
        const body = await this.request<{ breakpoints: DapBreakpoint[] }>('setDataBreakpoints', { breakpoints: list.map((b) => ({ dataId: b.dataId, accessType: b.accessType })) });
        this.#applyResults(list, body.breakpoints);
    }

    async sendExceptionBreakpoints(): Promise<void> {
        if (this.noDebug || !this.capabilities().exceptionBreakpointFilters) return;
        await this.request('setExceptionBreakpoints', { filters: enabledExceptionFilters(this.exceptionKey) });
    }

    #onEvent(event: DapEvent) {
        // The event name fixes the body shape in the DAP specification, so the name narrows the body below.
        const typed = event as TypedEvent;
        switch (typed.event) {
            case 'initialized':
                this.#configure().catch((err: unknown) => notify.error(err, { source: this.name }));
                break;
            case 'stopped':
                void this.#onStopped(typed.body);
                break;
            case 'continued':
                this.markRunning(typed.body.allThreadsContinued === false ? typed.body.threadId : undefined);
                break;
            case 'output':
                this.#onOutput(typed.body);
                break;
            case 'terminated':
                void this.stop(false);
                break;
            case 'exited':
                appendConsoleOutput('console', `Process exited with code ${typed.body.exitCode}\n`);
                break;
            case 'thread':
                void this.refreshThreads();
                break;
            case 'breakpoint':
                this.#onBreakpoint(typed.body);
                break;
            case 'process':
                this.#processName[1](typed.body.name);
                this.host.onChanged(this);
                break;
            case 'capabilities':
                this.#setCapabilities(typed.body.capabilities);
                break;
            case 'invalidated':
                this.host.onChanged(this);
                break;
            case 'progressStart':
            case 'progressUpdate':
            case 'progressEnd':
                this.#onProgress(typed.event, typed.body);
                break;
            default:
                if (!STANDARD_EVENTS.has(event.event)) this.host.onCustomEvent(this, event);
                break;
        }
    }

    #onProgress(kind: 'progressStart' | 'progressUpdate' | 'progressEnd', body: ProgressEventBody) {
        if (kind === 'progressStart') {
            const { promise, resolve } = Promise.withResolvers<void>();
            void withProgress(body.title ?? this.name, async (report) => {
                this.#progress.set(body.progressId, { report, done: resolve });
                if (body.message) report(body.message);
                await promise;
            });
        } else if (kind === 'progressUpdate') {
            if (body.message) this.#progress.get(body.progressId)?.report(body.message);
        } else {
            this.#progress.get(body.progressId)?.done();
            this.#progress.delete(body.progressId);
        }
    }

    #onOutput(body: OutputEventBody) {
        const category = body.category ?? 'console';
        if (category === 'telemetry') return;
        const source = body.source?.path ? `${basename(body.source.path)}:${body.line ?? ''}` : undefined;
        if (body.variablesReference) {
            appendConsoleResult({ text: body.output.trimEnd(), variablesReference: body.variablesReference, sessionId: this.id });
            return;
        }
        appendConsoleOutput(category === 'important' ? 'console' : category, body.output, source);
        if (category === 'important') notify.info(body.output.trim(), { source: this.name });
    }

    #onBreakpoint(body: { reason: string; breakpoint: DapBreakpoint }) {
        const id = body.breakpoint.id === undefined ? undefined : this.#adapterIds.get(body.breakpoint.id);
        if (!id || body.reason === 'removed') return;
        this.#protocolBreakpoints.set(id, body.breakpoint);
        setBreakpointStatus([[id, { verified: body.breakpoint.verified, message: body.breakpoint.message, line: body.breakpoint.line }]]);
    }

    async #onReverseRequest(request: DapRequest): Promise<unknown> {
        // Reverse request arguments have the shape the DAP specification gives for the command name.
        if (request.command === 'runInTerminal') return this.host.runInTerminal(request.arguments as RunInTerminalArguments);
        if (request.command === 'startDebugging') {
            // Same as above, the command name fixes the argument shape.
            await this.host.startChild(this, request.arguments as StartDebuggingArguments);
            return {};
        }
        throw new Error(`Tiny VSC does not support the ${request.command} request.`);
    }

    async #onStopped(body: StoppedEventBody) {
        await this.refreshThreads();
        this.#threads[1]((threads) => threads.map((t) => (body.allThreadsStopped || t.id === body.threadId ? { ...t, stopped: true, reason: body.reason, description: body.description ?? body.text, frames: [], totalFrames: undefined } : t)));
        this.#state[1]('stopped');
        if (body.threadId !== undefined) await this.fetchFrames(body.threadId).catch((err: unknown) => notify.error(err, { source: this.name }));
        if (this.tempBreakpoint) {
            const { path } = this.tempBreakpoint;
            this.tempBreakpoint = undefined;
            await this.sendBreakpoints(path);
        }
        this.host.onStopped(this, body.threadId ?? this.threads().find((t) => t.stopped)?.id);
    }

    async refreshThreads(): Promise<void> {
        if (this.#ended) return;
        const body = await this.request<{ threads: Thread[] }>('threads').catch(() => ({ threads: [] as Thread[] }));
        this.#threads[1]((current) => {
            const known = new Map(current.map((t) => [t.id, t]));
            return body.threads.map((t) => ({ ...(known.get(t.id) ?? { stopped: this.state() === 'stopped' && current.length === 0, frames: [] }), id: t.id, name: t.name }));
        });
        this.host.onChanged(this);
    }

    /** Loads the next page of frames of a stopped thread. */
    async fetchFrames(threadId: number): Promise<void> {
        const thread = this.threads().find((t) => t.id === threadId);
        const startFrame = thread?.frames.length ?? 0;
        const body = await this.request<{ stackFrames: StackFrame[]; totalFrames?: number }>('stackTrace', { threadId, startFrame, levels: FRAME_PAGE });
        this.#threads[1]((threads) => threads.map((t) => (t.id === threadId ? { ...t, stopped: true, frames: [...t.frames.slice(0, startFrame), ...body.stackFrames], totalFrames: body.totalFrames } : t)));
        this.host.onChanged(this);
    }

    /** Marks threads as running after a continue or step, because some adapters send no `continued` event. */
    markRunning(threadId?: number): void {
        batch(() => {
            this.#threads[1]((threads) => threads.map((t) => (threadId === undefined || t.id === threadId ? { ...t, stopped: false, reason: undefined, description: undefined, frames: [], totalFrames: undefined } : t)));
            if (!this.threads().some((t) => t.stopped)) this.#state[1]('running');
        });
        this.host.onChanged(this);
    }

    /** Ends the session. A second stop while the first one waits kills the adapter. */
    async stop(terminateDebuggee = !this.isAttach): Promise<void> {
        if (this.#ended) return;
        if (this.#stopping) {
            await this.#connection?.stop();
            this.end();
            return;
        }
        this.#stopping = true;
        this.tracker?.notify('willStop');
        const connection = this.#connection;
        if (connection && !connection.closed) {
            if (terminateDebuggee && this.capabilities().supportsTerminateRequest && !this.isAttach) {
                // The adapter answers terminate with a terminated event that calls stop again, which then disconnects.
                await withTimeout(this.request('terminate', { restart: false }).catch(() => undefined), 2000);
            }
            await withTimeout(this.request('disconnect', { restart: false, terminateDebuggee }).catch(() => undefined), 2000);
            await connection.stop();
        }
        this.end();
    }

    end(): void {
        if (this.#ended) return;
        this.#ended = true;
        for (const progress of this.#progress.values()) progress.done();
        this.#progress.clear();
        batch(() => {
            this.#state[1]('terminated');
            this.#threads[1]([]);
        });
        if (this.#connection && !this.#connection.closed) {
            this.#connection.stop().catch((err: unknown) => {
                // The adapter process is already gone when stopping it fails, which is the goal.
                console.warn('cannot stop debug adapter', err);
            });
        }
        this.host.onEnded(this);
    }
}
