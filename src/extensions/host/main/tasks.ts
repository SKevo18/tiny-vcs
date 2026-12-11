import type { PseudoBackend, TerminalInstance } from '../../../contrib/terminal/instance';
import { type MatcherSpec, type PatternSpec, registerNamedMatcher, registerNamedPattern, resolveMatcher } from '../../../contrib/terminal/problem-matchers';
import { type RunningTask, type RunSpec, resolveTaskVariables, runInTerminal } from '../../../contrib/terminal/runner';
import { detectWorkspaceTasks, registerTaskSource, type RunOverrides, type Task } from '../../../contrib/terminal/tasks';
import { createTerminal } from '../../../contrib/terminal/state';
import { workspaceRoot } from '../../../workspace';
import { type ExtensionDescription, registerContributionPoint } from '../../registry';
import type { TaskDto } from '../runtime/tasks';
import { fireActivationEvent } from './activation';
import type { HostConnection } from './connection';

interface Provider {
    connection: HostConnection;
    handle: number;
    type: string;
}

interface Execution {
    owner: HostConnection;
    task: TaskDto;
    terminal: TerminalInstance;
}

const providers = new Map<string, Provider>();
const listeners = new Set<HostConnection>();
const executions = new Map<number, Execution>();
const pseudoTerminals = new Map<string, TerminalInstance>();
/** Task types extensions declare in `contributes.taskDefinitions`, with the extension that declared each. */
const taskTypes = new Map<string, string>();
let nextExecution = 1;

const ptyKey = (connection: HostConnection, handle: number) => `${connection.id}:${handle}`;

function pseudoBackend(connection: HostConnection, handle: number): PseudoBackend {
    return {
        open: (cols, rows) => connection.rpc.notify('$ptyOpen', handle, cols, rows),
        input: (data) => connection.rpc.notify('$ptyInput', handle, data),
        resize: (cols, rows) => connection.rpc.notify('$ptyResize', handle, cols, rows),
        close: () => connection.rpc.notify('$ptyClose', handle),
    };
}

/** Routes an extension's Pseudoterminal output to `terminal` until it exits. */
function trackPseudo(connection: HostConnection, handle: number, terminal: TerminalInstance): void {
    const key = ptyKey(connection, handle);
    pseudoTerminals.set(key, terminal);
    terminal.onExit(() => pseudoTerminals.delete(key));
}

/** A terminal that shows an extension's Pseudoterminal. */
export function createPseudoTerminal(connection: HostConnection, handle: number, name: string | undefined): TerminalInstance {
    const terminal = createTerminal({ name: name ?? 'Terminal', pseudo: pseudoBackend(connection, handle) });
    trackPseudo(connection, handle, terminal);
    return terminal;
}

function broadcast(method: '$taskStarted' | '$taskEnded', id: number, execution: Execution, ...rest: unknown[]): void {
    for (const connection of listeners) connection.rpc.notify(method, id, execution.task, connection === execution.owner, ...rest);
}

function matchersOf(names: readonly string[]) {
    return names.flatMap((name) => resolveMatcher(name) ?? []);
}

/** Runs a task an extension provided or passed to `executeTask` and reports its start and end to every host. */
async function executeTask(owner: HostConnection, task: TaskDto, overrides: RunOverrides = {}): Promise<{ id: number; running: RunningTask }> {
    const id = nextExecution++;
    const pty = task.kind === 'custom' ? await owner.rpc.request<number>('$taskCustomPty', task.handle) : undefined;
    const spec: RunSpec = {
        key: `${task.source}:${task.label}`,
        label: task.label,
        kind: task.kind,
        command: resolveTaskVariables(task.command),
        args: task.args?.map((a) => resolveTaskVariables(a)),
        shell: task.shell,
        cwd: task.cwd,
        env: task.env,
        pseudo: pty === undefined ? undefined : pseudoBackend(owner, pty),
        matchers: overrides.matchers ?? matchersOf(task.problemMatchers),
        isBackground: overrides.isBackground ?? task.isBackground,
        presentation: overrides.presentation ?? { ...task.presentation },
    };
    const running = await runInTerminal(spec);
    if (pty !== undefined) trackPseudo(owner, pty, running.terminal);
    const execution = { owner, task, terminal: running.terminal };
    executions.set(id, execution);
    broadcast('$taskStarted', id, execution);
    void running.exit.then((code) => {
        executions.delete(id);
        broadcast('$taskEnded', id, execution, code);
    });
    return { id, running };
}

async function providedTasks(type: string | null): Promise<{ connection: HostConnection; task: TaskDto }[]> {
    await fireActivationEvent('onCommand:workbench.action.tasks.runTask');
    const types = type ? [type] : [...taskTypes.keys()];
    await Promise.all(types.map((t) => fireActivationEvent(`onTaskType:${t}`)));
    const matching = [...providers.values()].filter((p) => !type || p.type === type);
    const lists = await Promise.allSettled(matching.map(async (p) => (await p.connection.rpc.request<TaskDto[]>('$provideTasks', p.handle)).map((task) => ({ connection: p.connection, task }))));
    return lists.flatMap((result) => {
        if (result.status === 'fulfilled') return result.value;
        console.warn('task provider failed', result.reason);
        return [];
    });
}

function toRunTask(connection: HostConnection, task: TaskDto): Task {
    return {
        source: task.source || String(task.definition.type ?? 'extension'),
        label: task.label,
        command: task.kind === 'custom' ? task.label : [task.command, ...(task.args ?? [])].join(' '),
        detail: task.detail,
        group: task.group ? { kind: task.group, isDefault: task.groupDefault } : undefined,
        definition: task.definition,
        run: async (overrides) => (await executeTask(connection, task, overrides)).running,
    };
}

/** Tasks Tiny VSC detects, as shell task DTOs an extension can turn into Tasks. */
async function workspaceTaskDtos(type: string | null): Promise<TaskDto[]> {
    const root = workspaceRoot();
    if (!root) return [];
    const tasks = await detectWorkspaceTasks(root);
    return tasks
        .filter((t) => !t.promptArgs && !t.hidden && (!type || t.source === type))
        .map(
            (t): TaskDto => ({
                handle: -1,
                label: t.label,
                source: t.source,
                detail: t.detail,
                definition: { type: t.source },
                group: t.group?.kind,
                groupDefault: t.group?.isDefault ?? false,
                problemMatchers: [],
                presentation: { reveal: 'always', panel: 'shared', focus: false, clear: false, echo: true },
                kind: 'shell',
                command: t.command,
                cwd: t.cwd,
                isBackground: false,
            }),
        );
}

function applyTaskDefinitions(extension: ExtensionDescription, value: unknown): () => void {
    const types = (Array.isArray(value) ? value : []).flatMap((d: { type?: unknown }) => (typeof d.type === 'string' ? [d.type] : []));
    for (const type of types) taskTypes.set(type, extension.id);
    return () => {
        for (const type of types) if (taskTypes.get(type) === extension.id) taskTypes.delete(type);
    };
}

function applyNamed<T extends { name?: string }>(value: unknown, register: (name: string, spec: T) => () => void): () => void {
    const removers = (Array.isArray(value) ? (value as T[]) : []).flatMap((spec) => (typeof spec?.name === 'string' ? [register(spec.name, spec)] : []));
    return () => {
        for (const remove of removers) remove();
    };
}

let registered = false;

/** Lists extension tasks in Run Task and declares `taskDefinitions`, `problemMatchers` and `problemPatterns`. Runs once. */
function registerTaskSupport(): void {
    if (registered) return;
    registered = true;
    registerTaskSource(async () => (await providedTasks(null)).map(({ connection, task }) => toRunTask(connection, task)));
    registerContributionPoint('taskDefinitions', applyTaskDefinitions);
    registerContributionPoint('problemPatterns', (_extension, value) => applyNamed<PatternSpec & { patterns?: PatternSpec[] }>(value, (name, spec) => registerNamedPattern(name, spec.patterns ?? spec)));
    registerContributionPoint('problemMatchers', (_extension, value) => applyNamed<MatcherSpec>(value, registerNamedMatcher));
}

function installPseudoterminals(connection: HostConnection): void {
    const terminal = (handle: number) => pseudoTerminals.get(ptyKey(connection, handle));
    connection.rpc.handle('$ptyWrite', (handle: number, data: string) => terminal(handle)?.receive(data));
    connection.rpc.handle('$ptyName', (handle: number, name: string) => terminal(handle)?.setName(name));
    connection.rpc.handle('$ptyExit', (handle: number, code: number | null) => terminal(handle)?.processExited(code));
    connection.onDispose(() => {
        for (const [key, instance] of pseudoTerminals) if (key.startsWith(`${connection.id}:`)) instance.processExited(null);
    });
}

export function installTasks(connection: HostConnection): void {
    registerTaskSupport();
    installPseudoterminals(connection);
    connection.rpc.handle('$tasksAttach', () => void listeners.add(connection));
    connection.rpc.handle('$registerTaskProvider', (handle: number, type: string) => void providers.set(ptyKey(connection, handle), { connection, handle, type }));
    connection.rpc.handle('$unregisterTaskProvider', (handle: number) => void providers.delete(ptyKey(connection, handle)));
    connection.rpc.handle('$executeTask', async (task: TaskDto) => (await executeTask(connection, task)).id);
    connection.rpc.handle('$taskTerminate', (id: number) => executions.get(id)?.terminal.kill());
    connection.rpc.handle('$fetchTasks', async (type: string | null) => {
        const [provided, detected] = await Promise.all([providedTasks(type), workspaceTaskDtos(type)]);
        return [...provided.map(({ connection: owner, task }) => ({ task, local: owner === connection })), ...detected.map((task) => ({ task, local: false }))];
    });
    connection.onDispose(() => {
        listeners.delete(connection);
        for (const [key, provider] of providers) if (provider.connection === connection) providers.delete(key);
    });
}
