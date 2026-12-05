export interface PerfMark {
    name: string;
    /** Milliseconds since the window started loading. */
    at: number;
}

interface CoreCall {
    method: string;
    at: number;
    ms: number;
}

export interface StartupSnapshot {
    marks: PerfMark[];
    activations: Record<string, number>;
    calls: { count: number; slowest: CoreCall[] };
    at: string;
}

const marks: PerfMark[] = [];
const activations = new Map<string, number>();
const calls: CoreCall[] = [];
let finished = false;

/** Records that a startup phase finished. */
export function mark(name: string): void {
    marks.push({ name, at: Math.round(performance.now()) });
}

/** Records how long an extension's `activate` took. */
export function recordActivation(id: string, ms: number): void {
    activations.set(id, Math.round(ms * 10) / 10);
}

/** Records a core call made before startup finished. `started` comes from `performance.now()`. */
export function recordCall(method: string, started: number): void {
    if (!finished) calls.push({ method, at: Math.round(started), ms: Math.round(performance.now() - started) });
}

function slowestCalls(): CoreCall[] {
    return calls.toSorted((a, b) => b.ms - a.ms).slice(0, 15);
}

/** Ends startup recording. The result is kept so timings can be compared across launches. */
export function finishStartup(): StartupSnapshot {
    mark('ready');
    finished = true;
    return { marks, activations: Object.fromEntries(activations), calls: { count: calls.length, slowest: slowestCalls() }, at: new Date().toISOString() };
}

function navigationRows(): string[] {
    const [navigation] = performance.getEntriesByType('navigation');
    if (!(navigation instanceof PerformanceNavigationTiming)) return [];
    return [`| HTML loaded | ${Math.round(navigation.responseEnd)} |  |`, `| DOM interactive | ${Math.round(navigation.domInteractive)} |  |`];
}

/** A Markdown report of this window's startup, like VS Code's Developer: Startup Performance. */
export function startupReport(): string {
    const phases = marks.map((m, i) => `| ${m.name} | ${m.at} | ${m.at - (marks[i - 1]?.at ?? 0)} |`);
    const slowest = [...activations].toSorted((a, b) => b[1] - a[1]).map(([id, ms]) => `| ${id} | ${ms} |`);
    return [
        '# Startup Performance',
        '',
        '| Phase | At (ms) | Took (ms) |',
        '| --- | --- | --- |',
        ...navigationRows(),
        ...phases,
        '',
        '## Extension activation',
        '',
        '| Extension | Took (ms) |',
        '| --- | --- |',
        ...slowest,
        '',
        `## Slowest core calls during startup (${calls.length} calls)`,
        '',
        '| Method | Started (ms) | Took (ms) |',
        '| --- | --- | --- |',
        ...slowestCalls().map((c) => `| ${c.method} | ${c.at} | ${c.ms} |`),
        '',
    ].join('\n');
}
