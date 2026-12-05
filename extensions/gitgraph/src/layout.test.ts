import { describe, expect, test } from 'bun:test';
import { type Edge, GraphLayout, type GraphRow, layoutGraph } from './layout';

const c = (hash: string, ...parents: string[]) => ({ hash, parents });

const edges = (row: GraphRow, half: Edge['half']) =>
    row.edges
        .filter((e) => e.half === half)
        .map((e) => [e.from, e.to])
        .toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);

describe('layoutGraph', () => {
    test('linear history stays in one lane', () => {
        const rows = layoutGraph([c('c', 'b'), c('b', 'a'), c('a')]);
        expect(rows.map((r) => r.lane)).toEqual([0, 0, 0]);
        expect(new Set(rows.map((r) => r.color)).size).toBe(1);
        expect(edges(rows[0], 'top')).toEqual([]);
        expect(edges(rows[0], 'bottom')).toEqual([[0, 0]]);
        expect(edges(rows[1], 'top')).toEqual([[0, 0]]);
        expect(edges(rows[2], 'bottom')).toEqual([]);
        expect(rows.every((r) => r.width === 1)).toBe(true);
    });

    test('branch and merge use a second lane that rejoins at the fork point', () => {
        // m merges feature f into main. a is the fork point.
        const rows = layoutGraph([c('m', 'b', 'f'), c('f', 'a'), c('b', 'a'), c('a')]);
        const [m, f, b, a] = rows;
        expect(m.lane).toBe(0);
        expect(edges(m, 'bottom')).toEqual([
            [0, 0],
            [0, 1],
        ]);
        expect(f.lane).toBe(1);
        expect(f.color).not.toBe(m.color);
        expect(edges(f, 'top')).toEqual([
            [0, 0],
            [1, 1],
        ]);
        expect(b.lane).toBe(0);
        expect(b.color).toBe(m.color);
        expect(edges(b, 'bottom')).toEqual([
            [0, 0],
            [1, 1],
        ]);
        expect(a.lane).toBe(0);
        expect(edges(a, 'top')).toEqual([
            [0, 0],
            [1, 0],
        ]);
        expect(a.edges.find((e) => e.from === 1)?.color).toBe(f.color);
        expect(edges(a, 'bottom')).toEqual([]);
    });

    test('octopus merge opens one lane per extra parent', () => {
        const rows = layoutGraph([c('o', 'a', 'x', 'y'), c('y', 'r'), c('x', 'r'), c('a', 'r'), c('r')]);
        const [o, y, x, a, r] = rows;
        expect(edges(o, 'bottom')).toEqual([
            [0, 0],
            [0, 1],
            [0, 2],
        ]);
        expect(new Set([o.color, y.color, x.color]).size).toBe(3);
        expect([y.lane, x.lane, a.lane]).toEqual([2, 1, 0]);
        expect(r.lane).toBe(0);
        expect(edges(r, 'top')).toEqual([
            [0, 0],
            [1, 0],
            [2, 0],
        ]);
        expect(r.width).toBe(3);
    });

    test('multiple roots end their lanes and new tips reuse free lanes', () => {
        const rows = layoutGraph([c('b2', 'b1'), c('a2', 'a1'), c('b1'), c('a1'), c('z')]);
        const [b2, a2, b1, a1, z] = rows;
        expect([b2.lane, a2.lane, b1.lane, a1.lane]).toEqual([0, 1, 0, 1]);
        expect(edges(b1, 'bottom')).toEqual([[1, 1]]);
        expect(edges(a1, 'top')).toEqual([[1, 1]]);
        expect(edges(a1, 'bottom')).toEqual([]);
        expect(z.lane).toBe(0);
        expect(z.edges).toEqual([]);
        expect(z.width).toBe(1);
        expect(b2.color).not.toBe(a2.color);
    });

    test('merging into an existing lane points at that lane', () => {
        // m merges b, which is also the parent of c on a lane opened earlier.
        const rows = layoutGraph([c('c', 'b'), c('m', 'a', 'b'), c('b', 'a'), c('a')]);
        const [cRow, m, b] = rows;
        expect(m.lane).toBe(1);
        expect(m.edges.find((e) => e.half === 'bottom' && e.to === 0)?.color).toBe(cRow.color);
        expect(b.lane).toBe(0);
        expect(edges(b, 'top')).toEqual([
            [0, 0],
            [1, 1],
        ]);
    });

    test('pages continue the lane state of earlier pages', () => {
        const commits = [c('m', 'b', 'f'), c('f', 'a'), c('b', 'a'), c('a')];
        const whole = layoutGraph(commits);
        const paged = new GraphLayout();
        const rows = [...paged.add(commits.slice(0, 2)), ...paged.add(commits.slice(2))];
        expect(rows).toEqual(whole);
        expect(paged.maxWidth).toBe(2);
    });
});

describe('GraphLayout first lane', () => {
    test('keeps lane 0 free for the current branch tip without drawing it early', () => {
        // x is a newer commit on another branch, h is HEAD and both fork from a.
        const rows = new GraphLayout('h').add([c('x', 'a'), c('h', 'a'), c('a')]);
        const [x, h, a] = rows;
        expect(x.lane).toBe(1);
        expect(edges(x, 'top')).toEqual([]);
        expect(edges(x, 'bottom')).toEqual([[1, 1]]);
        expect(h.lane).toBe(0);
        expect(edges(h, 'top')).toEqual([[1, 1]]);
        expect(a.lane).toBe(0);
    });

    test('a row whose parent is the reserved tip connects to lane 0', () => {
        const rows = new GraphLayout('h').add([c('y', 'h'), c('h', 'a'), c('a')]);
        expect(rows[0].lane).toBe(1);
        expect(edges(rows[0], 'bottom')).toEqual([[1, 0]]);
        expect(rows[1].lane).toBe(0);
        expect(edges(rows[1], 'top')).toEqual([[0, 0]]);
    });
});
