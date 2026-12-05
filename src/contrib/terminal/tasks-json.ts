import type { MatcherSpec } from './problem-matchers';

export interface Presentation {
    reveal: 'always' | 'silent' | 'never';
    focus: boolean;
    panel: 'shared' | 'dedicated' | 'new';
    clear: boolean;
    echo: boolean;
}

export const DEFAULT_PRESENTATION: Presentation = { reveal: 'always', focus: false, panel: 'shared', clear: false, echo: true };

type Arg = string | { value: string; quoting?: string };
export type MatcherRef = string | MatcherSpec;

interface JsonOptions {
    cwd?: string;
    env?: Record<string, string>;
    shell?: { executable?: string; args?: string[] };
}

interface JsonPresentation {
    reveal?: string;
    focus?: boolean;
    panel?: string;
    clear?: boolean;
    echo?: boolean;
}

/** One entry of `tasks` in `.vscode/tasks.json`, plus the top level, which holds defaults for every task. */
interface JsonTask {
    label?: string;
    taskName?: string;
    type?: string;
    command?: string;
    args?: Arg[];
    options?: JsonOptions;
    problemMatcher?: MatcherRef | MatcherRef[];
    isBackground?: boolean;
    presentation?: JsonPresentation;
    group?: string | { kind?: string; isDefault?: boolean | string };
    dependsOn?: string | { type?: string; label?: string } | (string | { type?: string; label?: string })[];
    dependsOrder?: string;
    detail?: string;
    hide?: boolean;
    script?: string;
    path?: string;
    tsconfig?: string;
    option?: string;
    osx?: JsonTask;
    linux?: JsonTask;
    windows?: JsonTask;
    tasks?: JsonTask[];
    [key: string]: unknown;
}

export interface JsonTaskDef {
    label: string;
    /** `shell` and `process` run as written. Other types, like `npm` or `typescript`, are filled in by the caller. */
    type: string;
    command?: string;
    args: string[];
    options: JsonOptions;
    matchers: MatcherRef[];
    /** True when the task named no `problemMatcher`, so a type may bring its own. */
    defaultMatchers: boolean;
    isBackground: boolean;
    presentation: Presentation;
    group?: { kind: string; isDefault: boolean };
    dependsOn: string[];
    dependsOrder: 'parallel' | 'sequence';
    detail?: string;
    hide: boolean;
    /** The properties that identify a task of a custom type, like `{ type: 'go', command: 'test' }`. */
    definition: Record<string, unknown>;
}

const NOT_DEFINITION = new Set(['label', 'taskName', 'problemMatcher', 'isBackground', 'presentation', 'group', 'dependsOn', 'dependsOrder', 'detail', 'hide', 'options', 'osx', 'linux', 'windows', 'runOptions', 'icon']);

const SAFE_ARG = /^[\w./:=@%+,-]+$/;

/** Quotes an argument for a POSIX shell when it needs it, as VS Code does for `args` of shell tasks. */
export function quoteArg(arg: Arg): string {
    const value = typeof arg === 'string' ? arg : arg.value;
    if (typeof arg !== 'string' && arg.quoting === 'escape') return value.replaceAll(/([^\w./:=@%+,-])/g, '\\$1');
    if (typeof arg !== 'string' && arg.quoting === 'weak') return `"${value.replaceAll(/(["\\$`])/g, '\\$1')}"`;
    return SAFE_ARG.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

function toPresentation(value: JsonPresentation | undefined): Presentation {
    const reveal = value?.reveal === 'silent' || value?.reveal === 'never' ? value.reveal : 'always';
    const panel = value?.panel === 'dedicated' || value?.panel === 'new' ? value.panel : 'shared';
    return { ...DEFAULT_PRESENTATION, reveal, panel, focus: value?.focus ?? false, clear: value?.clear ?? false, echo: value?.echo ?? true };
}

function toGroup(value: JsonTask['group']): JsonTaskDef['group'] {
    if (!value) return undefined;
    if (typeof value === 'string') return { kind: value, isDefault: false };
    return value.kind ? { kind: value.kind, isDefault: value.isDefault === true || typeof value.isDefault === 'string' } : undefined;
}

function toList<T>(value: T | T[] | undefined): T[] {
    if (value === undefined) return [];
    return Array.isArray(value) ? value : [value];
}

const PLATFORM_KEY = { macos: 'osx', linux: 'linux', windows: 'windows' } as const;

function merge(base: JsonTask, override: JsonTask | undefined): JsonTask {
    if (!override) return base;
    return { ...base, ...override, options: { ...base.options, ...override.options }, presentation: { ...base.presentation, ...override.presentation } };
}

function defaultLabel(task: JsonTask): string {
    if (task.type === 'npm' && task.script) return `npm: ${task.script}`;
    if (task.type === 'typescript') return `tsc: ${task.option === 'watch' ? 'watch' : 'build'} - ${task.tsconfig ?? 'tsconfig.json'}`;
    return [task.command, ...(task.args ?? []).map((a) => (typeof a === 'string' ? a : a.value))].filter(Boolean).join(' ') || (task.type ?? 'task');
}

function toDef(raw: JsonTask, top: JsonTask, platform: keyof typeof PLATFORM_KEY): JsonTaskDef {
    const withTop = merge({ options: top.options, presentation: top.presentation, problemMatcher: top.problemMatcher, type: top.type }, raw);
    const task = merge(withTop, raw[PLATFORM_KEY[platform]]);
    const named = task.problemMatcher !== undefined;
    const dependsOn = toList(task.dependsOn).flatMap((d) => (typeof d === 'string' ? [d] : d.label ? [d.label] : []));
    const definition = Object.fromEntries(Object.entries(raw).filter(([key]) => !NOT_DEFINITION.has(key)));
    return {
        label: task.label ?? task.taskName ?? defaultLabel(task),
        type: task.type ?? (task.command ? 'shell' : dependsOn.length ? 'compound' : 'shell'),
        command: task.command,
        args: (task.args ?? []).map((a) => (task.type === 'process' ? (typeof a === 'string' ? a : a.value) : quoteArg(a))),
        options: task.options ?? {},
        matchers: toList(task.problemMatcher),
        defaultMatchers: !named,
        isBackground: task.isBackground === true,
        presentation: toPresentation(task.presentation),
        group: toGroup(task.group),
        dependsOn,
        dependsOrder: task.dependsOrder === 'sequence' ? 'sequence' : 'parallel',
        detail: task.detail,
        hide: task.hide === true,
        definition: { ...definition, type: task.type },
    };
}

/** The tasks of a parsed `.vscode/tasks.json`, with top-level defaults and the current platform's overrides applied. */
export function parseTasksJson(parsed: unknown, platform: keyof typeof PLATFORM_KEY): JsonTaskDef[] {
    if (!parsed || typeof parsed !== 'object') return [];
    const top = parsed as JsonTask;
    return (Array.isArray(top.tasks) ? top.tasks : []).filter((t): t is JsonTask => !!t && typeof t === 'object').map((t) => toDef(t, top, platform));
}
