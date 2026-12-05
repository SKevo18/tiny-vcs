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
const [status, setStatus] = createSignal<ReadonlyMap<string, BreakpointStatus>>(new Map());
const [breakpointsActive, setBreakpointsActiveSignal] = createSignal(true);
const [exceptions, setExceptionsSignal] = createSignal<ExceptionState>({ filters: {}, enabled: {} });
export { breakpoints, breakpointsActive, exceptions, status as breakpointStatus };

/** Fires with the files whose breakpoints changed, so running sessions send them again. */
export const breakpointsChanged = new Emitter<string[]>();
/** Fires when exception filters change. */
export const exceptionsChanged = new Emitter<void>();

let storageKey: string | undefined;

export async function loadBreakpoints(root: string | undefined): Promise<void> {
    storageKey = root ? `debug.breakpoints:${root}` : undefined;
    const saved = storageKey ? await loadState<{ list: Breakpoint[]; active?: boolean }>(storageKey, { list: [] }) : { list: [] };
    setBreakpointsSignal(saved.list);
    setBreakpointsActiveSignal(saved.active ?? true);
    setExceptionsSignal(await loadState<ExceptionState>('debug.exceptions', { filters: {}, enabled: {} }));
}

function persist() {
    if (storageKey) saveState(storageKey, { list: breakpoints(), active: breakpointsActive() });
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

export function addBreakpoint(spec: Omit<Breakpoint, 'id' | 'enabled'> & { enabled?: boolean }): Breakpoint {
    const breakpoint: Breakpoint = { enabled: true, ...spec, id: newId() };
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
    removeBreakpoints(breakpoints());
}

export function setAllEnabled(enabled: boolean): void {
    changed(
        breakpoints().map((b) => ({ ...b, enabled })),
        breakpoints().map((b) => b.path),
    );
}

export function setBreakpointsActive(active: boolean): void {
    setBreakpointsActiveSignal(active);
    persist();
    breakpointsChanged.fire([...new Set(breakpoints().map((b) => b.path))]);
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

/** The codicon of a breakpoint glyph, and whether it draws hollow because no adapter verified it. */
export function breakpointIcon(breakpoint: Breakpoint, sessionActive: boolean): { icon: string; unverified: boolean } {
    const kind = breakpoint.logMessage ? 'debug-breakpoint-log' : breakpoint.condition || breakpoint.hitCondition ? 'debug-breakpoint-conditional' : 'debug-breakpoint';
    if (!breakpoint.enabled || !breakpointsActive()) return { icon: `${kind}-disabled`, unverified: false };
    const verified = !sessionActive || (status().get(breakpoint.id)?.verified ?? false);
    return verified ? { icon: kind, unverified: false } : { icon: `${kind}-unverified`, unverified: true };
}
