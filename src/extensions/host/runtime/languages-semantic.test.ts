import { describe, expect, test } from 'bun:test';
import { SemanticTokensBuilder, SemanticTokensEdit, SemanticTokensLegend } from './language-types';
import { applySemanticTokensEdits, diffSemanticTokens, semanticTokensUpdate } from './languages-semantic';
import { Range } from './types';

const data = (...values: number[]) => Uint32Array.from(values);

describe('applySemanticTokensEdits', () => {
    test('applies edits given out of order against the previous data', () => {
        const previous = data(0, 0, 3, 1, 0, 1, 2, 4, 2, 0);
        const edits = [new SemanticTokensEdit(5, 5, data(2, 0, 1, 3, 0)), new SemanticTokensEdit(2, 1, data(9))];
        expect(Array.from(applySemanticTokensEdits(previous, edits) ?? [])).toEqual([0, 0, 9, 1, 0, 2, 0, 1, 3, 0]);
    });

    test('inserts and deletes whole tokens', () => {
        const previous = data(0, 0, 3, 1, 0);
        expect(Array.from(applySemanticTokensEdits(previous, [{ start: 5, deleteCount: 0, data: data(1, 0, 2, 0, 0) }]) ?? [])).toEqual([0, 0, 3, 1, 0, 1, 0, 2, 0, 0]);
        expect(Array.from(applySemanticTokensEdits(previous, [{ start: 0, deleteCount: 5 }]) ?? [])).toEqual([]);
    });

    test('rejects edits outside or overlapping the previous data', () => {
        expect(applySemanticTokensEdits(data(1, 2, 3), [{ start: 2, deleteCount: 5 }])).toBeUndefined();
        expect(applySemanticTokensEdits(data(1, 2, 3, 4), [{ start: 0, deleteCount: 2 }, { start: 1, deleteCount: 1 }])).toBeUndefined();
    });
});

describe('diffSemanticTokens', () => {
    test('finds one edit between the common prefix and suffix that rebuilds the new data', () => {
        const previous = data(0, 0, 3, 1, 0, 1, 2, 4, 2, 0, 1, 0, 5, 0, 0);
        const next = data(0, 0, 3, 1, 0, 1, 2, 6, 2, 0, 1, 0, 5, 0, 0);
        const edits = diffSemanticTokens(previous, next);
        expect(edits).toEqual([{ start: 7, deleteCount: 1, data: [6] }]);
        expect(Array.from(applySemanticTokensEdits(previous, edits) ?? [])).toEqual(Array.from(next));
    });

    test('handles growth, shrinking and equal data', () => {
        const previous = data(1, 1, 1, 1, 1);
        expect(diffSemanticTokens(previous, previous)).toEqual([]);
        const grown = data(1, 1, 1, 1, 1, 1, 1, 1, 1, 1);
        expect(Array.from(applySemanticTokensEdits(previous, diffSemanticTokens(previous, grown)) ?? [])).toEqual(Array.from(grown));
        expect(Array.from(applySemanticTokensEdits(grown, diffSemanticTokens(grown, previous)) ?? [])).toEqual(Array.from(previous));
    });
});

describe('semanticTokensUpdate', () => {
    test('sends full data without previous data and edits once the window holds some', () => {
        const first = semanticTokensUpdate(undefined, { data: data(0, 0, 3, 1, 0, 1, 0, 2, 0, 0) }, '1');
        expect(first?.dto).toEqual({ resultId: '1', data: [0, 0, 3, 1, 0, 1, 0, 2, 0, 0] });
        const second = semanticTokensUpdate(first?.data, { data: data(0, 0, 3, 1, 0, 1, 0, 4, 0, 0) }, '2');
        expect(second?.dto).toEqual({ resultId: '2', edits: [{ start: 7, deleteCount: 1, data: [4] }] });
    });

    test('applies provider edits to remember the full data, and drops edits without a base', () => {
        const update = semanticTokensUpdate(data(0, 0, 3, 1, 0), { edits: [new SemanticTokensEdit(2, 1, data(7))] }, '3');
        expect(Array.from(update?.data ?? [])).toEqual([0, 0, 7, 1, 0]);
        expect(update?.dto).toEqual({ resultId: '3', edits: [{ start: 2, deleteCount: 1, data: [7] }] });
        expect(semanticTokensUpdate(undefined, { edits: [new SemanticTokensEdit(0, 0)] }, '4')).toBeUndefined();
    });
});

describe('SemanticTokensBuilder', () => {
    test('sorts tokens and encodes them relative to the previous one', () => {
        const builder = new SemanticTokensBuilder();
        builder.push(2, 4, 3, 1, 0);
        builder.push(0, 5, 2, 0, 1);
        builder.push(2, 1, 1, 2, 0);
        expect(Array.from(builder.build().data)).toEqual([0, 5, 2, 0, 1, 2, 1, 1, 2, 0, 0, 3, 3, 1, 0]);
    });

    test('maps legend names to indexes and modifier bits', () => {
        const builder = new SemanticTokensBuilder(new SemanticTokensLegend(['class', 'function'], ['declaration', 'static']));
        builder.push(new Range(1, 2, 1, 6), 'function', ['static', 'declaration']);
        expect(Array.from(builder.build('r').data)).toEqual([1, 2, 4, 1, 3]);
        expect(() => builder.push(new Range(0, 0, 0, 1), 'macro')).toThrow();
    });
});
