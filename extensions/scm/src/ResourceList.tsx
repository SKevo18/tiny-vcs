import { createMemo, createSignal, For, Show } from 'solid-js';
import { join } from '@/lib/paths';
import { setting } from '@/lib/settings';
import { type MenuItem, showContextMenu } from '@/workbench/contextmenu';
import { Codicon, FileIcon, Toolbar, type ToolbarAction } from '@/workbench/ui';
import { showResourceMenu } from './menus';
import { type Resource, viewMode } from './model';
import { discardAll, discardResources, openChange, openResourceFile, revealInExplorer, stageResources, unstageResources } from './operations';
import { type Row, rowResources, setRowCollapsed, toggleCollapsed } from './rows';

export const ROW_HEIGHT = 22;

const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
const [focusedKey, setFocusedKey] = createSignal<string | undefined>();
let anchorKey: string | undefined;

/** Resources the actions of a row apply to. A row inside a multi-selection stands for the whole selection. */
function targetsFor(row: Row, rows: Row[]): Resource[] {
    const keys = selected();
    if (!keys.has(row.key) || keys.size < 2) return rowResources(row);
    const seen = new Map<string, Resource>();
    for (const candidate of rows) {
        if (!keys.has(candidate.key)) continue;
        for (const resource of rowResources(candidate)) seen.set(`${resource.group}\0${resource.path}`, resource);
    }
    return [...seen.values()];
}

function stageActions(resources: () => Resource[], group: Resource['group']): ToolbarAction[] {
    if (group === 'index') return [{ icon: 'remove', title: 'Unstage Changes', run: () => void unstageResources(resources()) }];
    const stage: ToolbarAction = { icon: 'add', title: 'Stage Changes', run: () => void stageResources(resources()) };
    if (group === 'merge') return [stage];
    return [{ icon: 'discard', title: 'Discard Changes', run: () => void discardResources(resources()) }, stage];
}

function rowActions(row: Row, rows: () => Row[]): ToolbarAction[] {
    const targets = () => targetsFor(row, rows());
    if (row.kind === 'group') {
        const id = row.group.id;
        if (id === 'index') return [{ icon: 'remove', title: 'Unstage All Changes', run: () => void unstageResources(row.group.resources) }];
        const stageAll: ToolbarAction = { icon: 'add', title: id === 'merge' ? 'Stage All Merge Changes' : 'Stage All Changes', run: () => void stageResources(row.group.resources) };
        if (id === 'merge') return [stageAll];
        return [{ icon: 'discard', title: 'Discard All Changes', run: () => void discardAll(row.group.resources) }, stageAll];
    }
    if (row.kind === 'folder') return stageActions(targets, row.groupId);
    const resource = row.resource;
    return [{ icon: 'go-to-file', title: 'Open File', hidden: () => resource.deleted, run: () => void openResourceFile(resource) }, ...stageActions(targets, resource.group)];
}

function showGroupMenu(event: MouseEvent, row: Row, rows: Row[]) {
    const resources = targetsFor(row, rows);
    const group = row.kind === 'group' ? row.group.id : row.kind === 'folder' ? row.groupId : row.resource.group;
    const items: MenuItem[] = [
        { label: group === 'merge' ? 'Stage All Merge Changes' : 'Stage Changes', disabled: group === 'index', run: () => stageResources(resources) },
        { label: 'Unstage Changes', disabled: group !== 'index', run: () => unstageResources(resources) },
        { label: 'Discard Changes', disabled: group === 'index' || group === 'merge', run: () => (row.kind === 'group' ? discardAll(resources) : discardResources(resources)) },
    ];
    if (row.kind === 'folder') items.push({ separator: true }, { label: 'Reveal in Explorer View', run: () => revealInExplorer(join(row.repo.root, ...row.path.split('/'))) });
    showContextMenu(event, items);
}

function RowContent(props: { row: Row; rows: () => Row[] }) {
    const row = props.row;
    if (row.kind === 'group') {
        return (
            <>
                <span class="twistie">
                    <Codicon name={row.collapsed ? 'chevron-right' : 'chevron-down'} />
                </span>
                <span class="scm-group-label">{row.group.label}</span>
                <Toolbar class="scm-row-actions" actions={rowActions(row, props.rows)} />
                <Show when={row.group.resources.length}>
                    <span class="badge scm-count">{row.group.resources.length}</span>
                </Show>
            </>
        );
    }
    if (row.kind === 'folder') {
        return (
            <>
                <span class="twistie">
                    <Codicon name={row.collapsed ? 'chevron-right' : 'chevron-down'} />
                </span>
                <span class="scm-label">{row.label}</span>
                <Toolbar class="scm-row-actions" actions={rowActions(row, props.rows)} />
            </>
        );
    }
    const resource = row.resource;
    const slash = resource.path.lastIndexOf('/');
    return (
        <>
            <span class="twistie" />
            <FileIcon name={resource.path.slice(slash + 1)} />
            <span class="scm-label" classList={{ deleted: resource.deleted }} style={{ color: resource.color }}>
                {resource.path.slice(slash + 1)}
            </span>
            <Show when={viewMode() === 'list' && slash > 0}>
                <span class="scm-description">{resource.path.slice(0, slash)}</span>
            </Show>
            <span class="scm-spacer" />
            <Toolbar class="scm-row-actions" actions={rowActions(row, props.rows)} />
            <span class="scm-letter" style={{ color: resource.color }} title={resource.tooltip}>
                {resource.letter}
            </span>
        </>
    );
}

function rowTitle(row: Row): string | undefined {
    if (row.kind !== 'resource') return undefined;
    const r = row.resource;
    return r.origPath ? `${r.abs}, ${r.tooltip} from ${r.origPath}` : `${r.abs}, ${r.tooltip}`;
}

function selectRange(rows: Row[], to: Row) {
    const [a, b] = [rows.findIndex((r) => r.key === anchorKey), rows.indexOf(to)].toSorted((x, y) => x - y);
    setSelected(new Set(rows.slice(Math.max(0, a), b + 1).map((r) => r.key)));
}

function activate(row: Row, pin: boolean) {
    if (row.kind === 'resource') void openChange(row.resource, { preview: !pin, preserveFocus: !pin });
    else toggleCollapsed(row.key);
}

/** Mouse selection like VS Code lists. Cmd toggles, Shift extends from the anchor, a plain click opens. */
function selectRow(rows: Row[], row: Row, event: MouseEvent) {
    if (event.metaKey || event.ctrlKey) {
        const next = new Set(selected());
        if (!next.delete(row.key)) next.add(row.key);
        setSelected(next);
        anchorKey = row.key;
    } else if (event.shiftKey && anchorKey) {
        selectRange(rows, row);
    } else {
        setSelected(new Set([row.key]));
        anchorKey = row.key;
        activate(row, false);
    }
    setFocusedKey(row.key);
}

function listKeyHandler(rows: () => Row[], reveal: (index: number) => void) {
    return (event: KeyboardEvent) => {
        const all = rows();
        const index = all.findIndex((r) => r.key === focusedKey());
        const row = all[index];
        const move = (to: number) => {
            const target = all[Math.max(0, Math.min(all.length - 1, to))];
            if (!target) return;
            setFocusedKey(target.key);
            if (event.shiftKey && anchorKey) selectRange(all, target);
            else {
                setSelected(new Set([target.key]));
                anchorKey = target.key;
            }
            reveal(all.indexOf(target));
        };
        const handlers: Record<string, () => void> = {
            ArrowDown: () => move(index + 1),
            ArrowUp: () => move(index - 1),
            Home: () => move(0),
            End: () => move(all.length - 1),
            Enter: () => row && activate(row, true),
            ' ': () => row && activate(row, false),
            ArrowLeft: () => row && row.kind !== 'resource' && setRowCollapsed(row.key, true),
            ArrowRight: () => row && row.kind !== 'resource' && setRowCollapsed(row.key, false),
        };
        if ((event.metaKey || event.ctrlKey) && event.key === 'a') setSelected(new Set(all.filter((r) => r.kind === 'resource').map((r) => r.key)));
        else if (handlers[event.key] && !event.metaKey && !event.ctrlKey && !event.altKey) handlers[event.key]();
        else return;
        event.preventDefault();
        event.stopPropagation();
    };
}

function onRowMenu(event: MouseEvent, row: Row, rows: Row[]) {
    if (!selected().has(row.key)) setSelected(new Set([row.key]));
    setFocusedKey(row.key);
    if (row.kind === 'resource') showResourceMenu(event, targetsFor(row, rows));
    else showGroupMenu(event, row, rows);
}

/** Rows of one repository, rendered only where the surrounding scroller shows them. */
export function ResourceList(props: { rows: Row[]; nested: boolean; scroller: () => HTMLElement | undefined; tick: () => number }) {
    let container!: HTMLDivElement;
    const indent = () => setting<number>('workbench.tree.indent');
    const offset = (scroller: HTMLElement) => container.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const range = createMemo(() => {
        props.tick();
        const total = props.rows.length;
        const scroller = props.scroller();
        if (!scroller || !container) return { start: 0, end: Math.min(total, 80) };
        const top = scroller.scrollTop - offset(scroller);
        return { start: Math.max(0, Math.floor(top / ROW_HEIGHT) - 10), end: Math.min(total, Math.ceil((top + scroller.clientHeight) / ROW_HEIGHT) + 10) };
    });
    const visible = createMemo(() => props.rows.slice(range().start, range().end));
    const reveal = (index: number) => {
        const scroller = props.scroller();
        if (!scroller) return;
        const top = offset(scroller) + index * ROW_HEIGHT;
        if (top < scroller.scrollTop) scroller.scrollTop = top;
        else if (top + ROW_HEIGHT > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + ROW_HEIGHT - scroller.clientHeight;
    };
    return (
        <div ref={container} class="scm-list list" role="tree" tabIndex={0} data-context="scmResourceFocus" style={{ height: `${props.rows.length * ROW_HEIGHT}px` }} onKeyDown={listKeyHandler(() => props.rows, reveal)}>
            <For each={visible()}>
                {(row, i) => (
                    <div
                        class="scm-row list-row"
                        classList={{ selected: selected().has(row.key), focused: focusedKey() === row.key, 'scm-group': row.kind === 'group' }}
                        style={{ top: `${(range().start + i()) * ROW_HEIGHT}px`, 'padding-left': `${(row.depth + (props.nested ? 1 : 0)) * indent() + 4}px` }}
                        title={rowTitle(row)}
                        onClick={(e) => selectRow(props.rows, row, e)}
                        onDblClick={() => row.kind === 'resource' && activate(row, true)}
                        onContextMenu={(e) => onRowMenu(e, row, props.rows)}
                    >
                        <RowContent row={row} rows={() => props.rows} />
                    </div>
                )}
            </For>
        </div>
    );
}
