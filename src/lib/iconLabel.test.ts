import { describe, expect, test } from 'bun:test';
import { labelRuns, matchesFuzzyIconAware, stripIcons } from './iconLabel';

describe('matchesFuzzyIconAware', () => {
    test('maps positions past a leading icon back into the label', () => {
        expect(matchesFuzzyIconAware('main', '$(git-branch) main')?.positions).toEqual([14, 15, 16, 17]);
    });

    test('never matches characters of the icon name', () => {
        expect(matchesFuzzyIconAware('branch', '$(git-branch) main')).toBeUndefined();
    });

    test('maps positions across icons in the middle of the label', () => {
        const label = 'sync $(sync~spin) done $(check) ok';
        const match = matchesFuzzyIconAware('dk', label);
        expect(match?.positions.map((p) => label[p]).join('')).toBe('dk');
        expect(match?.positions).toEqual([18, 33]);
    });

    test('treats an escaped icon as text', () => {
        expect(stripIcons('\\$(x) y').text).toBe('$(x) y');
        expect(matchesFuzzyIconAware('x', '\\$(x) y')?.positions).toEqual([3]);
    });
});

describe('labelRuns', () => {
    test('splits icons from text and marks the matched label offsets', () => {
        expect(labelRuns('$(git-branch) main', [14, 15, 16, 17])).toEqual([{ icon: 'git-branch', spin: false }, { text: ' ', match: false }, { text: 'main', match: true }]);
    });

    test('keeps the spin modifier', () => {
        expect(labelRuns('$(sync~spin) Syncing', [13])).toEqual([{ icon: 'sync', spin: true }, { text: ' ', match: false }, { text: 'S', match: true }, { text: 'yncing', match: false }]);
    });
});
