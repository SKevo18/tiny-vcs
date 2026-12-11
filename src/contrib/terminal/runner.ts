import { untrack } from 'solid-js';
import { activeInput, inputPath } from '../../editor/editors';
import { basename, dirname, extname, relative } from '../../lib/paths';
import { appInfo } from '../../lib/platform';
import { workspaceRoot } from '../../workspace';
import type { PseudoBackend, TerminalInstance } from './instance';
import { LineSplitter, type Matcher, ProblemCollector } from './problem-matchers';
import { addTaskProblem, clearTaskProblems, taskProblemCount } from './problems';
import { allTerminals, createTerminal, revealTerminal } from './state';
import type { Presentation } from './tasks-json';

export interface RunSpec {
    /** Identifies the task across runs, for its problems and its dedicated terminal. */
    key: string;
    label: string;
    kind: 'shell' | 'process' | 'custom';
    /** The command line of a shell task or the program of a process task. Variables are filled in here. */
    command: string;
    args?: string[];
    shell?: { executable?: string; args?: string[] };
    cwd?: string;
    env?: Record<string, string>;
    /** The Pseudoterminal of a custom task. */
    pseudo?: PseudoBackend;
    matchers: Matcher[];
    isBackground: boolean;
    presentation: Presentation;
}

export interface RunningTask {
    terminal: TerminalInstance;
    /** Resolves with the exit code when the process ends. */
    exit: Promise<number | null>;
    /**
     * Resolves when tasks that depend on this one may start. That is the exit for ordinary tasks, and the
     * end of the first watch cycle for background tasks with a background matcher.
     */
    ready: Promise<number | null>;
}

/** The values of the `${...}` variables VS Code fills in task commands, arguments and folders. */
function taskVariables(root: string): Record<string, string> {
    const input = untrack(activeInput);
    const file = (input && inputPath(input)) ?? '';
    const name = basename(file);
    const relativeFile = (file && relative(root, file)) || file;
    return {
        workspaceFolder: root,
        workspaceRoot: root,
        cwd: root,
        workspaceFolderBasename: basename(root),
        file,
        fileDirname: file ? dirname(file) : root,
        fileBasename: name,
        fileExtname: extname(file),
        fileBasenameNoExtension: name.slice(0, name.length - extname(file).length),
        relativeFile,
        relativeFileDirname: relativeFile ? dirname(relativeFile) : '',
        pathSeparator: appInfo().platform === 'windows' ? '\\' : '/',
    };
}

/** Fills `${workspaceFolder}`, `${file}` and the other task variables in `text`. Unknown variables stay. */
export function resolveTaskVariables(text: string, root = workspaceRoot() ?? ''): string {
    const values = taskVariables(root);
    return text.replaceAll(/\$\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}

function shellArgs(command: string, shell: RunSpec['shell']): string[] {
    const given = shell?.args;
    if (appInfo().platform === 'windows') return [...(given ?? ['/d', '/c']), command];
    return [...(given ?? []), ...(given?.includes('-c') ? [] : ['-c']), command];
}

/** Terminals tasks ran in, with the key of the task that used each last. */
const taskTerminals = new Map<TerminalInstance, string>();

function reusable(spec: RunSpec): TerminalInstance | undefined {
    if (spec.presentation.panel === 'new') return undefined;
    const open = new Set(untrack(allTerminals));
    for (const [terminal, key] of taskTerminals) {
        if (!open.has(terminal)) taskTerminals.delete(terminal);
        else if (terminal.exited() && (spec.presentation.panel === 'shared' || key === spec.key)) return terminal;
    }
    return undefined;
}

function openTerminal(spec: RunSpec): TerminalInstance {
    const root = workspaceRoot() ?? '';
    const cwd = spec.cwd ? resolveTaskVariables(spec.cwd, root) : root;
    const launch =
        spec.kind === 'custom'
            ? { name: spec.label, cwd, pseudo: spec.pseudo }
            : spec.kind === 'process'
              ? { name: spec.label, cwd, shell: spec.command, args: spec.args ?? [], env: spec.env, pseudo: undefined }
              : { name: spec.label, cwd, shell: spec.shell?.executable, args: shellArgs(spec.command, spec.shell), env: spec.env, pseudo: undefined };
    const previous = reusable(spec);
    if (previous) {
        if (!spec.presentation.clear) previous.term.write('\r\n');
        previous.relaunch(launch, spec.presentation.clear);
    }
    const terminal = previous ?? createTerminal(launch);
    taskTerminals.set(terminal, spec.key);
    if (spec.presentation.echo && spec.kind !== 'custom') {
        const shown = spec.kind === 'process' ? [spec.command, ...(spec.args ?? [])].join(' ') : spec.command;
        terminal.term.write(`\x1b[1m * Executing task: ${shown}\x1b[0m\r\n\r\n`);
    }
    return terminal;
}

/** Scans a task's output with its matchers. Background matchers clear their problems when a watch cycle begins and call `onCycleEnd` when it ends. */
function watchOutput(spec: RunSpec, terminal: TerminalInstance, onCycleEnd: () => void): () => void {
    if (spec.matchers.length === 0) return () => undefined;
    const collectors = spec.matchers.map((matcher) => new ProblemCollector(matcher, (base) => resolveTaskVariables(base), (problem) => addTaskProblem(spec.key, problem)));
    const splitter = new LineSplitter();
    const onLine = (line: string) => {
        for (const collector of collectors) {
            const background = collector.matcher.background;
            if (background?.begins?.test(line)) clearTaskProblems(spec.key, collector.matcher.owner);
            collector.line(line);
            if (background?.ends?.test(line)) onCycleEnd();
        }
    };
    const off = terminal.onOutput((data) => splitter.push(data, onLine));
    return () => {
        off();
        splitter.flush(onLine);
    };
}

/** Ends the running process of a task, like VS Code's restart when a running task is started again. */
async function stopRunning(key: string): Promise<void> {
    const running = [...taskTerminals].find(([terminal, owner]) => owner === key && !terminal.exited())?.[0];
    if (!running) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    running.onExit(() => resolve());
    running.kill();
    await promise;
}

/** Runs a task in a terminal, reusing one as `presentation.panel` asks, and turns its output into problems. */
export async function runInTerminal(spec: RunSpec): Promise<RunningTask> {
    await stopRunning(spec.key);
    clearTaskProblems(spec.key);
    const terminal = openTerminal(spec);
    const ready = Promise.withResolvers<number | null>();
    const waitsForCycle = spec.isBackground && spec.matchers.some((m) => m.background?.ends);
    if (spec.isBackground && !waitsForCycle) ready.resolve(null);
    const stopWatching = watchOutput(spec, terminal, () => ready.resolve(0));
    const exit = Promise.withResolvers<number | null>();
    terminal.onExit((code) => {
        stopWatching();
        ready.resolve(code);
        exit.resolve(code);
        if (spec.presentation.reveal === 'silent' && (code !== 0 || taskProblemCount(spec.key) > 0)) revealTerminal(terminal, false);
    });
    if (spec.presentation.reveal === 'always') revealTerminal(terminal, spec.presentation.focus);
    terminal.start();
    return { terminal, exit: exit.promise, ready: ready.promise };
}
