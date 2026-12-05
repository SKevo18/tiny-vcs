import { diffArrays } from 'diff';
import type * as monaco from 'monaco-editor';

/** Lines of a text without the empty entry after a final line break, and whether that break exists. */
export interface TextLines {
    lines: string[];
    eol: boolean;
}

/**
 * One change between the original (index) text and the editor text. `oldStart` is the first
 * original line, or the line the insertion goes before. `newStart` is the first editor line, or
 * the line the deleted lines were above.
 */
export interface Hunk {
    oldStart: number;
    oldLines: string[];
    newStart: number;
    newLines: string[];
}

export type HunkKind = 'added' | 'deleted' | 'modified';

export function splitText(text: string): TextLines {
    const lines = text.split(/\r\n|\r|\n/);
    const eol = lines.length > 1 && lines.at(-1) === '';
    if (eol || text === '') lines.pop();
    return { lines, eol };
}

export function modelLines(model: monaco.editor.ITextModel): TextLines {
    const lines = model.getLinesContent();
    const eol = lines.length > 1 && lines.at(-1) === '';
    if (eol || (lines.length === 1 && lines[0] === '')) lines.pop();
    return { lines, eol };
}

export function hunkKind(hunk: Hunk): HunkKind {
    if (hunk.oldLines.length === 0) return 'added';
    if (hunk.newLines.length === 0) return 'deleted';
    return 'modified';
}

/** First and last editor line a hunk marks. Deletions mark the line above the removed lines. */
export function hunkLines(hunk: Hunk): [number, number] {
    if (hunk.newLines.length === 0) {
        const line = Math.max(hunk.newStart - 1, 1);
        return [line, line];
    }
    return [hunk.newStart, hunk.newStart + hunk.newLines.length - 1];
}

/**
 * Line diff of two texts. Returns undefined when the diff is too large to compute quickly. A
 * change of only the final line break shows as a change of the last line.
 */
export function computeHunks(original: TextLines, modified: TextLines): Hunk[] | undefined {
    const parts = diffArrays(original.lines, modified.lines, { timeout: 1500 });
    if (!parts) return undefined;
    const hunks: Hunk[] = [];
    let oldLine = 1;
    let newLine = 1;
    let current: Hunk | undefined;
    for (const part of parts) {
        if (!part.added && !part.removed) {
            if (current) hunks.push(current);
            current = undefined;
            oldLine += part.count;
            newLine += part.count;
            continue;
        }
        current ??= { oldStart: oldLine, oldLines: [], newStart: newLine, newLines: [] };
        if (part.added) {
            current.newLines.push(...part.value);
            newLine += part.count;
        } else {
            current.oldLines.push(...part.value);
            oldLine += part.count;
        }
    }
    if (current) hunks.push(current);
    const finalBreak = finalBreakHunk(original, modified, hunks.at(-1));
    if (finalBreak) hunks.push(finalBreak);
    return hunks;
}

/** Hunk for a changed final line break when no other hunk reaches the end of either text. */
function finalBreakHunk(original: TextLines, modified: TextLines, last: Hunk | undefined): Hunk | undefined {
    const oldCount = original.lines.length;
    const newCount = modified.lines.length;
    if (original.eol === modified.eol || oldCount === 0 || newCount === 0) return undefined;
    if (last && (last.oldStart + last.oldLines.length - 1 === oldCount || last.newStart + last.newLines.length - 1 === newCount)) return undefined;
    return { oldStart: oldCount, oldLines: [original.lines[oldCount - 1]], newStart: newCount, newLines: [modified.lines[newCount - 1]] };
}

export interface PatchSides {
    old: TextLines;
    new: TextLines;
    /** The file is not in the index yet. */
    newFile: boolean;
}

/**
 * Widens a hunk at the end of a side without a final line break, so the patch can carry the
 * "No newline at end of file" marker on a line it touches.
 */
function widenAtEnd(hunk: Hunk, sides: PatchSides): Hunk {
    const oldEnd = hunk.oldStart + hunk.oldLines.length - 1;
    const newEnd = hunk.newStart + hunk.newLines.length - 1;
    const touchesOldEnd = hunk.oldLines.length === 0 && oldEnd === sides.old.lines.length && !sides.old.eol;
    const touchesNewEnd = hunk.newLines.length === 0 && newEnd === sides.new.lines.length && !sides.new.eol;
    if ((!touchesOldEnd && !touchesNewEnd) || hunk.oldStart < 2 || hunk.newStart < 2) return hunk;
    const shared = sides.old.lines[hunk.oldStart - 2];
    return { oldStart: hunk.oldStart - 1, oldLines: [shared, ...hunk.oldLines], newStart: hunk.newStart - 1, newLines: [shared, ...hunk.newLines] };
}

function hunkBody(hunk: Hunk, sides: PatchSides): string[] {
    const out: string[] = [];
    const oldEnd = hunk.oldStart + hunk.oldLines.length - 1;
    const newEnd = hunk.newStart + hunk.newLines.length - 1;
    for (const line of hunk.oldLines) out.push(`-${line}`);
    if (hunk.oldLines.length > 0 && oldEnd === sides.old.lines.length && !sides.old.eol) out.push('\\ No newline at end of file');
    for (const line of hunk.newLines) out.push(`+${line}`);
    if (hunk.newLines.length > 0 && newEnd === sides.new.lines.length && !sides.new.eol) out.push('\\ No newline at end of file');
    return out;
}

/**
 * Unified diff with zero context lines that applies `hunks` (sorted, from one diff of the index
 * against the editor text) to the index. Use with `git apply --cached --unidiff-zero`.
 */
export function buildPatch(rel: string, hunks: Hunk[], sides: PatchSides): string {
    const out = [`diff --git a/${rel} b/${rel}`];
    if (sides.newFile) out.push('new file mode 100644', '--- /dev/null');
    else out.push(`--- a/${rel}`);
    out.push(`+++ b/${rel}`);
    let delta = 0;
    for (const raw of hunks) {
        const hunk = widenAtEnd(raw, sides);
        const oldCount = hunk.oldLines.length;
        const newCount = hunk.newLines.length;
        const oldStart = oldCount === 0 ? hunk.oldStart - 1 : hunk.oldStart;
        const newStart = (newCount === 0 ? hunk.oldStart - 1 : hunk.oldStart) + delta;
        out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...hunkBody(hunk, sides));
        delta += newCount - oldCount;
    }
    return `${out.join('\n')}\n`;
}
