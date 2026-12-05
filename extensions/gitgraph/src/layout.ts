export const LANE_COLORS = 8;

export interface GraphCommit {
    hash: string;
    parents: string[];
}

/** A line inside one row. The top half runs from the row's top edge to the node, the bottom half from the node to the row's bottom edge. */
export interface Edge {
    from: number;
    to: number;
    half: 'top' | 'bottom';
    color: number;
}

export interface GraphRow {
    lane: number;
    color: number;
    /** Lanes this row touches, the minimum width of its graph cell. */
    width: number;
    edges: Edge[];
}

interface Lane {
    hash: string;
    color: number;
    /** A lane kept free for a commit further down, drawn only once a row connects to it. */
    hidden?: boolean;
}

/**
 * Incremental lane layout of a commit list in topological order, newest first. Feed it pages of
 * commits with {@link GraphLayout.add} and it continues where the previous page stopped.
 */
export class GraphLayout {
    #lanes: (Lane | null)[] = [];
    #nextColor = 0;
    #widest = 0;

    /** With `firstLane` the leftmost lane stays free for that commit, so the current branch runs down lane 0. */
    constructor(firstLane?: string) {
        if (firstLane) this.#lanes.push({ hash: firstLane, color: this.#takeColor(), hidden: true });
    }

    add(commits: GraphCommit[]): GraphRow[] {
        return commits.map((commit) => this.#place(commit));
    }

    /** Widest row so far, in lanes. */
    get maxWidth(): number {
        return this.#widest;
    }

    #place(commit: GraphCommit): GraphRow {
        const before = this.#lanes.slice();
        const edges: Edge[] = [];
        let lane = before.findIndex((l) => l?.hash === commit.hash);
        const color = lane === -1 ? this.#takeColor() : (before[lane]?.color ?? 0);
        if (lane === -1) lane = this.#freeSlot();
        before.forEach((l, j) => {
            if (!l) return;
            if (l.hash === commit.hash) {
                if (!l.hidden) edges.push({ from: j, to: lane, half: 'top', color: l.color });
                this.#lanes[j] = null;
            } else if (!l.hidden) {
                edges.push({ from: j, to: j, half: 'top', color: l.color }, { from: j, to: j, half: 'bottom', color: l.color });
            }
        });
        this.#lanes[lane] = null;
        const [first, ...rest] = commit.parents;
        if (first !== undefined) {
            const reserved = this.#lanes.findIndex((l) => l?.hidden && l.hash === first);
            const waiting = this.#lanes[reserved];
            if (waiting) {
                waiting.hidden = false;
                edges.push({ from: lane, to: reserved, half: 'bottom', color: waiting.color });
            } else {
                this.#lanes[lane] = { hash: first, color };
                edges.push({ from: lane, to: lane, half: 'bottom', color });
            }
        }
        for (const parent of rest) edges.push(this.#connectParent(lane, parent));
        while (this.#lanes.length > 0 && this.#lanes.at(-1) === null) this.#lanes.pop();
        const width = Math.max(before.length, this.#lanes.length, lane + 1);
        this.#widest = Math.max(this.#widest, width);
        return { lane, color, width, edges };
    }

    /** Points an extra parent of a merge at the lane already waiting for it, or opens a new lane. */
    #connectParent(lane: number, parent: string): Edge {
        const existing = this.#lanes.findIndex((l) => l?.hash === parent);
        const waiting = this.#lanes[existing];
        if (waiting) {
            waiting.hidden = false;
            return { from: lane, to: existing, half: 'bottom', color: waiting.color };
        }
        const slot = this.#freeSlot(lane);
        const color = this.#takeColor();
        this.#lanes[slot] = { hash: parent, color };
        return { from: lane, to: slot, half: 'bottom', color };
    }

    /** First empty lane right of `after`, so a new merge lane does not cross the node it leaves. */
    #freeSlot(after = -1): number {
        for (let i = after + 1; i < this.#lanes.length; i += 1) {
            if (this.#lanes[i] === null) return i;
        }
        this.#lanes.push(null);
        return this.#lanes.length - 1;
    }

    #takeColor(): number {
        const color = this.#nextColor;
        this.#nextColor = (this.#nextColor + 1) % LANE_COLORS;
        return color;
    }
}

/** Lays out a complete commit list in one go. */
export function layoutGraph(commits: GraphCommit[]): GraphRow[] {
    return new GraphLayout().add(commits);
}
