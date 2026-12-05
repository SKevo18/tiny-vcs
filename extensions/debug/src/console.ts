import { createSignal } from 'solid-js';

export interface Segment {
    text: string;
    /** CSS color from an ANSI SGR code. */
    color?: string;
    bold?: boolean;
}

export type ConsoleEntry =
    | { kind: 'output'; id: number; category: string; segments: Segment[]; text: string; count: number; open: boolean; source?: string }
    | { kind: 'input'; id: number; text: string }
    | { kind: 'result'; id: number; text: string; type?: string; error?: boolean; variablesReference: number; sessionId: number };

const MAX_ENTRIES = 5000;
const [entries, setEntries] = createSignal<ConsoleEntry[]>([]);
export { entries as consoleEntries };

let nextId = 1;

const ANSI_COLORS = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'];

function sgrColor(code: number): string | undefined {
    if (code >= 30 && code <= 37) return `var(--vscode-terminal-ansi${ANSI_COLORS[code - 30]})`;
    if (code >= 90 && code <= 97) return `var(--vscode-terminal-ansiBright${ANSI_COLORS[code - 90]})`;
    return undefined;
}

/** Splits text into colored runs from ANSI SGR escapes and drops every other escape sequence. */
export function parseAnsi(text: string): Segment[] {
    const segments: Segment[] = [];
    let color: string | undefined;
    let bold = false;
    let last = 0;
    const pattern = /\x1b\[([0-9;]*)([A-Za-z])|\x1b\][^\x07]*\x07/g;
    for (const match of text.matchAll(pattern)) {
        if (match.index > last) segments.push({ text: text.slice(last, match.index), color, bold });
        last = match.index + match[0].length;
        if (match[2] !== 'm') continue;
        for (const code of (match[1] || '0').split(';').map(Number)) {
            if (code === 0) [color, bold] = [undefined, false];
            else if (code === 1) bold = true;
            else if (code === 22) bold = false;
            else if (code === 39) color = undefined;
            else color = sgrColor(code) ?? color;
        }
    }
    if (last < text.length) segments.push({ text: text.slice(last), color, bold });
    return segments;
}

function push(list: ConsoleEntry[], entry: ConsoleEntry): ConsoleEntry[] {
    const next = [...list, entry];
    return next.length > MAX_ENTRIES ? next.slice(next.length - MAX_ENTRIES) : next;
}

/** Adds one completed or partial line, merging it into an open line or counting a repeat of the last line. */
function addLine(list: ConsoleEntry[], category: string, text: string, complete: boolean, source?: string): ConsoleEntry[] {
    const last = list.at(-1);
    if (last?.kind === 'output' && last.open && last.category === category) {
        const merged = last.text + text;
        return list.with(-1, { ...last, text: merged, segments: parseAnsi(merged), open: !complete });
    }
    if (complete && last?.kind === 'output' && !last.open && last.category === category && last.text === text) {
        return list.with(-1, { ...last, count: last.count + 1 });
    }
    return push(list, { kind: 'output', id: nextId++, category, text, segments: parseAnsi(text), count: 1, open: !complete, source });
}

/** Appends adapter output. Text without a trailing newline stays open for the next chunk, like VS Code. */
export function appendConsoleOutput(category: string, output: string, source?: string): void {
    const lines = output.replaceAll('\r\n', '\n').split('\n');
    setEntries((current) => {
        let list = current;
        for (const [index, line] of lines.entries()) {
            const complete = index < lines.length - 1;
            if (!complete && line === '') break;
            list = addLine(list, category, line, complete, source);
        }
        return list;
    });
}

export function appendConsoleInput(text: string): void {
    setEntries((list) => push(list, { kind: 'input', id: nextId++, text }));
}

export function appendConsoleResult(result: Omit<Extract<ConsoleEntry, { kind: 'result' }>, 'kind' | 'id'>): void {
    setEntries((list) => push(list, { kind: 'result', id: nextId++, ...result }));
}

export function clearConsole(): void {
    setEntries([]);
}
