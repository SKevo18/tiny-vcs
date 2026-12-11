/**
 * Lines of a file, or characters when the columns are set. Lines and columns are 1-based, and the end column is
 * exclusive like Monaco's.
 */
export interface LineRange {
    startLine: number;
    endLine: number;
    /** Set for a range that starts or ends inside a line. */
    startColumn?: number;
    endColumn?: number;
}

export interface SelectionLike {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
}

/**
 * The range a selection names. An empty selection is its line, and a selection that ends at the start of a line
 * leaves that line out. A selection of whole lines has no columns. `lineEnd` gives the column after a line's last character.
 */
export function selectionRange(selection: SelectionLike, lineEnd: (line: number) => number): LineRange {
    const { startLineNumber: startLine, startColumn } = selection;
    let { endLineNumber: endLine, endColumn } = selection;
    if (startLine === endLine && startColumn === endColumn) return { startLine, endLine };
    if (endColumn === 1 && endLine > startLine) {
        endLine -= 1;
        endColumn = lineEnd(endLine);
    }
    if (startColumn === 1 && endColumn >= lineEnd(endLine)) return { startLine, endLine };
    return { startLine, endLine, startColumn, endColumn };
}

/** `src/a.ts:10`, `src/a.ts:10-12` for whole lines, or `src/a.ts:10:5-12:8` from one position to another. */
export function pathWithRange(path: string, range: LineRange): string {
    if (range.startColumn !== undefined && range.endColumn !== undefined) return `${path}:${range.startLine}:${range.startColumn}-${range.endLine}:${range.endColumn}`;
    return range.startLine === range.endLine ? `${path}:${range.startLine}` : `${path}:${range.startLine}-${range.endLine}`;
}
