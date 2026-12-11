import { batch, createSignal } from 'solid-js';
import { saveAllDocuments } from '@/editor/documents';
import { openFile } from '@/editor/editors';
import { executeCommand } from '@/lib/commands';
import { setContext } from '@/lib/context';
import { isWindows } from '@/lib/platform';
import { showPanelView } from '@/workbench/layout';
import { notify } from '@/workbench/notifications';
import { createAdapterTrackers, notifyDebugHosts } from '@/extensions/host/main/debug';
import type { DebugSessionDto, StackItemDto } from '@/extensions/host/runtime/debug-dto';
import { fileUri } from '@/lib/paths';
import { workspaceRoot } from '@/workspace';
import { AdapterUnavailableError, resolveAdapter } from './adapters';
import { clearBreakpointStatus, forgetSessionDataBreakpoints } from './breakpoints';
import { type LaunchConfig, resolveConfiguration, UnsupportedVariableError } from './config';
import type { EvaluateResponse, RunInTerminalArguments, StackFrame, Variable } from './protocol';
import { completeConfig, prepareConfiguration } from './resolve';
import { DebugSession, type SessionHost, type ThreadInfo } from './session';
import type { AdapterEndpoint } from './transport';

export interface Focus {
    session: DebugSession;
    threadId?: number;
    frameId?: number;
}

const [sessions, setSessions] = createSignal<DebugSession[]>([]);
const [focus, setFocusSignal] = createSignal<Focus | undefined>();
/** Bumps whenever session data changes, so views refetch variables and watches. */
const [version, setVersion] = createSignal(0);
export { focus, sessions, version as debugVersion };

/** Makes the views fetch variables, watches and frames again, for example after a value was set. */
export function invalidateDebugViews(): void {
    setVersion((v) => v + 1);
}

export function focusedSession(): DebugSession | undefined {
    return focus()?.session;
}

export function focusedThread(): ThreadInfo | undefined {
    const current = focus();
    return current?.session.threads().find((t) => t.id === current.threadId);
}

export function focusedFrame(): StackFrame | undefined {
    const current = focus();
    return focusedThread()?.frames.find((f) => f.id === current?.frameId);
}

/** The top frame of the focused thread, which is where execution stopped. */
export function topFrame(): StackFrame | undefined {
    return focusedThread()?.frames[0];
}

/** The session as extensions see it in `vscode.debug`. */
export function sessionDto(session: DebugSession): DebugSessionDto {
    const root = workspaceRoot();
    return { id: String(session.id), type: session.type, name: session.name, folderUri: root ? fileUri(root) : undefined, configuration: session.args, parentId: session.parent ? String(session.parent.id) : undefined };
}

export function stackItemDto(current: Focus | undefined): StackItemDto | undefined {
    return current?.threadId === undefined ? undefined : { sessionId: String(current.session.id), threadId: current.threadId, frameId: current.frameId };
}

/** Moves the focus and tells extensions about a new active session or stack item. */
function setFocus(next: Focus | undefined) {
    const previous = focus();
    setFocusSignal(next);
    if (previous?.session !== next?.session) notifyDebugHosts('$debugActiveSession', next ? sessionDto(next.session) : null);
    if (previous?.session !== next?.session || previous?.threadId !== next?.threadId || previous?.frameId !== next?.frameId) notifyDebugHosts('$debugStackItem', stackItemDto(next) ?? null);
}

function updateContext() {
    const list = sessions();
    const session = focusedSession();
    setContext('inDebugMode', list.length > 0);
    setContext('debugState', session?.state() ?? 'inactive');
    setContext('debugType', session?.type ?? '');
    document.body.classList.toggle('tiny-vsc-debugging', list.length > 0);
}

function changed() {
    setVersion((v) => v + 1);
    updateContext();
}

/** The first frame with a source that is not deemphasized, like VS Code picks when a thread stops. */
function bestFrame(frames: StackFrame[]): StackFrame | undefined {
    return frames.find((f) => f.source?.path && f.source.presentationHint !== 'deemphasize' && f.presentationHint !== 'subtle') ?? frames[0];
}

export async function revealFrame(frame: StackFrame, preserveFocus = false): Promise<void> {
    const path = frame.source?.path;
    if (path) {
        await openFile(path, { selection: { line: frame.line, column: frame.column || 1 }, preserveFocus });
        return;
    }
    notify.info(`The source of ${frame.name} is not available.`);
}

export function focusFrame(session: DebugSession, threadId: number | undefined, frameId: number | undefined, reveal: boolean): void {
    batch(() => {
        setFocus({ session, threadId, frameId });
        changed();
    });
    const frame = focusedFrame();
    if (reveal && frame) void revealFrame(frame);
}

function focusThread(session: DebugSession, threadId: number | undefined, reveal: boolean) {
    const thread = session.threads().find((t) => t.id === threadId);
    focusFrame(session, threadId, thread ? bestFrame(thread.frames)?.id : undefined, reveal);
}

function quote(arg: string): string {
    if (isWindows) return `'${arg.replaceAll("'", "''")}'`;
    return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
}

/** Builds the shell command line for a runInTerminal request, with its environment in front. */
export function terminalCommand(args: RunInTerminalArguments & { argsCanBeInterpretedByShell?: boolean }): string {
    const argv = args.argsCanBeInterpretedByShell ? args.args.join(' ') : args.args.map(quote).join(' ');
    const env = Object.entries(args.env ?? {});
    if (env.length === 0) return isWindows ? `& ${argv}` : argv;
    if (isWindows) {
        const assignments = env.map(([key, value]) => (value === null ? `Remove-Item Env:${key} -ErrorAction SilentlyContinue` : `$env:${key}=${quote(value)}`));
        return `${assignments.join('; ')}; & ${argv}`;
    }
    const unset = env.filter(([, value]) => value === null).map(([key]) => `-u ${key}`);
    const set = env.flatMap(([key, value]) => (value === null ? [] : [quote(`${key}=${value}`)]));
    return ['env', ...unset, ...set, argv].join(' ');
}

const host: SessionHost = {
    onStopped(session, threadId) {
        const current = focus();
        const takeFocus = !current || current.session === session || current.session.state() !== 'stopped';
        if (takeFocus) focusThread(session, threadId, true);
        else changed();
    },
    onChanged: changed,
    onEnded(session) {
        notifyDebugHosts('$debugSessionTerminated', sessionDto(session));
        forgetSessionDataBreakpoints(session.id);
        batch(() => {
            const rest = sessions().filter((s) => s !== session);
            setSessions(rest);
            if (focus()?.session === session) setFocus(rest.length > 0 ? { session: rest[0] } : undefined);
            if (rest.length === 0) clearBreakpointStatus();
            changed();
        });
        for (const child of sessions().filter((s) => s.parent === session)) void child.stop();
    },
    async runInTerminal(args) {
        await executeCommand('workbench.action.terminal.new', { cwd: args.cwd || undefined, command: terminalCommand(args), name: args.title ?? 'Debug' });
        return {};
    },
    async startChild(parent, { configuration, request }) {
        const name = typeof configuration.name === 'string' ? configuration.name : parent.name;
        const args: LaunchConfig = { ...configuration, type: parent.type, request, name };
        const child = new DebugSession(name, parent.launchConfig, args, parent.noDebug, host, parent);
        // An extension's descriptor factory decides for child sessions too, like VS Code asks it for every session.
        if (parent.fromExtension) {
            await attachAndLaunch(child);
            return;
        }
        const endpoint = parent.endpoint?.kind === 'tcp' ? { kind: 'tcp' as const, host: parent.endpoint.host, port: parent.endpoint.port } : parent.endpoint;
        if (endpoint) await launch(child, endpoint);
    },
    onCustomEvent(session, event) {
        notifyDebugHosts('$debugCustomEvent', sessionDto(session), event.event, event.body);
    },
};

async function launch(session: DebugSession, endpoint: AdapterEndpoint): Promise<boolean> {
    notifyDebugHosts('$debugSessionStarted', sessionDto(session));
    batch(() => {
        setSessions((list) => [...list, session]);
        if (!focus() || !session.parent) setFocus({ session });
        changed();
    });
    try {
        await session.start(endpoint);
        return true;
    } catch (err) {
        if (!session.parent) notify.error(err instanceof Error ? err.message : String(err), { source: session.name });
        await session.stop();
        return false;
    }
}

/** Finds the adapter of a session, lets extensions attach their trackers and launches it. */
async function attachAndLaunch(session: DebugSession): Promise<boolean> {
    const adapter = await resolveAdapter(session.args, sessionDto(session)).catch((err: unknown) => {
        if (err instanceof AdapterUnavailableError) notify.error(err.message, { detail: err.detail, source: session.name });
        else notify.error(err, { source: session.name });
        return undefined;
    });
    if (!adapter) return false;
    session.args = adapter.args;
    session.fromExtension = adapter.fromExtension === true;
    session.tracker = await createAdapterTrackers(sessionDto(session));
    return launch(session, adapter.endpoint);
}

/** Starts a debug session for a configuration as written in launch.json or handed over by an extension. Resolves whether it started. */
export async function startDebugging(config: LaunchConfig, noDebug = false, parent?: DebugSession): Promise<boolean> {
    await saveAllDocuments();
    let args: LaunchConfig | undefined;
    try {
        args = await prepareConfiguration(config);
    } catch (err) {
        if (err instanceof Error && err.message === 'cancelled') return false;
        if (err instanceof UnsupportedVariableError) notify.warn(err.message);
        else notify.error(err, { source: config.name });
        return false;
    }
    if (!args) return false;
    if (!args.type) {
        notify.error(`The configuration "${config.name}" has no debug type.`);
        return false;
    }
    if (typeof config.preLaunchTask === 'string') notify.warn(`Tiny VSC does not run preLaunchTask "${config.preLaunchTask}". Run the task first.`);
    if (!parent) showPanelView('debug-console');
    return attachAndLaunch(new DebugSession(args.name || config.name, config, completeConfig(args), noDebug, host, parent));
}

function rootOf(session: DebugSession): DebugSession {
    return session.parent ? rootOf(session.parent) : session;
}

export async function stopSession(session = focusedSession()): Promise<void> {
    if (!session) return;
    const root = rootOf(session);
    await Promise.all([...sessions().filter((s) => s.parent === root).map((s) => s.stop()), root.stop()]);
}

export async function disconnectSession(session = focusedSession()): Promise<void> {
    if (session) await rootOf(session).stop(false);
}

export async function restartSession(session = focusedSession()): Promise<void> {
    if (!session) return;
    const root = rootOf(session);
    if (root.capabilities().supportsRestartRequest) {
        const args = await resolveConfiguration(root.launchConfig);
        await root.request('restart', { arguments: { ...root.args, ...args } });
        root.markRunning();
        return;
    }
    await stopSession(root);
    await startDebugging(root.launchConfig, root.noDebug);
}

function stoppedTarget(): { session: DebugSession; threadId: number } | undefined {
    const current = focus();
    if (!current) return undefined;
    const threadId = current.threadId ?? current.session.threads().find((t) => t.stopped)?.id;
    return threadId === undefined ? undefined : { session: current.session, threadId };
}

/** Sends continue, next, stepIn or stepOut for the focused thread. */
export async function resume(command: 'continue' | 'next' | 'stepIn' | 'stepOut'): Promise<void> {
    const target = stoppedTarget();
    if (!target || target.session.state() !== 'stopped') return;
    const body = await target.session.request<{ allThreadsContinued?: boolean } | undefined>(command, { threadId: target.threadId });
    target.session.markRunning(command === 'continue' && body?.allThreadsContinued === false ? target.threadId : undefined);
}

export async function pause(): Promise<void> {
    const session = focusedSession();
    if (!session) return;
    const threadId = focus()?.threadId ?? session.threads()[0]?.id ?? 1;
    await session.request('pause', { threadId });
}

export async function runToLine(path: string, line: number): Promise<void> {
    const session = focusedSession();
    if (!session || session.state() !== 'stopped') return;
    session.tempBreakpoint = { path, line };
    await session.sendBreakpoints(path);
    await resume('continue');
}

/** Evaluates an expression in the focused frame. */
export async function evaluate(expression: string, context: 'watch' | 'repl' | 'hover' | 'clipboard', session = focusedSession()): Promise<EvaluateResponse> {
    if (!session) throw new Error('No active debug session.');
    const frameId = focus()?.session === session ? focus()?.frameId : undefined;
    return session.request<EvaluateResponse>('evaluate', { expression, frameId, context });
}

export async function fetchVariables(session: DebugSession, variablesReference: number): Promise<Variable[]> {
    const body = await session.request<{ variables: Variable[] }>('variables', { variablesReference });
    return body.variables;
}

export function sessionById(id: number): DebugSession | undefined {
    return sessions().find((s) => s.id === id);
}

export async function stopAllSessions(): Promise<void> {
    await Promise.all(sessions().map((s) => s.stop()));
}
