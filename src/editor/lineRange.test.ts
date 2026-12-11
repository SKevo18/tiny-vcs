import { describe, expect, test } from 'bun:test';
import { pathWithRange, selectionRange } from './lineRange';

const lineEnd = () => 21;

describe('selectionRange', () => {
    test('an empty selection is its line', () => {
        expect(selectionRange({ startLineNumber: 4, startColumn: 7, endLineNumber: 4, endColumn: 7 }, lineEnd)).toEqual({ startLine: 4, endLine: 4 });
    });

    test('whole lines have no columns, and a selection ending at the start of a line leaves it out', () => {
        expect(selectionRange({ startLineNumber: 4, startColumn: 1, endLineNumber: 7, endColumn: 1 }, lineEnd)).toEqual({ startLine: 4, endLine: 6 });
        expect(selectionRange({ startLineNumber: 4, startColumn: 1, endLineNumber: 4, endColumn: 21 }, lineEnd)).toEqual({ startLine: 4, endLine: 4 });
    });

    test('a selection inside lines keeps its columns', () => {
        expect(selectionRange({ startLineNumber: 4, startColumn: 3, endLineNumber: 5, endColumn: 9 }, lineEnd)).toEqual({ startLine: 4, endLine: 5, startColumn: 3, endColumn: 9 });
        expect(selectionRange({ startLineNumber: 4, startColumn: 3, endLineNumber: 6, endColumn: 1 }, lineEnd)).toEqual({ startLine: 4, endLine: 5, startColumn: 3, endColumn: 21 });
    });
});

describe('pathWithRange', () => {
    test('writes a line, lines or a position range', () => {
        expect(pathWithRange('src/a.ts', { startLine: 10, endLine: 10 })).toBe('src/a.ts:10');
        expect(pathWithRange('src/a.ts', { startLine: 10, endLine: 12 })).toBe('src/a.ts:10-12');
        expect(pathWithRange('src/a.ts', { startLine: 10, endLine: 12, startColumn: 5, endColumn: 8 })).toBe('src/a.ts:10:5-12:8');
    });
});
