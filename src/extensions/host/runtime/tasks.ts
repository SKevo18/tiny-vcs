import { CancellationTokenSource, Disposable, type Event, EventEmitter } from './events';
import { NotSupportedError, rpc } from './host';
import type { WorkspaceFolder } from './workspace';

export interface TaskDefinition {
    readonly type: string;
    readonly [name: string]: unknown;
}

export class TaskGroup {
    static readonly Clean = new TaskGroup('clean', 'Clean');
    static readonly Build = new TaskGroup('build', 'Build');
    static readonly Rebuild = new TaskGroup('rebuild', 'Rebuild');
    static readonly Test = new TaskGroup('test', 'Test');
    isDefault: boolean | undefined;
    readonly id: string;
    readonly label: string;

    constructor(id: string, label: string) {
        this.id = id;
        this.label = label;
    }
}

export enum TaskScope {
    Global = 1,
    Workspace = 2,
}

export enum TaskRevealKind {
    Always = 1,
    Silent = 2,
    Never = 3,
}

export enum TaskPanelKind {
    Shared = 1,
    Dedicated = 2,
    New = 3,
}

export enum ShellQuoting {
    Escape = 1,
    Strong = 2,
    Weak = 3,
}

export interface ShellQuotedString {
    value: string;
    quoting: ShellQuoting;
}

type ShellArg = string | ShellQuotedString;

interface ExecutionOptions {
    cwd?: string;
    env?: Record<string, string>;
}

interface ShellExecutionOptions extends ExecutionOptions {
    executable?: string;
    shellArgs?: string[];
}

export class ShellExecution {
    commandLine: string | undefined;
    command: ShellArg | undefined;
    args: ShellArg[];
    options: ShellExecutionOptions | undefined;

    constructor(commandLineOrCommand: ShellArg, argsOrOptions?: ShellArg[] | ShellExecutionOptions, options?: ShellExecutionOptions) {
        if (Array.isArray(argsOrOptions)) {
            this.command = commandLineOrCommand;
            this.args = argsOrOptions;
            this.options = options;
        } else {
            this.commandLine = typeof commandLineOrCommand === 'string' ? commandLineOrCommand : commandLineOrCommand.value;
            this.args = [];
            this.options = argsOrOptions;
        }
    }
}

export class ProcessExecution {
    process: string;
    args: string[];
    options: ExecutionOptions | undefined;

    constructor(process: string, argsOrOptions?: string[] | ExecutionOptions, options?: ExecutionOptions) {
        this.process = process;
        this.args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
        this.options = Array.isArray(argsOrOptions) ? options : argsOrOptions;
    }
}

export interface TerminalDimensions {
    columns: number;
    rows: number;
}

export interface Pseudoterminal {
    onDidWrite: Event<string>;
    onDidClose?: Event<number | void>;
    onDidChangeName?: Event<string>;
    onDidOverrideDimensions?: Event<TerminalDimensions | undefined>;
    open(initialDimensions: TerminalDimensions | undefined): void;
    close(): void;
    handleInput?(data: string): void;
    setDimensions?(dimensions: TerminalDimensions): void;
}

export class CustomExecution {
    readonly callback: (resolvedDefinition: TaskDefinition) => Pseudoterminal | Promise<Pseudoterminal>;

    constructor(callback: (resolvedDefinition: TaskDefinition) => Pseudoterminal | Promise<Pseudoterminal>) {
        this.callback = callback;
    }
}

type Execution = ShellExecution | ProcessExecution | CustomExecution;
type Scope = TaskScope | WorkspaceFolder;

export class Task {
    definition: TaskDefinition;
    scope: Scope | undefined;
    name: string;
    source: string;
    execution: Execution | undefined;
    problemMatchers: string[];
    isBackground = false;
    group: TaskGroup | undefined;
    detail: string | undefined;
    presentationOptions: { reveal?: TaskRevealKind; focus?: boolean; panel?: TaskPanelKind; clear?: boolean; echo?: boolean } = {};
    runOptions: { reevaluateOnRerun?: boolean } = {};

    /** Also takes VS Code's older form without a scope, `(definition, name, source, execution, problemMatchers)`. */
    constructor(definition: TaskDefinition, scopeOrName: Scope | string, nameOrSource: string, sourceOrExecution?: string | Execution, executionOrMatchers?: Execution | string | string[], problemMatchers?: string | string[]) {
        this.definition = definition;
        if (typeof scopeOrName === 'string') {
            this.name = scopeOrName;
            this.source = nameOrSource;
            this.execution = sourceOrExecution as Execution | undefined;
            this.problemMatchers = toList(executionOrMatchers as string | string[] | undefined);
        } else {
            this.scope = scopeOrName;
            this.name = nameOrSource;
            this.source = typeof sourceOrExecution === 'string' ? sourceOrExecution : '';
            this.execution = executionOrMatchers as Execution | undefined;
            this.problemMatchers = toList(problemMatchers);
        }
    }

    get hasDefinedMatchers(): boolean {
        return this.problemMatchers.length > 0;
    }
}

function toList(value: string | string[] | undefined): string[] {
    if (value === undefined) return [];
    return Array.isArray(value) ? value : [value];
}

export interface TaskDto {
    handle: number;
    label: string;
    source: string;
    detail?: string;
    definition: Record<string, unknown>;
    group?: string;
    groupDefault: boolean;
    problemMatchers: string[];
    presentation: { reveal: 'always' | 'silent' | 'never'; panel: 'shared' | 'dedicated' | 'new'; focus: boolean; clear: boolean; echo: boolean };
    kind: 'shell' | 'process' | 'custom';
    /** The command line of a shell task, or the program of a process task. */
    command: string;
    args?: string[];
    shell?: { executable?: string; args?: string[] };
    cwd?: string;
    env?: Record<string, string>;
    isBackground: boolean;
}

const SAFE_ARG = /^[\w./:=@%+,-]+$/;

/** Quotes one argument for a POSIX shell the way the ShellQuotedString asks. Plain strings are quoted when needed. */
export function quoteShellArg(arg: ShellArg): string {
    const value = typeof arg === 'string' ? arg : arg.value;
    const quoting = typeof arg === 'string' ? ShellQuoting.Strong : arg.quoting;
    if (typeof arg === 'string' && SAFE_ARG.test(value)) return value;
    if (quoting === ShellQuoting.Escape) return value.replaceAll(/([^\w./:=@%+,-])/g, '\\$1');
    if (quoting === ShellQuoting.Weak) return `"${value.replaceAll(/(["\\$`])/g, '\\$1')}"`;
    return `'${value.replaceAll("'", "'\\''")}'`;
}

export function shellCommandLine(execution: ShellExecution): string {
    if (execution.commandLine !== undefined) return execution.commandLine;
    const command = execution.command === undefined ? '' : quoteShellArg(execution.command);
    return [command, ...execution.args.map(quoteShellArg)].join(' ');
}

let nextTaskHandle = 1;
const taskHandles = new WeakMap<Task, number>();
const tasksByHandle = new Map<number, Task>();

function handleOf(task: Task): number {
    let handle = taskHandles.get(task);
    if (handle === undefined) {
        handle = nextTaskHandle++;
        taskHandles.set(task, handle);
    }
    tasksByHandle.set(handle, task);
    return handle;
}

function executionDto(execution: Execution | undefined): Pick<TaskDto, 'kind' | 'command' | 'args' | 'shell' | 'cwd' | 'env'> {
    if (execution instanceof ProcessExecution) return { kind: 'process', command: execution.process, args: execution.args, cwd: execution.options?.cwd, env: execution.options?.env };
    if (execution instanceof ShellExecution) {
        const options = execution.options;
        return { kind: 'shell', command: shellCommandLine(execution), shell: { executable: options?.executable, args: options?.shellArgs }, cwd: options?.cwd, env: options?.env };
    }
    if (execution instanceof CustomExecution) return { kind: 'custom', command: '' };
    throw new Error('The task has no execution');
}

export function toTaskDto(task: Task): TaskDto {
    return {
        handle: handleOf(task),
        label: task.name,
        source: task.source,
        detail: task.detail,
        definition: { ...task.definition },
        group: task.group?.id,
        groupDefault: task.group?.isDefault === true,
        problemMatchers: task.problemMatchers,
        presentation: presentationDto(task.presentationOptions),
        isBackground: task.isBackground,
        ...executionDto(task.execution),
    };
}

function presentationDto(options: Task['presentationOptions']): TaskDto['presentation'] {
    const reveal = options.reveal === TaskRevealKind.Silent ? 'silent' : options.reveal === TaskRevealKind.Never ? 'never' : 'always';
    const panel = options.panel === TaskPanelKind.Dedicated ? 'dedicated' : options.panel === TaskPanelKind.New ? 'new' : 'shared';
    return { reveal, panel, focus: options.focus === true, clear: options.clear === true, echo: options.echo !== false };
}

/** The Task a DTO came from when this host made it, or a new Task with the same command otherwise. */
function fromTaskDto(dto: TaskDto, local: boolean): Task {
    const own = local ? tasksByHandle.get(dto.handle) : undefined;
    if (own) return own;
    const options = { cwd: dto.cwd, env: dto.env };
    const execution = dto.kind === 'process' ? new ProcessExecution(dto.command, dto.args ?? [], options) : dto.kind === 'shell' ? new ShellExecution(dto.command, { ...options, executable: dto.shell?.executable, shellArgs: dto.shell?.args }) : undefined;
    const task = new Task({ ...dto.definition, type: String(dto.definition.type ?? dto.source) }, TaskScope.Workspace, dto.label, dto.source, execution);
    task.detail = dto.detail;
    task.isBackground = dto.isBackground;
    return task;
}

interface TaskProvider {
    provideTasks(token: unknown): Task[] | undefined | null | Promise<Task[] | undefined | null>;
    resolveTask(task: Task, token: unknown): Task | undefined | null | Promise<Task | undefined | null>;
}

const providers = new Map<number, { type: string; provider: TaskProvider }>();
let nextProvider = 1;

export class TaskExecution {
    readonly #id: number;
    readonly task: Task;

    constructor(id: number, task: Task) {
        this.#id = id;
        this.task = task;
    }

    terminate(): void {
        rpc().notify('$taskTerminate', this.#id);
    }
}

const executions = new Map<number, TaskExecution>();
const started = new EventEmitter<{ execution: TaskExecution }>();
const ended = new EventEmitter<{ execution: TaskExecution }>();
const processStarted = new EventEmitter<{ execution: TaskExecution; processId: number }>();
const processEnded = new EventEmitter<{ execution: TaskExecution; exitCode: number | undefined }>();

function executionFor(id: number, dto: TaskDto, local: boolean): TaskExecution {
    let execution = executions.get(id);
    if (!execution) {
        execution = new TaskExecution(id, fromTaskDto(dto, local));
        executions.set(id, execution);
    }
    return execution;
}

/** Handles of the last two lists each provider returned. Older ones are forgotten, so providers that build new Tasks each time do not grow the map. */
const provided = new Map<number, number[][]>();

function rememberProvided(provider: number, handles: number[]): void {
    const [older, previous] = provided.get(provider) ?? [];
    const keep = new Set([...(previous ?? []), ...handles]);
    for (const handle of older ?? []) if (!keep.has(handle)) tasksByHandle.delete(handle);
    provided.set(provider, [previous ?? [], handles]);
}

async function provide(handle: number): Promise<TaskDto[]> {
    const entry = providers.get(handle);
    if (!entry) return [];
    const tasks = (await entry.provider.provideTasks(new CancellationTokenSource().token)) ?? [];
    const dtos = tasks.flatMap((task) => {
        try {
            return [toTaskDto(task)];
        } catch (err) {
            // A task without an execution cannot run, VS Code leaves it out of the list too.
            console.warn(`task ${task.name} skipped`, err);
            return [];
        }
    });
    rememberProvided(handle, dtos.map((dto) => dto.handle));
    return dtos;
}

async function customPty(handle: number): Promise<number> {
    const task = tasksByHandle.get(handle);
    if (!(task?.execution instanceof CustomExecution)) throw new Error('The task is not a custom execution task');
    const pty = await task.execution.callback(task.definition);
    return attachPseudoterminal(pty);
}

let installed = false;

/** Handlers for task and pseudoterminal calls from the window. Installed once, when an extension first uses the API. */
function installTaskHandlers(): void {
    if (installed) return;
    installed = true;
    const host = rpc();
    host.handle('$provideTasks', provide);
    host.handle('$taskCustomPty', customPty);
    host.handle('$taskStarted', (id: number, dto: TaskDto, local: boolean) => {
        const execution = executionFor(id, dto, local);
        started.fire({ execution });
        if (dto.kind !== 'custom') processStarted.fire({ execution, processId: 0 });
    });
    host.handle('$taskEnded', (id: number, dto: TaskDto, local: boolean, exitCode: number | null) => {
        const execution = executionFor(id, dto, local);
        executions.delete(id);
        if (dto.kind !== 'custom') processEnded.fire({ execution, exitCode: exitCode ?? undefined });
        ended.fire({ execution });
    });
    installPtyHandlers();
    host.notify('$tasksAttach');
}

async function resolveExecution(task: Task): Promise<Task> {
    if (task.execution) return task;
    const entry = [...providers.values()].find((p) => p.type === task.definition.type);
    const resolved = await entry?.provider.resolveTask(task, new CancellationTokenSource().token);
    if (!resolved?.execution) throw new NotSupportedError(`tasks.executeTask (a task of type '${task.definition.type}' that no provider in this host resolves)`);
    return resolved;
}

/** The `vscode.tasks` namespace. */
export function createTasksNamespace() {
    installTaskHandlers();
    return {
        registerTaskProvider: (type: string, provider: TaskProvider) => {
            const handle = nextProvider++;
            providers.set(handle, { type, provider });
            rpc().notify('$registerTaskProvider', handle, type);
            return new Disposable(() => {
                providers.delete(handle);
                rpc().notify('$unregisterTaskProvider', handle);
            });
        },
        fetchTasks: async (filter?: { type?: string }) => {
            const found = await rpc().request<{ task: TaskDto; local: boolean }[]>('$fetchTasks', filter?.type ?? null);
            return found.map(({ task, local }) => fromTaskDto(task, local));
        },
        executeTask: async (task: Task) => {
            const runnable = await resolveExecution(task);
            const dto = toTaskDto(runnable);
            const id = await rpc().request<number>('$executeTask', dto);
            return executionFor(id, dto, true);
        },
        get taskExecutions() {
            return [...executions.values()];
        },
        onDidStartTask: started.event,
        onDidEndTask: ended.event,
        onDidStartTaskProcess: processStarted.event,
        onDidEndTaskProcess: processEnded.event,
    };
}

export const taskTypes = { Task, TaskGroup, TaskScope, TaskRevealKind, TaskPanelKind, ShellQuoting, ShellExecution, ProcessExecution, CustomExecution, TaskExecution };

interface PtyEntry {
    pty: Pseudoterminal;
    subscriptions: Disposable[];
}

const ptys = new Map<number, PtyEntry>();
let nextPty = 1;
let ptyHandlers = false;

function dropPty(handle: number): void {
    const entry = ptys.get(handle);
    ptys.delete(handle);
    for (const subscription of entry?.subscriptions ?? []) subscription.dispose();
}

function installPtyHandlers(): void {
    if (ptyHandlers) return;
    ptyHandlers = true;
    const host = rpc();
    host.handle('$ptyOpen', (handle: number, columns: number, rows: number) => ptys.get(handle)?.pty.open({ columns, rows }));
    host.handle('$ptyInput', (handle: number, data: string) => ptys.get(handle)?.pty.handleInput?.(data));
    host.handle('$ptyResize', (handle: number, columns: number, rows: number) => ptys.get(handle)?.pty.setDimensions?.({ columns, rows }));
    host.handle('$ptyClose', (handle: number) => {
        const entry = ptys.get(handle);
        dropPty(handle);
        entry?.pty.close();
    });
}

/** Connects an extension's Pseudoterminal to the window. The returned handle names it in `$createTerminal`. */
export function attachPseudoterminal(pty: Pseudoterminal): number {
    installPtyHandlers();
    const handle = nextPty++;
    const subscriptions = [pty.onDidWrite((data) => rpc().notify('$ptyWrite', handle, data))];
    if (pty.onDidChangeName) subscriptions.push(pty.onDidChangeName((name) => rpc().notify('$ptyName', handle, name)));
    if (pty.onDidClose) {
        subscriptions.push(
            pty.onDidClose((code) => {
                dropPty(handle);
                rpc().notify('$ptyExit', handle, typeof code === 'number' ? code : null);
            }),
        );
    }
    ptys.set(handle, { pty, subscriptions });
    return handle;
}
