import { describe, expect, test } from 'bun:test';
import { fuzzyMatch } from './fuzzy';

describe('fuzzyMatch', () => {
    test('returns undefined when characters are missing', () => {
        expect(fuzzyMatch('xyz', 'Toggle Sidebar')).toBeUndefined();
    });

    test('prefers word starts for acronyms', () => {
        const match = fuzzyMatch('tsb', 'Toggle Side Bar');
        expect(match?.positions).toEqual([0, 7, 12]);
    });

    test('ranks word-start matches above scattered ones', () => {
        const wordStart = fuzzyMatch('gc', 'Git: Commit');
        const scattered = fuzzyMatch('gc', 'Toggle Changes');
        expect(wordStart && scattered && wordStart.score > scattered.score).toBe(true);
    });

    test('ignores spaces in the pattern', () => {
        expect(fuzzyMatch('git com', 'Git: Commit')?.positions).toEqual([0, 1, 2, 5, 6, 7]);
    });
});
