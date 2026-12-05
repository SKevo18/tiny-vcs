import { createMemo, For, Show } from 'solid-js';
import type { RefName } from '@ext/git/src/api';
import { formatDate, fromNow } from '@/lib/format';
import { Codicon } from '@/workbench/ui';
import { BranchBadges } from './BranchBadges';
import { refOfBadge } from './decorations';
import { shortHash } from './git';
import type { Edge } from './layout';
import type { GraphEntry } from './model';

export const ROW_HEIGHT = 24;
export const LANE_WIDTH = 16;
const PAD = 6;
const MID = ROW_HEIGHT / 2;

const COLORS = [
    'var(--vscode-charts-blue)',
    'var(--vscode-charts-green)',
    'var(--vscode-charts-orange)',
    'var(--vscode-charts-purple)',
    'var(--vscode-charts-red)',
    'var(--vscode-terminal-ansiCyan)',
    'var(--vscode-charts-yellow)',
    'var(--vscode-terminal-ansiMagenta)',
];

export const laneColor = (index: number) => COLORS[index % COLORS.length];
const laneX = (lane: number) => PAD + lane * LANE_WIDTH + LANE_WIDTH / 2;

/** SVG path of one edge. Lane changes are drawn as an S curve that leaves and enters vertically. */
function edgePath(edge: Edge): string {
    const from = laneX(edge.from);
    const to = laneX(edge.to);
    const [y0, y1] = edge.half === 'top' ? [0, MID] : [MID, ROW_HEIGHT];
    if (from === to) return `M${from} ${y0}L${to} ${y1}`;
    return `M${from} ${y0}C${from} ${y1} ${to} ${y0} ${to} ${y1}`;
}

export const graphWidth = (lanes: number) => PAD * 2 + Math.max(1, lanes) * LANE_WIDTH;

function GraphNode(props: { entry: GraphEntry; head: boolean }) {
    const x = () => laneX(props.entry.row.lane);
    const color = () => laneColor(props.entry.row.color);
    const merge = () => props.entry.commit.parents.length > 1;
    return (
        <Show
            when={props.entry.kind === 'commit'}
            fallback={
                <Show when={props.entry.kind === 'stash'} fallback={<circle class="graph-node uncommitted" cx={x()} cy={MID} r={4} style={{ stroke: color() }} />}>
                    <rect class="graph-node stash" x={x() - 4} y={MID - 4} width={8} height={8} rx={1.5} style={{ stroke: color() }} />
                </Show>
            }
        >
            <Show when={props.head}>
                <circle class="graph-node-head" cx={x()} cy={MID} r={6.5} style={{ stroke: color() }} />
            </Show>
            <circle class="graph-node" classList={{ merge: merge() }} cx={x()} cy={MID} r={merge() ? 3.5 : 4} style={{ stroke: color(), fill: merge() ? undefined : color() }} />
        </Show>
    );
}

export function GraphCell(props: { entry: GraphEntry; width: number; head: boolean }) {
    const dashed = () => props.entry.kind === 'uncommitted';
    return (
        <svg class="graph-svg" width={props.width} height={ROW_HEIGHT} aria-hidden="true">
            <For each={props.entry.row.edges}>
                {(edge) => <path class="graph-edge" classList={{ dashed: dashed() && edge.half === 'bottom' && edge.from === props.entry.row.lane }} d={edgePath(edge)} style={{ stroke: laneColor(edge.color) }} />}
            </For>
            <GraphNode entry={props.entry} head={props.head} />
        </svg>
    );
}

interface DisplayRef {
    ref: RefName;
    /** Remotes whose branch of the same name points at the same commit, shown inside the local badge. */
    remotes: string[];
}

/** Folds `origin/main` into the `main` badge when both point at the same commit, like the Git Graph extension. */
function displayRefs(refs: RefName[]): DisplayRef[] {
    const locals = new Map(refs.filter((r) => r.kind === 'branch').map((r) => [r.name, { ref: r, remotes: [] as string[] }]));
    const out: DisplayRef[] = [];
    for (const ref of refs) {
        if (ref.kind === 'head' && refs.some((r) => r.kind === 'branch' && r.current)) continue;
        if (ref.kind === 'branch') {
            const local = locals.get(ref.name);
            if (local) out.push(local);
            continue;
        }
        if (ref.kind === 'remote') {
            const slash = ref.name.indexOf('/');
            const local = locals.get(ref.name.slice(slash + 1));
            if (slash > 0 && local) {
                local.remotes.push(ref.name.slice(0, slash));
                continue;
            }
        }
        out.push({ ref, remotes: [] });
    }
    const rank = (r: DisplayRef) => (r.ref.current ? 0 : r.ref.kind === 'head' ? 1 : r.ref.kind === 'branch' ? 2 : r.ref.kind === 'remote' ? 3 : r.ref.kind === 'tag' ? 4 : 5);
    return out.toSorted((a, b) => rank(a) - rank(b));
}

const REF_ICONS: Record<RefName['kind'], string> = { head: 'target', branch: 'git-branch', remote: 'cloud', tag: 'tag', stash: 'git-stash' };

/** Ref badges of a commit. With `repo` branch badges also show the padlock and the badges extensions add. */
export function RefBadges(props: { refs: RefName[]; color: number; repo?: string; onMenu?: (event: MouseEvent, ref: RefName) => void; onOpen?: (ref: RefName) => void }) {
    const refs = createMemo(() => displayRefs(props.refs));
    return (
        <For each={refs()}>
            {(item) => (
                <span
                    class={`graph-ref graph-ref-${item.ref.kind}`}
                    classList={{ current: item.ref.current ?? false }}
                    style={{ '--lane-color': laneColor(props.color) }}
                    title={`${item.ref.kind === 'remote' ? 'Remote branch' : item.ref.kind === 'head' ? 'Detached HEAD' : item.ref.kind[0].toUpperCase() + item.ref.kind.slice(1)} ${item.ref.name}${item.ref.current ? ' (checked out)' : ''}`}
                    onContextMenu={(e) => props.onMenu?.(e, item.ref)}
                    onDblClick={(e) => {
                        e.stopPropagation();
                        props.onOpen?.(item.ref);
                    }}
                >
                    <Codicon name={REF_ICONS[item.ref.kind]} />
                    <span class="graph-ref-name">{item.ref.name}</span>
                    <For each={item.remotes}>{(remote) => <span class="graph-ref-upstream">{remote}</span>}</For>
                    <Show when={props.repo ? refOfBadge(props.repo, item.ref) : undefined}>{(branch) => <BranchBadges branch={branch()} />}</Show>
                </span>
            )}
        </For>
    );
}

export interface RowHandlers {
    onSelect: (entry: GraphEntry) => void;
    onOpen: (entry: GraphEntry) => void;
    onMenu: (event: MouseEvent, entry: GraphEntry) => void;
    onRefMenu: (event: MouseEvent, ref: RefName) => void;
    onRefOpen: (ref: RefName) => void;
}

export function CommitRow(props: { root: string; entry: GraphEntry; graphWidth: number; selected: boolean; head: boolean; uncommittedCount: number; handlers: RowHandlers }) {
    const commit = () => props.entry.commit;
    const uncommitted = () => props.entry.kind === 'uncommitted';
    return (
        <div
            class="graph-row"
            classList={{ selected: props.selected, uncommitted: uncommitted(), head: props.head }}
            onClick={() => props.handlers.onSelect(props.entry)}
            onDblClick={() => props.handlers.onOpen(props.entry)}
            onContextMenu={(e) => props.handlers.onMenu(e, props.entry)}
        >
            <div class="graph-cell graph-col-graph">
                <GraphCell entry={props.entry} width={props.graphWidth} head={props.head} />
            </div>
            <div class="graph-cell graph-col-description">
                <RefBadges refs={commit().refs} color={props.entry.row.color} repo={props.root} onMenu={props.handlers.onRefMenu} onOpen={props.handlers.onRefOpen} />
                <span class="graph-subject" title={commit().subject}>
                    {uncommitted() ? `Uncommitted Changes (${props.uncommittedCount})` : commit().subject}
                </span>
            </div>
            <div class="graph-cell graph-col-author" title={commit().email ? `${commit().author} <${commit().email}>` : undefined}>
                {uncommitted() ? '*' : commit().author}
            </div>
            <div class="graph-cell graph-col-date" title={formatDate(commit().time)}>
                {fromNow(commit().time)}
            </div>
            <div class="graph-cell graph-col-hash">{uncommitted() ? '*' : shortHash(commit().hash)}</div>
        </div>
    );
}
