import { createSignal } from 'solid-js';
import { Emitter } from '@/lib/emitter';
import { loadState, saveState } from '@/lib/storage';
import type { ExceptionBreakpointsFilter } from './protocol';

export interface Breakpoint {
    id: string;
    path: string;
    line: number;
    enabled: boolean;
    condition?: string;
    hitCondition?: string;
    logMessage?: string;
}

/** Breaks when a function with this name is entered, for adapters with `supportsFunctionBreakpoints`. */
export interface FunctionBreakpoint {
    id: string;
    name: string;
    enabled: boolean;
    condition?: string;
    hitCondition?: string;
}

/** Breaks when a value changes, for adapters with `supportsDataBreakpoints`. Its data id only means something to the session that made it. */
export interface DataBreakpoint {
    id: string;
    dataId: string;
    label: string;
    accessType: 'read' | 'write' | 'readWrite';
    enabled: boolean;
    sessionId: number;
}

export interface BreakpointStatus {
    verified: boolean;
    message?: string;
    /** Line the adapter moved the breakpoint to. */
    line?: number;
}

interface ExceptionState {
    /** Filters the last session of each adapter type offered. */
    filters: Record<string, ExceptionBreakpointsFilter[]>;
    /** Enabled filter ids per adapter type. */
    enabled: Record<string, string[]>;
}

const [breakpoints, setBreakpointsSignal] = createSignal<Breakpoint[]>([]);
const [functionBreakpoints, setFunctionBreakpointsSignal] = createSignal<FunctionBreakpoint[]>([]);
const [dataBreakpoints, setDataBreakpointsSignal] = createSignal<DataBreakpoint[]>([]);
const [status, setStatus] = createSignal<ReadonlyMap<string, BreakpointStatus>>(new Map());
const [breakpointsActive, setBreakpointsActiveSignal] = createSignal(true);
const [exceptions, setExceptionsSignal] = createSignal<ExceptionState>({ filters: {}, enabled: {} });
export { breakpoints, breakpointsActive, dataBreakpoints, exceptions, functionBreakpoints, status as breakpointStatus };

/** Fires with the files whose breakpoints changed, so running sessions send them again. */
export const breakpointsChanged = new Emitter<string[]>();
/** Fires when exception filters change. */
export const exceptionsChanged = new Emitter<void>();
/** Fires when function or data breakpoints change, so running sessions send them again. */
export const otherBreakpointsChanged = new Emitter<void>();

let storageKey: string | undefined;

export async function loadBreakpoints(root: string | undefined): Promise<void> {
    storageKey = root ? `debug.breakpoints:${root}` : undefined;
    const saved = storageKey ? await loadState<{ list: Breakpoint[]; functions?: FunctionBreakpoint[]; active?: boolean }>(storageKey, { list: [] }) : { list: [] };
    setBreakpointsSignal(saved.list);
    setFunctionBreakpointsSignal(saved.functions ?? []);
    setDataBreakpointsSignal([]);
    setBreakpointsActiveSignal(saved.active ?? true);
    setExceptionsSignal(await loadState<ExceptionState>('debug.exceptions', { filters: {}, enabled: {} }));
}

function persist() {
    if (storageKey) saveState(storageKey, { list: breakpoints(), functions: functionBreakpoints(), active: breakpointsActive() });
}

function changed(next: Breakpoint[], paths: Iterable<string>) {
    setBreakpointsSignal(next);
    persist();
    breakpointsChanged.fire([...new Set(paths)]);
}

let counter = 0;
function newId(): string {
    counter += 1;
    return `${Date.now().toString(36)}-${counter}`;
}

export function breakpointsFor(path: string): Breakpoint[] {
    return breakpoints().filter((b) => b.path === path);
}

export function breakpointAt(path: string, line: number): Breakpoint | undefined {
    return breakpoints().find((b) => b.path === path && b.line === line);
}

export function toggleBreakpoint(path: string, line: number): void {
    const existing = breakpointAt(path, line);
    if (existing) removeBreakpoints([existing]);
    else addBreakpoint({ path, line });
}

/** Adds a breakpoint. Extensions pass the id their `vscode.Breakpoint` already has. */
export function addBreakpoint(spec: Omit<Breakpoint, 'id' | 'enabled'> & { enabled?: boolean; id?: string }): Breakpoint {
    const breakpoint: Breakpoint = { enabled: true, ...spec, id: spec.id ?? newId() };
    changed([...breakpoints().filter((b) => !(b.path === spec.path && b.line === spec.line)), breakpoint], [spec.path]);
    return breakpoint;
}

export function updateBreakpoint(id: string, patch: Partial<Omit<Breakpoint, 'id' | 'path'>>): void {
    const target = breakpoints().find((b) => b.id === id);
    if (!target) return;
    changed(
        breakpoints().map((b) => (b.id === id ? { ...b, ...patch } : b)),
        [target.path],
    );
}

export function removeBreakpoints(list: Breakpoint[]): void {
    const ids = new Set(list.map((b) => b.id));
    changed(
        breakpoints().filter((b) => !ids.has(b.id)),
        list.map((b) => b.path),
    );
}

export function removeAllBreakpoints(): void {
    setFunctionBreakpoints([]);
    setDataBreakpoints([]);
    removeBreakpoints(breakpoints());
}

export function setAllEnabled(enabled: boolean): void {
    setFunctionBreakpoints(functionBreakpoints().map((b) => ({ ...b, enabled })));
    setDataBreakpoints(dataBreakpoints().map((b) => ({ ...b, enabled })));
    changed(
        breakpoints().map((b) => ({ ...b, enabled })),
        breakpoints().map((b) => b.path),
    );
}

function setFunctionBreakpoints(next: FunctionBreakpoint[]) {
    setFunctionBreakpointsSignal(next);
    persist();
    otherBreakpointsChanged.fire();
}

function setDataBreakpoints(next: DataBreakpoint[]) {
    setDataBreakpointsSignal(next);
    otherBreakpointsChanged.fire();
}

/** Adds a function breakpoint. Extensions pass the id their `vscode.FunctionBreakpoint` already has. */
export function addFunctionBreakpoint(spec: Omit<FunctionBreakpoint, 'id' | 'enabled'> & { enabled?: boolean; id?: string }): FunctionBreakpoint {
    const breakpoint: FunctionBreakpoint = { enabled: true, ...spec, id: spec.id ?? newId() };
    setFunctionBreakpoints([...functionBreakpoints().filter((b) => b.id !== breakpoint.id), breakpoint]);
    return breakpoint;
}

export function updateFunctionBreakpoint(id: string, patch: Partial<Omit<FunctionBreakpoint, 'id'>>): void {
    setFunctionBreakpoints(functionBreakpoints().map((b) => (b.id === id ? { ...b, ...patch } : b)));
}

export function addDataBreakpoint(spec: Omit<DataBreakpoint, 'id' | 'enabled'>): void {
    if (dataBreakpoints().some((b) => b.dataId === spec.dataId && b.sessionId === spec.sessionId && b.accessType === spec.accessType)) return;
    setDataBreakpoints([...dataBreakpoints(), { ...spec, id: newId(), enabled: true }]);
}

export function updateDataBreakpoint(id: string, patch: Partial<Pick<DataBreakpoint, 'enabled'>>): void {
    setDataBreakpoints(dataBreakpoints().map((b) => (b.id === id ? { ...b, ...patch } : b)));
}

/** Removes breakpoints of any kind by id. */
export function removeBreakpointsById(ids: ReadonlySet<string>): void {
    if (functionBreakpoints().some((b) => ids.has(b.id))) setFunctionBreakpoints(functionBreakpoints().filter((b) => !ids.has(b.id)));
    if (dataBreakpoints().some((b) => ids.has(b.id))) setDataBreakpoints(dataBreakpoints().filter((b) => !ids.has(b.id)));
    const sources = breakpoints().filter((b) => ids.has(b.id));
    if (sources.length) removeBreakpoints(sources);
}

/** Drops the data breakpoints of a session that ended, because their data ids mean nothing to the next one. */
export function forgetSessionDataBreakpoints(sessionId: number): void {
    if (dataBreakpoints().some((b) => b.sessionId === sessionId)) setDataBreakpoints(dataBreakpoints().filter((b) => b.sessionId !== sessionId));
}

export function setBreakpointsActive(active: boolean): void {
    setBreakpointsActiveSignal(active);
    persist();
    breakpointsChanged.fire([...new Set(breakpoints().map((b) => b.path))]);
    otherBreakpointsChanged.fire();
}

/** Moves breakpoints after edits shifted their lines. Does not resend them, VS Code waits for a save too. */
export function moveBreakpoints(moves: ReadonlyMap<string, number>): void {
    if (moves.size === 0) return;
    const seen = new Set<string>();
    const next = breakpoints().flatMap((b) => {
        const line = moves.get(b.id) ?? b.line;
        const key = `${b.path}:${line}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ ...b, line }];
    });
    setBreakpointsSignal(next);
    persist();
}

export function setBreakpointStatus(updates: Iterable<[string, BreakpointStatus]>): void {
    const next = new Map(status());
    for (const [id, value] of updates) next.set(id, value);
    setStatus(next);
}

export function clearBreakpointStatus(): void {
    setStatus(new Map());
}

export function setExceptionFilters(type: string, filters: ExceptionBreakpointsFilter[]): void {
    const current = exceptions();
    const enabled = current.enabled[type] ?? filters.filter((f) => f.default).map((f) => f.filter);
    setExceptionsSignal({ filters: { ...current.filters, [type]: filters }, enabled: { ...current.enabled, [type]: enabled } });
    saveState('debug.exceptions', exceptions());
}

export function toggleExceptionFilter(type: string, filter: string, on: boolean): void {
    const current = exceptions();
    const list = new Set(current.enabled[type] ?? []);
    if (on) list.add(filter);
    else list.delete(filter);
    setExceptionsSignal({ ...current, enabled: { ...current.enabled, [type]: [...list] } });
    saveState('debug.exceptions', exceptions());
    exceptionsChanged.fire();
}

export function enabledExceptionFilters(type: string): string[] {
    return exceptions().enabled[type] ?? [];
}

function iconKind(breakpoint: Breakpoint | FunctionBreakpoint | DataBreakpoint): string {
    if ('dataId' in breakpoint) return 'debug-breakpoint-data';
    if ('name' in breakpoint) return 'debug-breakpoint-function';
    if (breakpoint.logMessage) return 'debug-breakpoint-log';
    return breakpoint.condition || breakpoint.hitCondition ? 'debug-breakpoint-conditional' : 'debug-breakpoint';
}

/** The codicon of a breakpoint glyph, and whether it draws hollow because no adapter verified it. */
export function breakpointIcon(breakpoint: Breakpoint | FunctionBreakpoint | DataBreakpoint, sessionActive: boolean): { icon: string; unverified: boolean } {
    const kind = iconKind(breakpoint);
    if (!breakpoint.enabled || !breakpointsActive()) return { icon: `${kind}-disabled`, unverified: false };
    const verified = !sessionActive || (status().get(breakpoint.id)?.verified ?? false);
    return verified ? { icon: kind, unverified: false } : { icon: `${kind}-unverified`, unverified: true };
}
