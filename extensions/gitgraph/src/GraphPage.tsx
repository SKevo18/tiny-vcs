import { type Accessor, createEffect, createMemo, createSignal, on, onCleanup, Show, untrack } from 'solid-js';
import { branches, gitRaw, type RefName } from '@ext/git/src/api';
import { fetchRepository } from '@ext/git/src/repository';
import type { PageProps } from '@/editor/pages';
import { executeCommand } from '@/lib/commands';
import { debounce } from '@/lib/emitter';
import { on as onEvent } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { loadState, saveState } from '@/lib/storage';
import { showQuickPick, showQuickPickMany } from '@/workbench/quickinput';
import { Sash } from '@/workbench/Sash';
import { Codicon, EmptyState, ProgressBar, Toolbar, VirtualList } from '@/workbench/ui';
import { checkoutBranch, showCommitMenu, showRefMenu } from './actions';
import { CommitDetailsPane } from './CommitDetails';
import { findRepository } from './git';
import { CommitRow, graphWidth, ROW_HEIGHT, type RowHandlers } from './GraphRow';
import { type BranchFilter, type GraphEntry, GraphModel, type GraphQuery, type HeadState, UNCOMMITTED } from './model';

const [request, setRequest] = createSignal<{ root: string; hash: string }>();

/** Asks the graph page of `root` to select a commit, loading older pages until it shows up. */
export function requestCommit(root: string, hash: string): void {
    setRequest({ root, hash });
}

interface Columns {
    graph?: number;
    author: number;
    date: number;
    hash: number;
}

const DEFAULT_COLUMNS: Columns = { author: 140, date: 120, hash: 64 };

function useHead(root: string): Accessor<HeadState> {
    return createMemo<HeadState>(
        () => {
            const status = findRepository(root)?.status();
            return { oid: status?.branch.oid, branch: status?.branch.head, dirty: (status?.files.some((f) => !f.ignored) ?? false) };
        },
        { dirty: false },
        { equals: (a, b) => a.oid === b.oid && a.branch === b.branch && a.dirty === b.dirty },
    );
}

async function pickFilter(root: string, current: BranchFilter): Promise<BranchFilter | undefined> {
    const mode = await showQuickPick({
        placeholder: 'Show commits of',
        items: [
            { label: 'All Branches', icon: 'git-branch', mode: 'all' as const, picked: current.mode === 'all' },
            { label: 'Current Branch', icon: 'target', mode: 'current' as const, picked: current.mode === 'current' },
            { label: 'Select Branches...', icon: 'list-selection', mode: 'pick' as const, picked: current.mode === 'pick' },
        ],
    });
    if (!mode || mode.mode !== 'pick') return mode ? { mode: mode.mode } : undefined;
    const selected = new Set(current.mode === 'pick' ? current.branches : []);
    const list = await branches(root);
    const picks = await showQuickPickMany({
        placeholder: 'Branches to show',
        canPickMany: true,
        items: list.map((b) => ({ label: b.name, icon: b.remote ? 'cloud' : 'git-branch', description: b.subject, picked: selected.has(b.name), separator: undefined })),
    });
    return picks && picks.length > 0 ? { mode: 'pick', branches: picks.map((p) => p.label) } : undefined;
}

function filterLabel(filter: BranchFilter): string {
    if (filter.mode === 'all') return 'All Branches';
    if (filter.mode === 'current') return 'Current Branch';
    return filter.branches.length === 1 ? filter.branches[0] : `${filter.branches.length} Branches`;
}

function GraphToolbar(props: {
    root: string;
    filter: BranchFilter;
    onFilter: (filter: BranchFilter) => void;
    onSearch: (text: string) => void;
    showRemotes: boolean;
    onToggleRemotes: () => void;
    onRefresh: () => void;
}) {
    const [text, setText] = createSignal('');
    const apply = debounce((value: string) => props.onSearch(value), 300);
    onCleanup(() => apply.cancel());
    return (
        <div class="graph-toolbar">
            <button
                type="button"
                class="graph-filter"
                title="Branches to show"
                onClick={async () => {
                    const next = await pickFilter(props.root, props.filter);
                    if (next) props.onFilter(next);
                }}
            >
                <Codicon name="git-branch" />
                <span>{filterLabel(props.filter)}</span>
                <Codicon name="chevron-down" />
            </button>
            <div class="graph-search">
                <Codicon name="search" />
                <input
                    class="input"
                    placeholder="Search subject, author or commit hash"
                    value={text()}
                    onInput={(e) => {
                        setText(e.currentTarget.value);
                        apply(e.currentTarget.value);
                    }}
                    onKeyDown={(e) => {
                        if (e.key === 'Escape' && text()) {
                            e.stopPropagation();
                            setText('');
                            apply('');
                            apply.flush();
                        } else if (e.key === 'Enter') {
                            apply.flush();
                        }
                    }}
                />
            </div>
            <Toolbar
                actions={[
                    { icon: 'cloud', title: 'Show Remote Branches', checked: () => props.showRemotes, run: () => props.onToggleRemotes() },
                    { icon: 'cloud-download', title: 'Fetch', run: () => void runFetch(props.root) },
                    { icon: 'refresh', title: 'Refresh', run: () => props.onRefresh() },
                ]}
            />
        </div>
    );
}

async function runFetch(root: string): Promise<void> {
    const repo = findRepository(root);
    if (repo) await fetchRepository(repo);
}

function ColumnHeader(props: { columns: Columns; graphWidth: number; onResize: (key: keyof Columns, width: number) => void }) {
    const resizer = (key: keyof Columns, grows: 1 | -1, current: () => number) => {
        let start = 0;
        return <Sash orientation="vertical" onStart={() => (start = current())} onDrag={(delta) => props.onResize(key, Math.max(36, start + grows * delta))} onReset={() => props.onResize(key, -1)} />;
    };
    return (
        <div class="graph-header">
            <div class="graph-cell graph-col-graph">Graph</div>
            {resizer('graph', 1, () => props.graphWidth)}
            <div class="graph-cell graph-col-description">Description</div>
            {resizer('author', -1, () => props.columns.author)}
            <div class="graph-cell graph-col-author">Author</div>
            {resizer('date', -1, () => props.columns.date)}
            <div class="graph-cell graph-col-date">Date</div>
            {resizer('hash', -1, () => props.columns.hash)}
            <div class="graph-cell graph-col-hash">Commit</div>
        </div>
    );
}

export function GraphPage(props: PageProps) {
    const root = String(untrack(() => props.props.repo) ?? '');
    const model = new GraphModel(root);
    const head = useHead(root);
    const [filter, setFilter] = createSignal<BranchFilter>({ mode: 'all' });
    const [search, setSearch] = createSignal('');
    const [remotesOverride, setRemotesOverride] = createSignal<boolean>();
    const showRemotes = () => remotesOverride() ?? setting<boolean>('git.graph.showRemoteBranches');
    const query = createMemo<GraphQuery>(() => ({ filter: filter(), search: search(), showRemotes: showRemotes(), showStashes: setting<boolean>('git.graph.showStashes') }));
    const reload = () => model.reload(query(), head());
    const refresh = debounce(() => void reload(), 300);
    createEffect(on(query, () => void reload()));
    createEffect(on(head, (h) => model.setHead(h), { defer: true }));
    createEffect(on(() => `${head().oid}|${head().branch}`, () => refresh(), { defer: true }));
    onCleanup(onEvent('git.changed', () => refresh()));
    onCleanup(() => refresh.cancel());

    const [columns, setColumns] = createSignal<Columns>(DEFAULT_COLUMNS);
    void loadState<Columns>('gitgraph.columns', DEFAULT_COLUMNS).then((c) => setColumns({ ...DEFAULT_COLUMNS, ...c }));
    const autoGraphWidth = createMemo(() => Math.min(Math.max(graphWidth(model.lanes()), 52), 320));
    const resize = (key: keyof Columns, width: number) => {
        const next = { ...columns(), [key]: width < 0 ? (key === 'graph' ? undefined : DEFAULT_COLUMNS[key]) : width };
        setColumns(next);
        saveState('gitgraph.columns', next);
    };
    const style = createMemo(() => ({
        '--graph-col-graph': `${columns().graph ?? autoGraphWidth()}px`,
        '--graph-col-author': `${columns().author}px`,
        '--graph-col-date': `${columns().date}px`,
        '--graph-col-hash': `${columns().hash}px`,
    }));

    return (
        <div class="git-graph" style={style()}>
            <GraphToolbar
                root={root}
                filter={filter()}
                onFilter={setFilter}
                onSearch={setSearch}
                showRemotes={showRemotes()}
                onToggleRemotes={() => setRemotesOverride(!showRemotes())}
                onRefresh={() => void reload()}
            />
            <ColumnHeader columns={columns()} graphWidth={columns().graph ?? autoGraphWidth()} onResize={resize} />
            <ProgressBar active={model.loading()} />
            <GraphBody root={root} model={model} head={head} graphWidth={columns().graph ?? autoGraphWidth()} />
        </div>
    );
}

function useSelection(root: string, model: GraphModel) {
    const [selected, setSelected] = createSignal<string>();
    const [scrollTo, setScrollTo] = createSignal<number>();
    const indexOf = createMemo(() => new Map(model.entries().map((e, i) => [e.commit.hash, i])));
    const selectedEntry = createMemo(() => {
        const index = indexOf().get(selected() ?? '');
        return index === undefined ? undefined : model.entries()[index];
    });
    const select = (hash: string | undefined, scroll = false) => {
        setSelected(hash);
        const index = hash ? indexOf().get(hash) : undefined;
        if (scroll && index !== undefined) setScrollTo(index);
    };
    /** Loads older pages until the commit shows up. Commits beyond them still get the details pane. */
    const reveal = async (rev: string) => {
        const resolved = await gitRaw(root, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
        const hash = resolved.code === 0 ? resolved.stdout.trim() : rev;
        await model.ready;
        for (let pages = 0; !indexOf().has(hash) && model.hasMore() && pages < 40; pages += 1) {
            if (!(await model.loadMore())) break;
        }
        select(hash, true);
    };
    createEffect(
        on(request, (r) => {
            if (!r || r.root !== root) return;
            setRequest(undefined);
            void reveal(r.hash);
        }),
    );
    return { selected, selectedEntry, select, scrollTo, indexOf };
}

function rowHandlers(root: string, select: (hash: string | undefined) => void): RowHandlers {
    return {
        onSelect: (entry) => {
            select(entry.commit.hash);
            if (entry.kind === 'uncommitted') void executeCommand('workbench.view.scm');
        },
        onOpen: (entry) => {
            if (entry.kind === 'uncommitted') void executeCommand('workbench.view.scm');
        },
        onMenu: (event, entry) => {
            select(entry.commit.hash);
            showCommitMenu(event, root, entry.commit);
        },
        onRefMenu: (event, ref) => showRefMenu(event, root, ref),
        onRefOpen: (ref: RefName) => {
            if ((ref.kind === 'branch' && !ref.current) || ref.kind === 'remote') void checkoutBranch(root, ref.name, ref.kind === 'remote');
        },
    };
}

/** Loads the next page when the list is scrolled close to its end. */
function attachPaging(list: HTMLDivElement, model: GraphModel): void {
    const controller = new AbortController();
    const check = () => {
        if (list.scrollTop + list.clientHeight > list.scrollHeight - ROW_HEIGHT * 40) void model.loadMore();
    };
    list.addEventListener('scroll', check, { signal: controller.signal });
    onCleanup(() => controller.abort());
}

function DetailsSection(props: { root: string; hash: string; entry: GraphEntry | undefined; container: () => HTMLDivElement; onClose: () => void }) {
    const [height, setHeight] = createSignal(280);
    void loadState('gitgraph.detailsHeight', 280).then(setHeight);
    let dragStart = 0;
    return (
        <>
            <Sash
                orientation="horizontal"
                onStart={() => (dragStart = height())}
                onDrag={(delta) => {
                    const next = Math.max(120, Math.min(props.container().clientHeight - 80, dragStart - delta));
                    setHeight(next);
                    saveState('gitgraph.detailsHeight', next);
                }}
            />
            <div class="graph-details-host" style={{ height: `${height()}px` }}>
                <CommitDetailsPane
                    root={props.root}
                    hash={props.hash}
                    refs={props.entry?.commit.refs ?? []}
                    color={props.entry?.row.color ?? 0}
                    onSelect={(h) => requestCommit(props.root, h)}
                    onClose={() => props.onClose()}
                    onRefMenu={(event, ref) => showRefMenu(event, props.root, ref)}
                />
            </div>
        </>
    );
}

function GraphBody(props: { root: string; model: GraphModel; head: Accessor<HeadState>; graphWidth: number }) {
    const model = props.model;
    const root = props.root;
    const { selected, selectedEntry, select, scrollTo, indexOf } = useSelection(root, model);
    const uncommittedCount = () => findRepository(root)?.status()?.files.filter((f) => !f.ignored).length ?? 0;
    const handlers = rowHandlers(root, select);
    let container!: HTMLDivElement;
    const onKeyDown = (event: KeyboardEvent) => {
        const entries = model.entries();
        const index = indexOf().get(selected() ?? '') ?? -1;
        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (step !== 0) {
            event.preventDefault();
            const next = entries[Math.min(entries.length - 1, Math.max(0, index + step))];
            if (next) select(next.commit.hash, true);
        } else if (event.key === 'Escape') {
            select(undefined);
        }
    };
    const detailsHash = () => {
        const hash = selected();
        return hash && hash !== UNCOMMITTED ? hash : undefined;
    };
    return (
        <div class="graph-body" ref={container}>
            <div class="graph-list-host" data-context="gitGraphFocus">
                <Show when={!model.error()} fallback={<EmptyState>{model.error()}</EmptyState>}>
                    <Show when={model.entries().length > 0 || model.loading()} fallback={<EmptyState>No commits to show.</EmptyState>}>
                        <VirtualList items={model.entries()} rowHeight={ROW_HEIGHT} class="graph-list list" tabIndex={0} role="listbox" ref={(el) => attachPaging(el, model)} onKeyDown={onKeyDown} scrollToIndex={scrollTo()}>
                            {(entry: GraphEntry) => (
                                <CommitRow
                                    root={root}
                                    entry={entry}
                                    graphWidth={props.graphWidth}
                                    selected={selected() === entry.commit.hash}
                                    head={entry.commit.hash === props.head().oid}
                                    uncommittedCount={uncommittedCount()}
                                    handlers={handlers}
                                />
                            )}
                        </VirtualList>
                    </Show>
                </Show>
            </div>
            <Show when={detailsHash()}>{(hash) => <DetailsSection root={root} hash={hash()} entry={selectedEntry()} container={() => container} onClose={() => select(undefined)} />}</Show>
        </div>
    );
}
