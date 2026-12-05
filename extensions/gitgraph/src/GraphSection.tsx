import { batch, createEffect, createMemo, createSignal, on, onCleanup, Show } from 'solid-js';
import { executeCommand } from '@/lib/commands';
import { setting } from '@/lib/settings';
import { EmptyState, ViewSection, VirtualList } from '@/workbench/ui';
import { showCommitMenu, showRefMenu } from './actions';
import { findRepository, gitViewTick } from './git';
import { GraphCell, graphWidth, RefBadges, ROW_HEIGHT } from './GraphRow';
import type { SectionContext } from './GitRow';
import { type GraphEntry, GraphModel, type HeadState } from './model';

const [revealRequest, setRevealRequest] = createSignal<{ root: string; hash: string }>();

/** Scrolls the GRAPH section of the Git view to a commit, like a branch tip picked in BRANCHES. */
export function revealInGraphSection(root: string, hash: string): void {
    setRevealRequest({ root, hash });
}

function CompactRow(props: { root: string; entry: GraphEntry; width: number; head: boolean; selected: boolean; onSelect: () => void }) {
    const commit = () => props.entry.commit;
    const uncommitted = () => props.entry.kind === 'uncommitted';
    return (
        <div
            class="git-graph-row"
            classList={{ selected: props.selected, head: props.head }}
            title={uncommitted() ? 'Uncommitted Changes' : `${commit().subject}\n${commit().author}, ${commit().hash.slice(0, 7)}`}
            onClick={() => {
                props.onSelect();
                if (uncommitted()) void executeCommand('workbench.view.scm');
                else void executeCommand('git.showCommit', props.root, commit().hash);
            }}
            onContextMenu={(e) => showCommitMenu(e, props.root, commit())}
        >
            <GraphCell entry={props.entry} width={props.width} head={props.head} />
            <span class="git-graph-description">
                <RefBadges refs={commit().refs} color={props.entry.row.color} repo={props.root} onMenu={(e, ref) => showRefMenu(e, props.root, ref)} />
                <span class="graph-subject">{uncommitted() ? 'Uncommitted Changes' : commit().subject}</span>
            </span>
        </div>
    );
}

function useSectionModel(ctx: SectionContext) {
    const model = new GraphModel(ctx.root, { headFirst: true });
    const head = createMemo<HeadState>(
        () => {
            const status = findRepository(ctx.root)?.status();
            return { oid: status?.branch.oid, branch: status?.branch.head, dirty: status?.files.some((f) => !f.ignored) ?? false };
        },
        { dirty: false },
        { equals: (a, b) => a.oid === b.oid && a.branch === b.branch && a.dirty === b.dirty },
    );
    const query = () => ({ filter: { mode: 'all' as const }, search: '', showRemotes: setting<boolean>('git.graph.showRemoteBranches'), showStashes: false });
    createEffect(on([() => ctx.version(), gitViewTick, query], () => void model.reload(query(), head())));
    createEffect(on(head, (h) => model.setHead(h), { defer: true }));
    return { model, head };
}

/** Loads pages until `hash` is listed and returns its row, or undefined when it is not in the graph. */
async function findRow(model: GraphModel, hash: string): Promise<number | undefined> {
    await model.ready;
    for (let pages = 0; pages < 20; pages += 1) {
        const index = model.entries().findIndex((e) => e.commit.hash === hash);
        if (index !== -1) return index;
        if (!model.hasMore() || !(await model.loadMore())) return undefined;
    }
    return undefined;
}

/** A compact commit graph in the Git view, the checked out branch in the leftmost lane. */
export function GraphSection(props: { ctx: SectionContext }) {
    const { model, head } = useSectionModel(props.ctx);
    const [selected, setSelected] = createSignal<string>();
    const [scrollTo, setScrollTo] = createSignal<number>();
    const width = createMemo(() => Math.min(graphWidth(model.lanes()), 160));
    createEffect(
        on(revealRequest, (request) => {
            if (!request || request.root !== props.ctx.root) return;
            setRevealRequest(undefined);
            void findRow(model, request.hash).then((index) => {
                if (index === undefined) return;
                batch(() => {
                    setSelected(request.hash);
                    setScrollTo(undefined);
                });
                setScrollTo(index);
            });
        }),
    );
    const onScroll = (list: HTMLDivElement) => {
        const controller = new AbortController();
        list.addEventListener('scroll', () => list.scrollTop + list.clientHeight > list.scrollHeight - ROW_HEIGHT * 20 && void model.loadMore(), { signal: controller.signal });
        onCleanup(() => controller.abort());
    };
    return (
        <ViewSection title="Graph" grow actions={[{ icon: 'git-commit', title: 'Show Commit Graph', run: () => void executeCommand('git.showGraph', props.ctx.root) }]}>
            <div class="git-graph-section">
                <Show when={!model.error()} fallback={<EmptyState>{model.error()}</EmptyState>}>
                    <Show when={model.entries().length > 0 || model.loading()} fallback={<EmptyState>No commits yet.</EmptyState>}>
                        <VirtualList items={model.entries()} rowHeight={ROW_HEIGHT} class="git-graph-list list" ref={onScroll} scrollToIndex={scrollTo()}>
                            {(entry: GraphEntry) => (
                                <CompactRow root={props.ctx.root} entry={entry} width={width()} head={entry.commit.hash === head().oid} selected={selected() === entry.commit.hash} onSelect={() => setSelected(entry.commit.hash)} />
                            )}
                        </VirtualList>
                    </Show>
                </Show>
            </div>
        </ViewSection>
    );
}
