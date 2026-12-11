import * as jsonc from 'jsonc-parser';
import { join } from '../../lib/paths';
import { appInfo } from '../../lib/platform';
import { call } from '../../lib/rpc';
import { loadState, saveState } from '../../lib/storage';
import { notify } from '../../workbench/notifications';
import { type QuickPickItem, showInputBox, showQuickPick } from '../../workbench/quickinput';
import { workspaceRoot } from '../../workspace';
import { type Matcher, resolveMatcher } from './problem-matchers';
import { type RunningTask, resolveTaskVariables, runInTerminal } from './runner';
import { DEFAULT_PRESENTATION, type JsonTaskDef, type MatcherRef, type Presentation, parseTasksJson, quoteArg } from './tasks-json';

/** What tasks.json changes about a task it configures, like its problem matchers. */
export interface RunOverrides {
    matchers?: Matcher[];
    presentation?: Presentation;
    isBackground?: boolean;
}

export interface Task {
    source: string;
    label: string;
    command: string;
    detail?: string;
    cwd?: string;
    /** Asks for arguments before running, like just recipes with required parameters. */
    promptArgs?: boolean;
    group?: { kind: string; isDefault: boolean };
    /** The properties that identify a provided task, so a tasks.json entry of its type can configure it. */
    definition?: Record<string, unknown>;
    /** Labels of the tasks that run first, all at once or one after another. */
    dependsOn?: string[];
    dependsOrder?: 'parallel' | 'sequence';
    /** Left out of Run Task, but still available to `dependsOn`. */
    hidden?: boolean;
    overrides?: RunOverrides;
    /** Starts the task. Without it, `command` runs as a shell command in a task terminal. */
    run?: (overrides: RunOverrides) => Promise<RunningTask | undefined>;
}

type TaskSource = (root: string) => Promise<Task[]>;

const sources = new Set<TaskSource>();

/** Adds tasks from elsewhere, like extension task providers, to Run Task. Returns the unregister function. */
export function registerTaskSource(source: TaskSource): () => void {
    sources.add(source);
    return () => sources.delete(source);
}

interface TaskItem extends QuickPickItem {
    task: Task;
}

const RECENT_LIMIT = 10;
let lastTask: Task | undefined;

const taskId = (task: Task) => `${task.source}:${task.label}`;
const recentKey = (root: string) => `terminal.recentTasks:${root}`;

async function readText(path: string): Promise<string | undefined> {
    try {
        const file = await call<{ content: string; binary: boolean }>('fs.readFile', { path });
        return file.binary ? undefined : file.content;
    } catch {
        // A missing file just means this kind of task does not exist in the folder.
        return undefined;
    }
}

async function exists(path: string): Promise<boolean> {
    return (await call<unknown>('fs.stat', { path })) !== null;
}

async function firstExisting(root: string, names: string[]): Promise<string | undefined> {
    const found = await Promise.all(names.map((name) => exists(join(root, name))));
    return names[found.indexOf(true)];
}

interface JustRecipe {
    doc: string | null;
    private: boolean;
    parameters: { default: unknown; kind: string }[];
}

async function justTasks(root: string): Promise<Task[]> {
    if (!(await firstExisting(root, ['justfile', 'Justfile', '.justfile']))) return [];
    if (!(await call<string | null>('proc.which', { command: 'just' }))) return [];
    const result = await call<{ code: number | null; stdout: string }>('proc.run', { command: 'just', args: ['--dump', '--dump-format', 'json'], cwd: root });
    if (result.code !== 0) return [];
    const dump = JSON.parse(result.stdout) as { first?: string; recipes: Record<string, JustRecipe> };
    return Object.entries(dump.recipes)
        .filter(([name, recipe]) => !recipe.private && !name.startsWith('_'))
        .toSorted(([a], [b]) => Number(b === dump.first) - Number(a === dump.first))
        .map(([name, recipe]) => ({
            source: 'just',
            label: name,
            command: `just ${name}`,
            detail: recipe.doc ?? undefined,
            promptArgs: recipe.parameters.some((p) => p.default === null && p.kind === 'singular'),
        }));
}

async function packageRunner(root: string): Promise<string> {
    const lock = await firstExisting(root, ['bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock']);
    if (lock?.startsWith('bun')) return 'bun run';
    if (lock === 'pnpm-lock.yaml') return 'pnpm';
    return lock === 'yarn.lock' ? 'yarn' : 'npm run';
}

function scriptsOf(text: string | undefined): [string, string][] {
    if (!text) return [];
    const parsed: unknown = jsonc.parse(text);
    if (!parsed || typeof parsed !== 'object' || !('scripts' in parsed)) return [];
    const scripts = parsed.scripts;
    if (!scripts || typeof scripts !== 'object') return [];
    return Object.entries(scripts).map(([name, body]): [string, string] => [name, Array.isArray(body) ? body.join(' && ') : String(body)]);
}

async function packageTasks(root: string): Promise<Task[]> {
    const scripts = scriptsOf(await readText(join(root, 'package.json')));
    if (scripts.length === 0) return [];
    const runner = await packageRunner(root);
    const source = runner.split(' ')[0];
    return scripts.map(([name, body]) => ({ source, label: name, command: `${runner} ${name}`, detail: body }));
}

async function composerTasks(root: string): Promise<Task[]> {
    const scripts = scriptsOf(await readText(join(root, 'composer.json')));
    return scripts.map(([name, body]) => ({ source: 'composer', label: name, command: `composer run-script ${name}`, detail: body }));
}

async function makeTasks(root: string): Promise<Task[]> {
    const name = await firstExisting(root, ['GNUmakefile', 'makefile', 'Makefile']);
    const text = name && (await readText(join(root, name)));
    if (!text) return [];
    const targets = new Set<string>();
    for (const match of text.matchAll(/^([\w.-]+)\s*:(?!=)/gm)) {
        if (!match[1].startsWith('.')) targets.add(match[1]);
    }
    return [...targets].map((target) => ({ source: 'make', label: target, command: `make ${target}` }));
}

async function cargoTasks(root: string): Promise<Task[]> {
    if (!(await exists(join(root, 'Cargo.toml')))) return [];
    return ['build', 'test', 'run', 'clippy'].map((sub) => ({ source: 'cargo', label: `cargo ${sub}`, command: `cargo ${sub}` }));
}

async function goTasks(root: string): Promise<Task[]> {
    if (!(await exists(join(root, 'go.mod')))) return [];
    return ['build', 'test'].map((sub) => ({ source: 'go', label: `go ${sub}`, command: `go ${sub} ./...` }));
}

interface JsonTaskHelpers {
    root: string;
    packageRunner(): Promise<string>;
    exists(path: string): Promise<boolean>;
    /** Tasks extensions provide, for entries of a custom type. */
    provided(): Promise<Task[]>;
}

const sameDefinition = (want: Record<string, unknown>, have: Record<string, unknown>) => Object.entries(want).every(([key, value]) => JSON.stringify(have[key]) === JSON.stringify(value));

function matchersOf(refs: MatcherRef[]): Matcher[] {
    return refs.flatMap((ref) => {
        const matcher = resolveMatcher(ref);
        if (!matcher) console.warn('unknown problem matcher', ref);
        return matcher ?? [];
    });
}

/** The command line and matchers of the task types Tiny VSC runs itself without an extension. */
async function builtinCommand(def: JsonTaskDef, helpers: JsonTaskHelpers): Promise<{ command: string; cwd?: string; matchers: MatcherRef[] } | undefined> {
    const definition = def.definition;
    if (def.type === 'shell' || def.type === 'process') return def.command ? { command: def.command, cwd: def.options.cwd, matchers: def.matchers } : undefined;
    if (def.type === 'npm' && typeof definition.script === 'string') {
        const cwd = typeof definition.path === 'string' ? join(helpers.root, definition.path) : def.options.cwd;
        return { command: `${await helpers.packageRunner()} ${definition.script}`, cwd, matchers: def.matchers };
    }
    if (def.type === 'typescript') {
        const local = join(helpers.root, 'node_modules', '.bin', 'tsc');
        const tsc = (await helpers.exists(local)) ? local : 'tsc';
        const watch = definition.option === 'watch';
        const project = typeof definition.tsconfig === 'string' ? definition.tsconfig : 'tsconfig.json';
        return { command: `${quoteArg(tsc)} -p ${quoteArg(project)}${watch ? ' --watch' : ''}`, cwd: def.options.cwd, matchers: def.defaultMatchers ? [watch ? '$tsc-watch' : '$tsc'] : def.matchers };
    }
    return undefined;
}

/** A tasks.json entry as a Run Task entry. Custom types run the provided task with the same definition. */
async function jsonTask(def: JsonTaskDef, helpers: JsonTaskHelpers): Promise<Task> {
    const isBackground = def.isBackground || (def.type === 'typescript' && def.definition.option === 'watch');
    const overrides: RunOverrides = { matchers: def.defaultMatchers ? undefined : matchersOf(def.matchers), presentation: def.presentation, isBackground };
    const base = { source: 'tasks.json', label: def.label, detail: def.detail, group: def.group, dependsOn: def.dependsOn, dependsOrder: def.dependsOrder, hidden: def.hide, definition: def.definition, overrides };
    if (def.type === 'compound') return { ...base, command: def.dependsOn.join(', '), run: async () => undefined };
    const builtin = await builtinCommand(def, helpers);
    if (builtin) {
        const isProcess = def.type === 'process';
        const command = isProcess ? builtin.command : [builtin.command, ...def.args].join(' ');
        const run = async (o: RunOverrides) =>
            runInTerminal({
                key: `tasks.json:${def.label}`,
                label: def.label,
                kind: isProcess ? 'process' : 'shell',
                command: resolveTaskVariables(command, helpers.root),
                args: isProcess ? def.args.map((a) => resolveTaskVariables(a, helpers.root)) : undefined,
                shell: def.options.shell,
                cwd: builtin.cwd,
                env: def.options.env,
                matchers: o.matchers ?? matchersOf(builtin.matchers),
                isBackground: o.isBackground ?? isBackground,
                presentation: o.presentation ?? DEFAULT_PRESENTATION,
            });
        return { ...base, command: isProcess ? [command, ...def.args].join(' ') : command, run };
    }
    const run = async (o: RunOverrides) => {
        const target = (await helpers.provided()).find((t) => t.definition && sameDefinition(def.definition, t.definition));
        if (!target?.run) {
            notify.warn(`No extension provides a '${def.type}' task matching '${def.label}'.`);
            return undefined;
        }
        return target.run(o);
    };
    return { ...base, command: `${def.type} task`, run };
}

async function vscodeTasks(root: string): Promise<Task[]> {
    const text = await readText(join(root, '.vscode', 'tasks.json'));
    if (!text) return [];
    const defs = parseTasksJson(jsonc.parse(text, [], { allowTrailingComma: true }), appInfo().platform);
    const helpers = { root, packageRunner: () => packageRunner(root), exists, provided: () => settledTasks([...sources], root) };
    return Promise.all(defs.map((def) => jsonTask(def, helpers)));
}

/** Detected tasks named `build` or `test` join that group, like VS Code's npm and cargo tasks. */
function withGroup(task: Task): Task {
    if (task.group) return task;
    const last = task.label.split(/[\s:]+/).at(-1);
    return last === 'build' || last === 'test' ? { ...task, group: { kind: last, isDefault: false } } : task;
}

/** Tasks Tiny VSC itself finds in the workspace root, grouped by where they come from. */
export async function detectWorkspaceTasks(root: string): Promise<Task[]> {
    return settledTasks([justTasks, packageTasks, makeTasks, cargoTasks, goTasks, composerTasks, vscodeTasks], root);
}

async function settledTasks(detectors: TaskSource[], root: string): Promise<Task[]> {
    const results = await Promise.allSettled(detectors.map((detect) => detect(root)));
    return results.flatMap((r) => {
        if (r.status === 'fulfilled') return r.value.map(withGroup);
        console.warn('task detection failed', r.reason);
        return [];
    });
}

/** Detected tasks followed by the tasks of registered sources. */
export async function detectTasks(root: string): Promise<Task[]> {
    const [own, provided] = await Promise.all([detectWorkspaceTasks(root), settledTasks([...sources], root)]);
    return [...own, ...provided];
}

const failed = (code: number | null) => typeof code === 'number' && code !== 0;

/** Runs the tasks `task` depends on. Resolves false when one is missing, fails or would run in a cycle. */
async function runDependencies(task: Task, all: () => Promise<Task[]>, chain: ReadonlySet<string>): Promise<boolean> {
    const tasks = await all();
    const deps = (task.dependsOn ?? []).map((label) => ({ label, dep: tasks.find((t) => t.label === label || `${t.source}: ${t.label}` === label) }));
    const missing = deps.find((d) => !d.dep);
    if (missing) {
        notify.error(`Task '${task.label}' depends on '${missing.label}', which does not exist.`);
        return false;
    }
    const runOne = async (dep: Task) => {
        if (chain.has(taskId(dep))) {
            notify.error(`Task '${dep.label}' depends on itself.`);
            return false;
        }
        const running = await startTask(dep, all, new Set([...chain, taskId(dep)]));
        return running !== undefined && !failed(await running.ready);
    };
    const list = deps.flatMap((d) => d.dep ?? []);
    if (task.dependsOrder === 'sequence') {
        for (const dep of list) if (!(await runOne(dep))) return false;
        return true;
    }
    return (await Promise.all(list.map(runOne))).every(Boolean);
}

/** Starts a task after its dependencies. Resolves undefined when nothing ran. */
async function startTask(task: Task, all: () => Promise<Task[]>, chain: ReadonlySet<string>): Promise<RunningTask | undefined> {
    if (task.dependsOn?.length && !(await runDependencies(task, all, chain))) return undefined;
    const overrides = task.overrides ?? {};
    if (task.run) return task.run(overrides);
    if (!task.command) return undefined;
    return runInTerminal({
        key: taskId(task),
        label: task.label,
        kind: 'shell',
        command: resolveTaskVariables(task.command),
        cwd: task.cwd,
        matchers: overrides.matchers ?? [],
        isBackground: overrides.isBackground ?? false,
        presentation: overrides.presentation ?? DEFAULT_PRESENTATION,
    });
}

async function runTask(task: Task, root: string): Promise<void> {
    let command = task.command;
    if (task.promptArgs) {
        const args = await showInputBox({ title: task.command, prompt: `Arguments for ${task.command}`, placeholder: 'Arguments' });
        if (args === undefined) return;
        if (args.trim()) command = `${command} ${args.trim()}`;
    }
    lastTask = { ...task, command, promptArgs: false };
    const recent = await loadState<string[]>(recentKey(root), []);
    saveState(recentKey(root), [taskId(task), ...recent.filter((id) => id !== taskId(task))].slice(0, RECENT_LIMIT));
    await startTask(lastTask, () => detectTasks(root), new Set([taskId(task)]));
}

function toItems(tasks: Task[], recent: string[]): TaskItem[] {
    const byId = new Map(tasks.map((t) => [taskId(t), t]));
    const recentTasks = recent.flatMap((id) => byId.get(id) ?? []);
    const item = (task: Task, separator: string | undefined): TaskItem => ({ label: task.label, description: task.command, detail: task.detail, separator, task });
    const items = recentTasks.map((task, i) => item(task, i === 0 ? 'recently used' : undefined));
    const rest = tasks.filter((t) => !recentTasks.includes(t));
    for (const [source, group] of Object.entries(Object.groupBy(rest, (t) => t.source))) {
        group?.forEach((task, i) => items.push(item(task, i === 0 ? source : undefined)));
    }
    return items;
}

async function pick(root: string, tasks: Task[], placeholder: string): Promise<void> {
    const recent = await loadState<string[]>(recentKey(root), []);
    const picked = await showQuickPick<TaskItem>({ placeholder, items: toItems(tasks, recent), matchOnDescription: true });
    if (picked) await runTask(picked.task, root);
}

async function visibleTasks(): Promise<{ root: string; tasks: Task[] } | undefined> {
    const root = workspaceRoot();
    if (!root) {
        notify.info('Open a folder to run its tasks.');
        return undefined;
    }
    const tasks = (await detectTasks(root)).filter((t) => !t.hidden);
    if (tasks.length === 0) {
        notify.info('No tasks found. Tiny VSC detects justfile, package.json, Makefile, Cargo.toml, go.mod, composer.json, .vscode/tasks.json and tasks that extensions provide.');
        return undefined;
    }
    return { root, tasks };
}

/** Quick pick of every detected task. Running one opens a terminal named after it. */
export async function pickAndRunTask(): Promise<void> {
    const found = await visibleTasks();
    if (found) await pick(found.root, found.tasks, 'Select the task to run');
}

/** Run Build Task and Run Test Task. Runs the group's default task, or offers the group's tasks, or every task when the group is empty. */
export async function runGroupTask(kind: 'build' | 'test'): Promise<void> {
    const found = await visibleTasks();
    if (!found) return;
    const inGroup = found.tasks.filter((t) => t.group?.kind === kind);
    const preferred = inGroup.find((t) => t.group?.isDefault);
    if (preferred) await runTask(preferred, found.root);
    else await pick(found.root, inGroup.length ? inGroup : found.tasks, `Select the ${kind} task to run`);
}

export async function reRunTask(): Promise<void> {
    const root = workspaceRoot();
    if (lastTask && root) {
        await startTask(lastTask, () => detectTasks(root), new Set([taskId(lastTask)]));
        return;
    }
    const recent = root ? await loadState<string[]>(recentKey(root), []) : [];
    const task = root && recent[0] ? (await detectTasks(root)).find((t) => taskId(t) === recent[0]) : undefined;
    if (task && root) await runTask(task, root);
    else await pickAndRunTask();
}
