import { createMemo, For, Show } from 'solid-js';
import { pathFromUri, relative } from '../../lib/paths';
import { workspaceRoot } from '../../workspace';
import { Codicon, EmptyState } from '../../workbench/ui';
import { currentHierarchy, type HierarchyRow, hierarchyMessage, revealRow } from './model';
import { symbolKindIcon } from './registry';

function visibleRows(rows: readonly HierarchyRow[], out: HierarchyRow[] = []): HierarchyRow[] {
    for (const row of rows) {
        out.push(row);
        const children = row.children();
        if (row.expanded() && children) visibleRows(children, out);
    }
    return out;
}

const HEADINGS = { incoming: 'Callers of', outgoing: 'Calls from', supertypes: 'Supertypes of', subtypes: 'Subtypes of' } as const;

function description(row: HierarchyRow): string {
    const uri = row.node.item.uri;
    const root = workspaceRoot();
    const file = uri.startsWith('file:') ? (root && relative(root, pathFromUri(uri))) || pathFromUri(uri) : uri;
    return row.node.item.detail ? `${row.node.item.detail}  ${file}` : file;
}

function Row(props: { row: HierarchyRow }) {
    const row = props.row;
    return (
        <div class="list-row hierarchy-row" style={{ 'padding-left': `${row.depth * 12 + 4}px` }} title={description(row)} onClick={() => revealRow(row, true)} onDblClick={() => revealRow(row)}>
            <span
                class="hierarchy-twistie"
                onClick={(e) => {
                    e.stopPropagation();
                    void row.toggle();
                }}
            >
                <Show when={row.children()?.length !== 0}>
                    <Codicon name={row.loading() ? 'loading' : row.expanded() ? 'chevron-down' : 'chevron-right'} spin={row.loading()} />
                </Show>
            </span>
            <Codicon class={`hierarchy-icon ${symbolKindIcon(row.node.item.kind)}`} name={symbolKindIcon(row.node.item.kind)} />
            <span class="hierarchy-name" classList={{ deprecated: row.node.item.tags?.includes(1) ?? false }}>
                {row.node.item.name}
            </span>
            <span class="hierarchy-detail">{description(row)}</span>
            <Show when={row.ranges.length > 1}>
                <span class="hierarchy-count">{row.ranges.length}</span>
            </Show>
        </div>
    );
}

/** The call or type hierarchy at the cursor, like VS Code's References view. */
export function HierarchyView() {
    const rows = createMemo(() => visibleRows(currentHierarchy()?.rows ?? []));
    const heading = () => {
        const shown = currentHierarchy();
        return shown ? `${HEADINGS[shown.direction]} '${shown.roots.nodes[0]?.item.name ?? ''}'` : '';
    };
    return (
        <Show when={currentHierarchy()} fallback={<EmptyState>{hierarchyMessage() ?? 'Run Show Call Hierarchy or Show Type Hierarchy in an editor to see a hierarchy here.'}</EmptyState>}>
            <div class="hierarchy-view">
                <div class="hierarchy-heading">{heading()}</div>
                <div class="list hierarchy-list" tabIndex={0}>
                    <For each={rows()}>{(row) => <Row row={row} />}</For>
                </div>
            </div>
        </Show>
    );
}
