import type { IBufferCell, IBufferCellPosition, IBufferLine, ILink, ILinkProvider, Terminal } from '@xterm/xterm';
import { openFile } from '../../editor/editors';
import { appInfo } from '../../lib/platform';
import { call } from '../../lib/rpc';
import { linkLocations, type PathCandidate, pathCandidates } from './linkpaths';

const CACHE_MS = 10_000;
const statCache = new Map<string, { at: number; isFile: Promise<boolean> }>();

function isFile(path: string): Promise<boolean> {
    const cached = statCache.get(path);
    if (cached && performance.now() - cached.at < CACHE_MS) return cached.isFile;
    if (statCache.size > 500) statCache.clear();
    const result = call<{ kind: string } | null>('fs.stat', { path }).then(
        (stat) => stat?.kind === 'file',
        () => false,
    );
    statCache.set(path, { at: performance.now(), isFile: result });
    return result;
}

async function resolve(candidate: PathCandidate, roots: string[]): Promise<string | undefined> {
    for (const location of linkLocations(candidate.path, roots, appInfo().home)) {
        if (await isFile(location)) return location;
    }
    return undefined;
}

/** Text of a logical line, which spans every wrapped row, with the 1-based buffer cell of each UTF-16 unit. */
interface LogicalLine {
    text: string;
    cells: IBufferCellPosition[];
}

function appendRow(out: LogicalLine, line: IBufferLine, y: number, reuse: IBufferCell) {
    for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x, reuse);
        if (!cell || cell.getWidth() === 0) continue;
        const chars = cell.getChars() || ' ';
        out.text += chars;
        for (let i = 0; i < chars.length; i++) out.cells.push({ x: x + 1, y });
    }
}

function logicalLine(term: Terminal, y: number): LogicalLine {
    const buffer = term.buffer.active;
    let first = y - 1;
    while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
    let last = y - 1;
    while (buffer.getLine(last + 1)?.isWrapped) last++;
    const out: LogicalLine = { text: '', cells: [] };
    const reuse = buffer.getNullCell();
    for (let row = first; row <= last; row++) {
        const line = buffer.getLine(row);
        if (line) appendRow(out, line, row + 1, reuse);
    }
    const trimmed = out.text.trimEnd().length;
    return { text: out.text.slice(0, trimmed), cells: out.cells.slice(0, trimmed) };
}

/** Makes file paths printed in the terminal clickable. Relative paths resolve against the terminal folder. */
export class FileLinkProvider implements ILinkProvider {
    readonly #term: Terminal;
    readonly #roots: () => string[];

    constructor(term: Terminal, roots: () => string[]) {
        this.#term = term;
        this.#roots = roots;
    }

    provideLinks(y: number, callback: (links: ILink[] | undefined) => void): void {
        const line = logicalLine(this.#term, y);
        const candidates = pathCandidates(line.text).filter((c) => line.cells[c.start].y <= y && line.cells[c.start + c.text.length - 1].y >= y);
        if (candidates.length === 0) {
            callback(undefined);
            return;
        }
        const roots = this.#roots();
        void Promise.all(candidates.map((c) => resolve(c, roots))).then((paths) => {
            const links = candidates.flatMap((candidate, i): ILink[] => {
                const path = paths[i];
                if (!path) return [];
                return [
                    {
                        text: candidate.text,
                        range: { start: line.cells[candidate.start], end: line.cells[candidate.start + candidate.text.length - 1] },
                        decorations: { pointerCursor: true, underline: true },
                        activate: () => {
                            const selection = candidate.line ? { line: candidate.line, column: candidate.column } : undefined;
                            void openFile(path, { selection });
                        },
                    },
                ];
            });
            callback(links.length > 0 ? links : undefined);
        });
    }
}
