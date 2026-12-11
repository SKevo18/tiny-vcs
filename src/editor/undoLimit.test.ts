import { describe, expect, test } from 'bun:test';
import { stepsToDrop } from './undoLimit';

const steps = (...types: number[]) => types.map((type) => ({ type }));

describe('stepsToDrop', () => {
    test('drops the oldest steps over the limit', () => {
        expect(stepsToDrop(steps(0, 0, 0, 0, 0), 3)).toBe(2);
        expect(stepsToDrop(steps(0, 0, 0), 3)).toBe(0);
    });

    test('keeps every step with a limit of 0', () => {
        expect(stepsToDrop(steps(0, 0, 0, 0), 0)).toBe(0);
    });

    test('stops at a step that spans several files', () => {
        expect(stepsToDrop(steps(0, 1, 0, 0, 0), 2)).toBe(1);
        expect(stepsToDrop(steps(1, 0, 0, 0), 1)).toBe(0);
    });
});
