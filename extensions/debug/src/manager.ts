import { batch, createSignal } from 'solid-js';
import { saveAllDocuments } from '@/editor/documents';
import { openFile } from '@/editor/editors';
import { executeCommand } from '@/lib/commands';
import { setContext } from '@/lib/context';
import { isWindows } from '@/lib/platform';
import { showPanelView } from '@/workbench/layout';
import { notify } from '@/workbench/notifications';
import { AdapterUnavailableError, resolveAdapter } from './adapters';
import { clearBreakpointStatus } from './breakpoints';
import { type LaunchConfig, resolveConfiguration, UnsupportedVariableError } from './config';
import type { EvaluateResponse, RunInTerminalArguments, StackFrame, Variable } from './protocol';
import { DebugSession, type SessionHost, type ThreadInfo } from './session';

export interface Focus {
    session: DebugSession;
    threadId?: number;
    frameId?: number;
}

const [sessions, setSessions] = createSignal<DebugSession[]>([]);
const [focus, setFocus] = createSignal<Focus | undefined>();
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
        const endpoint = parent.endpoint.kind === 'tcp' ? { kind: 'tcp' as const, host: parent.endpoint.host, port: parent.endpoint.port } : parent.endpoint;
        const name = typeof configuration.name === 'string' ? configuration.name : parent.name;
        const args: LaunchConfig = { ...configuration, type: parent.type, request, name };
        const child = new DebugSession(name, parent.launchConfig, args, endpoint, parent.noDebug, host, parent);
        await launch(child);
    },
};

async function launch(session: DebugSession): Promise<void> {
    batch(() => {
        setSessions((list) => [...list, session]);
        if (!focus() || !session.parent) setFocus({ session });
        changed();
    });
    try {
        await session.start();
    } catch (err) {
        if (!session.parent) notify.error(err instanceof Error ? err.message : String(err), { source: session.name });
        await session.stop();
    }
}

/** Starts a debug session for a configuration as written in launch.json. */
export async function startDebugging(config: LaunchConfig, noDebug = false): Promise<void> {
    await saveAllDocuments();
    let args: LaunchConfig;
    try {
        args = await resolveConfiguration(config);
    } catch (err) {
        if (err instanceof Error && err.message === 'cancelled') return;
        if (err instanceof UnsupportedVariableError) notify.warn(err.message);
        else notify.error(err);
        return;
    }
    if (typeof config.preLaunchTask === 'string') notify.warn(`Tiny VSC does not run preLaunchTask "${config.preLaunchTask}". Run the task first.`);
    const adapter = await resolveAdapter(args).catch((err: unknown) => {
        if (err instanceof AdapterUnavailableError) notify.error(err.message, { detail: err.detail, source: config.name });
        else notify.error(err);
        return undefined;
    });
    if (!adapter) return;
    showPanelView('debug-console');
    await launch(new DebugSession(config.name, config, adapter.args, adapter.endpoint, noDebug, host));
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
