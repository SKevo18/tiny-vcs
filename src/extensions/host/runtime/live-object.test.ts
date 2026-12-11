import { describe, expect, test } from 'bun:test';
import { mergeLive } from './live-object';

describe('mergeLive', () => {
    test('keeps getters live after merging', () => {
        let active = 'first';
        const merged = mergeLive(
            {
                get active() {
                    return active;
                },
            },
            { other: 1 },
        );
        active = 'second';
        expect(merged.active).toBe('second');
        expect(merged.other).toBe(1);
    });

    test('lets later parts override earlier members', () => {
        expect(mergeLive({ value: 1 }, { value: 2 }).value).toBe(2);
    });
});
