import { batch, createSignal } from 'solid-js';
import { type Commit, gitRaw, type LogOptions, log, stashes } from '@ext/git/src/api';
import { errorMessage } from '@/lib/format';
import { GraphLayout, type GraphRow } from './layout';

export const UNCOMMITTED = '*uncommitted*';
export const PAGE_SIZE = 500;
const SEARCH_LIMIT = 1000;

export type EntryKind = 'commit' | 'stash' | 'uncommitted';

export interface GraphEntry {
    commit: Commit;
    row: GraphRow;
    kind: EntryKind;
}

export type BranchFilter = { mode: 'all' } | { mode: 'current' } | { mode: 'pick'; branches: string[] };

export interface GraphQuery {
    filter: BranchFilter;
    search: string;
    showRemotes: boolean;
    showStashes: boolean;
}

export interface HeadState {
    oid?: string;
    branch?: string;
    dirty: boolean;
}

/** Log options for a branch filter. Stash commits are listed by hash so every stash shows, not only the newest. */
function logOptions(query: GraphQuery, stashHashes: string[], head: HeadState): LogOptions {
    if (query.filter.mode === 'current') return { revs: ['HEAD'] };
    if (query.filter.mode === 'pick') return { revs: query.filter.branches };
    const stash = query.showStashes ? stashHashes : [];
    if (query.showRemotes) return { all: true, stash: query.showStashes, revs: stash };
    return { revs: ['--branches', '--tags', ...(head.oid ? ['HEAD'] : []), ...stash] };
}

function uncommittedCommit(parent: string): Commit {
    const now = Math.floor(Date.now() / 1000);
    return { hash: UNCOMMITTED, parents: [parent], author: '', email: '', time: now, committer: '', commitTime: now, refs: [], subject: 'Uncommitted Changes' };
}

/** Commits of the graph page, loaded in pages with an incremental lane layout. */
export class GraphModel {
    readonly #entries = createSignal<GraphEntry[]>([]);
    readonly #loading = createSignal(true);
    readonly #hasMore = createSignal(false);
    readonly #lanes = createSignal(1);
    readonly #error = createSignal<string | undefined>();
    readonly entries = this.#entries[0];
    readonly loading = this.#loading[0];
    readonly hasMore = this.#hasMore[0];
    readonly lanes = this.#lanes[0];
    readonly error = this.#error[0];
    readonly #setEntries = this.#entries[1];
    readonly #setLoading = this.#loading[1];
    readonly #setHasMore = this.#hasMore[1];
    readonly #setLanes = this.#lanes[1];
    readonly #setError = this.#error[1];
    #commits: Commit[] = [];
    #layout = new GraphLayout();
    #rawCount = 0;
    #generation = 0;
    #stashRefs = new Map<string, string>();
    #hidden = new Set<string>();
    #query: GraphQuery | undefined;
    #head: HeadState = { dirty: false };
    #uncommitted = false;

    /** Settles when the latest reload finished. */
    ready: Promise<void> = Promise.resolve();

    /** With `headFirst` the checked out commit runs down the leftmost lane, whatever is newer. */
    constructor(
        readonly root: string,
        readonly options: { headFirst?: boolean } = {},
    ) {}

    /** Loads the first pages again, as many commits as are loaded now, so the scroll position stays meaningful. */
    reload(query: GraphQuery, head: HeadState): Promise<void> {
        this.ready = this.#reload(query, head);
        return this.ready;
    }

    async #reload(query: GraphQuery, head: HeadState): Promise<void> {
        const generation = ++this.#generation;
        this.#query = query;
        this.#head = head;
        this.#setLoading(true);
        try {
            const stashList = query.showStashes && query.filter.mode === 'all' && !query.search ? await stashes(this.root) : [];
            const refs = new Map(stashList.map((s) => [s.hash, s.ref]));
            const options = logOptions(query, [...refs.keys()], head);
            const search = query.search.trim();
            const limit = Math.max(PAGE_SIZE, this.#rawCount);
            const raw = search ? await this.#search(options, search) : await log(this.root, { ...options, limit });
            if (generation !== this.#generation) return;
            this.#stashRefs = refs;
            this.#hidden = new Set();
            this.#rawCount = raw.length;
            this.#commits = this.#prepare(raw);
            if (search) this.#keepVisibleParents();
            batch(() => {
                this.#setError(undefined);
                this.#setHasMore(!search && raw.length >= limit);
                this.#relayout();
            });
        } catch (err) {
            if (generation === this.#generation) this.#setError(errorMessage(err));
        } finally {
            if (generation === this.#generation) this.#setLoading(false);
        }
    }

    /** Appends the next page and continues the lane layout where it stopped. */
    async loadMore(): Promise<boolean> {
        const query = this.#query;
        if (!query || this.loading() || !this.hasMore()) return false;
        const generation = this.#generation;
        this.#setLoading(true);
        try {
            const options = logOptions(query, [...this.#stashRefs.keys()], this.#head);
            const raw = await log(this.root, { ...options, skip: this.#rawCount, limit: PAGE_SIZE });
            if (generation !== this.#generation) return false;
            this.#rawCount += raw.length;
            const commits = this.#prepare(raw);
            this.#commits.push(...commits);
            const rows = this.#layout.add(commits);
            batch(() => {
                this.#setHasMore(raw.length >= PAGE_SIZE);
                this.#setEntries((list) => [...list, ...commits.map((commit, i) => this.#entry(commit, rows[i]))]);
                this.#setLanes(this.#layout.maxWidth);
            });
            return commits.length > 0;
        } catch (err) {
            this.#setError(errorMessage(err));
            return false;
        } finally {
            if (generation === this.#generation) this.#setLoading(false);
        }
    }

    /** Shows or hides the uncommitted changes row without loading commits again. */
    setHead(head: HeadState): void {
        this.#head = head;
        const show = this.#wantsUncommitted();
        if (show !== this.#uncommitted || (show && this.entries()[0]?.commit.parents[0] !== head.oid)) this.#relayout();
    }

    #wantsUncommitted(): boolean {
        const query = this.#query;
        const head = this.#head;
        if (!query || !head.dirty || !head.oid || query.search.trim()) return false;
        if (query.filter.mode === 'pick') return Boolean(head.branch && query.filter.branches.includes(head.branch));
        return this.#commits.some((c) => c.hash === head.oid);
    }

    #relayout(): void {
        this.#uncommitted = this.#wantsUncommitted();
        const first = this.#uncommitted ? UNCOMMITTED : this.#head.oid;
        this.#layout = new GraphLayout(this.options.headFirst ? first : undefined);
        const commits = this.#uncommitted && this.#head.oid ? [uncommittedCommit(this.#head.oid), ...this.#commits] : this.#commits;
        const rows = this.#layout.add(commits);
        this.#setEntries(commits.map((commit, i) => this.#entry(commit, rows[i])));
        this.#setLanes(this.#layout.maxWidth);
    }

    #entry(commit: Commit, row: GraphRow): GraphEntry {
        const kind: EntryKind = commit.hash === UNCOMMITTED ? 'uncommitted' : this.#stashRefs.has(commit.hash) ? 'stash' : 'commit';
        return { commit, row, kind };
    }

    /**
     * Labels stash commits and hides the index and untracked-files commits git creates for each stash.
     * Git decorates commits with every ref, so remote branches are dropped here when they are hidden.
     */
    #prepare(raw: Commit[]): Commit[] {
        const out: Commit[] = [];
        const hideRemotes = !this.#query?.showRemotes;
        for (const commit of raw) {
            if (this.#hidden.has(commit.hash)) continue;
            const refs = commit.refs.filter((r) => r.kind !== 'stash' && !(hideRemotes && r.kind === 'remote'));
            const stashRef = this.#stashRefs.get(commit.hash);
            if (stashRef) {
                for (const parent of commit.parents.slice(1)) this.#hidden.add(parent);
                out.push({ ...commit, parents: commit.parents.slice(0, 1), refs: [...refs, { kind: 'stash', name: stashRef }] });
            } else {
                out.push(refs.length === commit.refs.length ? commit : { ...commit, refs });
            }
        }
        return out;
    }

    /** Search results are not a connected history, so edges only join commits that are both in the result. */
    #keepVisibleParents(): void {
        const visible = new Set(this.#commits.map((c) => c.hash));
        this.#commits = this.#commits.map((c) => ({ ...c, parents: c.parents.filter((p) => visible.has(p)) }));
    }

    async #search(options: LogOptions, text: string): Promise<Commit[]> {
        const searches = [log(this.root, { ...options, grep: text, limit: SEARCH_LIMIT }), log(this.root, { ...options, author: text, limit: SEARCH_LIMIT })];
        if (/^[0-9a-f]{4,40}$/i.test(text)) searches.push(this.#byHash(text));
        const byHash = new Map<string, Commit>();
        for (const list of await Promise.all(searches)) for (const commit of list) byHash.set(commit.hash, commit);
        return [...byHash.values()].toSorted((a, b) => b.commitTime - a.commitTime);
    }

    async #byHash(prefix: string): Promise<Commit[]> {
        const result = await gitRaw(this.root, ['rev-parse', '--verify', '--quiet', `${prefix}^{commit}`]);
        if (result.code !== 0) return [];
        return log(this.root, { revs: [result.stdout.trim()], limit: 1 });
    }
}
