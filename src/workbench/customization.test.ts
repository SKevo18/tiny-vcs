import { describe, expect, test } from 'bun:test';
import { type Arrangeable, type Arrangement, arrangeItems, EMPTY_ARRANGEMENT, placeItem, releaseGroup, resetGroup, setItemHidden } from './customization';

const items: Arrangeable[] = [
    { id: 'explorer', order: 0, group: 'sidebar' },
    { id: 'search', order: 1, group: 'sidebar' },
    { id: 'scm', order: 2, group: 'sidebar' },
    { id: 'terminal', order: 0, group: 'panel' },
    { id: 'outline', order: 10, group: 'explorer' },
];

const ids = (list: Arrangeable[]) => list.map((i) => i.id);

describe('arrangement', () => {
    test('items added after the user reordered a group go to its end', () => {
        const state = placeItem(EMPTY_ARRANGEMENT, items, 'scm', 'sidebar', 'explorer');
        const later = [...items, { id: 'debug', order: -1, group: 'sidebar' }];
        expect(ids(arrangeItems(state, later, 'sidebar'))).toEqual(['scm', 'explorer', 'search', 'debug']);
    });

    test('moving into another group keeps the drop position and leaves the old group', () => {
        const state = placeItem(EMPTY_ARRANGEMENT, items, 'search', 'panel', 'terminal');
        expect(ids(arrangeItems(state, items, 'panel'))).toEqual(['search', 'terminal']);
        expect(ids(arrangeItems(state, items, 'sidebar'))).toEqual(['explorer', 'scm']);
    });

    test('moving a contained view back home forgets its location', () => {
        const out = placeItem(EMPTY_ARRANGEMENT, items, 'outline', 'auxiliarybar');
        expect(out.location).toEqual({ outline: 'auxiliarybar' });
        expect(placeItem(out, items, 'outline', 'explorer').location).toEqual({});
    });

    test('resetting a group restores order and visibility but keeps moved items where they are', () => {
        let state = placeItem(EMPTY_ARRANGEMENT, items, 'scm', 'sidebar', 'explorer');
        state = placeItem(state, items, 'terminal', 'sidebar');
        state = setItemHidden(state, 'search', true);
        state = resetGroup(state, items, 'sidebar');
        expect(state.hidden).toEqual([]);
        expect(ids(arrangeItems(state, items, 'sidebar'))).toEqual(['explorer', 'terminal', 'search', 'scm']);
    });

    test('releasing a removed container sends its items home and forgets the container', () => {
        const withCustom = [...items, { id: 'history', order: 1000, group: 'sidebar' }];
        let state = placeItem(EMPTY_ARRANGEMENT, withCustom, 'outline', 'history');
        state = placeItem(state, withCustom, 'history', 'panel', 'terminal');
        state = setItemHidden(state, 'history', true);
        state = releaseGroup(state, withCustom, 'history');
        expect(state.location).toEqual({});
        expect(state.hidden).toEqual([]);
        expect(ids(arrangeItems(state, items, 'explorer'))).toEqual(['outline']);
        expect(state.order.panel).toEqual(['terminal']);
    });
});

describe('returning home', () => {
    const git: Arrangeable[] = ['branches', 'graph', 'tags', 'stashes'].map((id, order) => ({ id, order, group: 'git' }));
    const all: Arrangeable[] = [...git, { id: 'outline', order: 10, group: 'explorer' }, { id: 'history', order: 1000, group: 'sidebar' }];
    const gitOrder = (state: Arrangement) => ids(arrangeItems(state, all, 'git'));

    test('a view moved back lands at its default place among the views the user reordered', () => {
        let state = placeItem(EMPTY_ARRANGEMENT, all, 'stashes', 'git', 'branches');
        state = placeItem(state, all, 'tags', 'history');
        state = placeItem(state, all, 'outline', 'git');
        expect(gitOrder(state)).toEqual(['stashes', 'branches', 'graph', 'outline']);
        expect(gitOrder(placeItem(state, all, 'tags', 'git'))).toEqual(['stashes', 'branches', 'graph', 'tags', 'outline']);
        expect(gitOrder(releaseGroup(state, all, 'history'))).toEqual(['stashes', 'branches', 'graph', 'tags', 'outline']);
    });

    test('a view dropped at an explicit spot at home stays there', () => {
        let state = placeItem(EMPTY_ARRANGEMENT, all, 'branches', 'history');
        state = placeItem(state, all, 'graph', 'git', 'stashes');
        expect(gitOrder(placeItem(state, all, 'branches', 'git', null))).toEqual(['tags', 'graph', 'stashes', 'branches']);
        expect(gitOrder(placeItem(state, all, 'branches', 'git', 'stashes'))).toEqual(['tags', 'graph', 'branches', 'stashes']);
        expect(gitOrder(placeItem(state, all, 'branches', 'git'))).toEqual(['tags', 'branches', 'graph', 'stashes']);
    });
});
