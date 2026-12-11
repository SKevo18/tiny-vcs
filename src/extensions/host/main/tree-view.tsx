import { type Accessor, createEffect, createSignal, For, type JSX, on, onCleanup, onMount, Show } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { evaluateWhen, whenSignal } from '../../../lib/context';
import { executeCommand } from '../../../lib/commands';
import { hasSecondaryEntries, menuActions, menuItems } from '../../../lib/menus';
import { basename } from '../../../lib/paths';
import { call } from '../../../lib/rpc';
import { showContextMenu } from '../../../workbench/contextmenu';
import { Codicon, EmptyState, FileIcon, IconLabel, Toolbar, type ToolbarAction, ViewSection } from '../../../workbench/ui';
import type { TreeItemDto, TreeViewOptionsDto } from '../dto';
import { fireActivationEvent } from './activation';
import { runCommandDto } from './commands';
import type { HostConnection } from './connection';
import { decorationFor } from '../../../workbench/decorations';
import './tree-view.css';
import { TreeLabel, TreeTooltip, tooltipHandlers } from './tree-parts';

/** The view title, with the TreeView's `description` after it, like the dimmed text in VS Code's view header. */
function viewTitle(info: TreeInfo | undefined, fallback: string): string {
    const title = info?.title ?? fallback;
    return info?.description ? `${title} ${info.description}` : title;
}

interface TreeInfo {
    message?: string;
    title?: string;
    description?: string;
    badge?: number;
}

interface TreeRegistration {
    connection: HostConnection;
    options: TreeViewOptionsDto;
    info: Accessor<TreeInfo>;
    setInfo: (info: TreeInfo) => void;
    refresh: Accessor<{ handles: string[] | null; tick: number }>;
    setRefresh: (value: { handles: string[] | null; tick: number }) => void;
    reveal: Accessor<{ path: string[]; select: boolean; expand: boolean | number; tick: number } | undefined>;
    setReveal: (value: { path: string[]; select: boolean; expand: boolean | number; tick: number }) => void;
}

const [trees, setTrees] = createSignal<ReadonlyMap<string, TreeRegistration>>(new Map());

function registerTree(connection: HostConnection, viewId: string, options: TreeViewOptionsDto) {
    const [info, setInfo] = createSignal<TreeInfo>({});
    const [refresh, setRefresh] = createSignal<{ handles: string[] | null; tick: number }>({ handles: null, tick: 0 });
    const [reveal, setReveal] = createSignal<{ path: string[]; select: boolean; expand: boolean | number; tick: number } | undefined>();
    setTrees((map) => new Map(map).set(viewId, { connection, options, info, setInfo, refresh, setRefresh, reveal, setReveal }));
}

export function installTrees(connection: HostConnection): void {
    connection.rpc.handle('$registerTreeView', (viewId: string, options: TreeViewOptionsDto) => registerTree(connection, viewId, options));
    connection.rpc.handle('$treeRefresh', (viewId: string, handles: string[] | null) => {
        const tree = trees().get(viewId);
        tree?.setRefresh({ handles, tick: tree.refresh().tick + 1 });
    });
    connection.rpc.handle('$treeSetInfo', (viewId: string, info: TreeInfo) => trees().get(viewId)?.setInfo(info));
    connection.rpc.handle('$treeReveal', (viewId: string, path: string[], options: { select: boolean; expand: boolean | number }) => {
        const tree = trees().get(viewId);
        tree?.setReveal({ path, ...options, tick: (tree.reveal()?.tick ?? 0) + 1 });
    });
    connection.rpc.handle('$treeDispose', (viewId: string) => {
        if (trees().get(viewId)?.connection !== connection) return;
        setTrees((map) => {
            const next = new Map(map);
            next.delete(viewId);
            return next;
        });
    });
    connection.onDispose(() => dropTrees((tree) => tree.connection === connection));
}

function dropTrees(matches: (tree: TreeRegistration) => boolean) {
    setTrees((map) => new Map([...map].filter(([, tree]) => !matches(tree))));
}

const iconCache = new Map<string, Accessor<string | undefined>>();

/** Loads an extension's icon file as a data URL, because the webview cannot read files directly. Web and data URLs load as they are. */
function iconUrl(path: string): Accessor<string | undefined> {
    if (/^(https?|data):/.test(path)) return () => path;
    let cached = iconCache.get(path);
    if (!cached) {
        const [url, setUrl] = createSignal<string | undefined>();
        const mime = path.endsWith('.svg') ? 'image/svg+xml' : path.endsWith('.png') ? 'image/png' : 'image/*';
        void call<string>('fs.readBinary', { path })
            .then((data) => setUrl(`data:${mime};base64,${data}`))
            .catch((err: unknown) => console.debug(`cannot load icon ${path}`, err));
        cached = url;
        iconCache.set(path, cached);
    }
    return cached;
}

/** An icon from a contribution or a TreeItem, a `$(codicon)` or a file in the extension. */
export function ExtensionIcon(props: { icon: TreeItemDto['icon'] }) {
    const dark = () => !document.body.classList.contains('vs');
    return (
        <Show when={props.icon}>
            {(icon) => {
                const value = icon();
                if ('codicon' in value) return <Codicon name={value.codicon} style={{ color: value.color ? `var(--vscode-${value.color.replaceAll('.', '-')})` : undefined }} />;
                const url = iconUrl(dark() ? value.dark : value.light);
                return <img class="ext-tree-icon" src={url()} alt="" />;
            }}
        </Show>
    );
}

interface Node {
    item: TreeItemDto;
    parent?: string;
    children?: string[];
    expanded: boolean;
}

interface Row {
    handle: string;
    depth: number;
}

function createTreeModel(viewId: string, tree: Accessor<TreeRegistration | undefined>) {
    const [nodes, setNodes] = createStore<Record<string, Node>>({});
    const [roots, setRoots] = createSignal<string[] | undefined>();
    const [selected, setSelected] = createSignal<string | undefined>();

    const load = async (parent: string | undefined): Promise<void> => {
        const connection = tree()?.connection;
        if (!connection) return;
        const items = await connection.rpc.request<TreeItemDto[]>('$treeChildren', viewId, parent ?? null);
        setNodes(
            produce((state) => {
                for (const item of items) state[item.handle] = { item, parent, children: state[item.handle]?.children, expanded: state[item.handle]?.expanded ?? item.collapsibleState === 2 };
                if (parent && state[parent]) state[parent].children = items.map((i) => i.handle);
            }),
        );
        if (!parent) setRoots(items.map((i) => i.handle));
        await Promise.all(items.filter((i) => nodes[i.handle]?.expanded && i.collapsibleState !== 0).map((i) => load(i.handle)));
    };

    const setExpanded = (handle: string, expanded: boolean) => {
        setNodes(handle, 'expanded', expanded);
        tree()?.connection.rpc.notify('$treeExpansion', viewId, handle, expanded);
        if (expanded) void load(handle);
    };

    const rows = (): Row[] => {
        const out: Row[] = [];
        const walk = (handles: string[] | undefined, depth: number) => {
            for (const handle of handles ?? []) {
                const node = nodes[handle];
                if (!node) continue;
                out.push({ handle, depth });
                if (node.expanded && node.item.collapsibleState !== 0) walk(node.children, depth + 1);
            }
        };
        walk(roots(), 0);
        return out;
    };

    const select = (handle: string) => {
        setSelected(handle);
        tree()?.connection.rpc.notify('$treeSelection', viewId, [handle]);
    };

    const collapseAll = () => setNodes(produce((state) => Object.values(state).forEach((n) => (n.expanded = false))));

    return { nodes, roots, rows, load, setExpanded, select, selected, collapseAll };
}

type TreeModel = ReturnType<typeof createTreeModel>;

/** A row's icon, the TreeItem's own or the file icon of its resource. */
function RowIcon(props: { item: TreeItemDto }) {
    return (
        <Show when={props.item.icon} fallback={<Show when={props.item.resourcePath}>{(path) => (props.item.collapsibleState === 0 ? <FileIcon name={basename(path())} /> : <Codicon name="folder" />)}</Show>}>
            <ExtensionIcon icon={props.item.icon} />
        </Show>
    );
}

function TreeRow(props: { viewId: string; row: Row; model: TreeModel; tree: TreeRegistration }) {
    const node = () => props.model.nodes[props.row.handle];
    const context = () => ({ view: props.viewId, viewItem: node()?.item.contextValue ?? '' });
    const args = () => [{ $treeItem: { viewId: props.viewId, handle: props.row.handle } }];
    const inline = () => menuActions('view/item/context', context(), 'inline', args());
    const toggle = () => {
        const current = node();
        if (current && current.item.collapsibleState !== 0) props.model.setExpanded(props.row.handle, !current.expanded);
    };
    const click = () => {
        props.model.select(props.row.handle);
        const command = node()?.item.command;
        if (command) void runCommandDto(props.tree.connection, command);
        else toggle();
    };
    const decoration = () => {
        const path = node()?.item.resourcePath;
        return path ? decorationFor(path, node()?.item.collapsibleState !== 0) : undefined;
    };
    const hoverHandlers = tooltipHandlers(() => props.tree.connection, props.viewId, () => node()?.item as TreeItemDto);
    const title = (item: TreeItemDto) => {
        if (typeof item.tooltip === 'string') return item.tooltip;
        return item.tooltip || item.resolveTooltip ? undefined : (decoration()?.tooltip ?? item.label);
    };
    return (
        <Show when={node()}>
            {(current) => (
                <div
                    class="tree-row ext-tree-row"
                    classList={{ selected: props.model.selected() === props.row.handle }}
                    style={{ 'padding-left': `${props.row.depth * 8 + 4}px` }}
                    role={(current().item.accessibilityRole ?? 'treeitem') as JSX.HTMLAttributes<HTMLDivElement>['role']}
                    aria-label={current().item.accessibilityLabel ?? current().item.label}
                    title={title(current().item)}
                    onClick={click}
                    onMouseEnter={hoverHandlers.onMouseEnter}
                    onMouseLeave={hoverHandlers.onMouseLeave}
                    onContextMenu={(event) => {
                        props.model.select(props.row.handle);
                        const items = menuItems('view/item/context', context(), args());
                        if (items.length) showContextMenu(event, items);
                    }}
                >
                    <span
                        class="twistie"
                        onClick={(event) => {
                            event.stopPropagation();
                            toggle();
                        }}
                    >
                        <Show when={current().item.collapsibleState !== 0}>
                            <Codicon name={current().expanded ? 'chevron-down' : 'chevron-right'} />
                        </Show>
                    </span>
                    <Show when={current().item.checked !== undefined}>
                        <input
                            type="checkbox"
                            title={current().item.checkboxTooltip}
                            checked={current().item.checked}
                            onClick={(event) => event.stopPropagation()}
                            onChange={(event) => props.tree.connection.rpc.notify('$treeCheckbox', props.viewId, props.row.handle, event.currentTarget.checked)}
                        />
                    </Show>
                    <RowIcon item={current().item} />
                    <span class="tree-label">
                        <TreeLabel item={current().item} color={decoration()?.color} />
                        <Show when={current().item.description}>{(description) => <span class="ext-tree-description"><IconLabel text={description()} /></span>}</Show>
                    </span>
                    <Show when={inline().length}>
                        <Toolbar class="ext-tree-inline" actions={inline()} />
                    </Show>
                    <Show when={decoration()?.badge}>{(badge) => <span class="ext-tree-badge" style={{ color: decoration()?.color }}>{badge()}</span>}</Show>
                </div>
            )}
        </Show>
    );
}

function titleActions(viewId: string, tree: TreeRegistration | undefined, model: TreeModel): ToolbarAction[] {
    const context = { view: viewId };
    const actions = [...menuActions('view/title', context, 'navigation')];
    if (hasSecondaryEntries('view/title', context)) actions.push({ icon: 'ellipsis', title: 'More Actions...', run: (event) => showContextMenu(event, menuItems('view/title', context, [], true)) });
    if (tree?.options.showCollapseAll) actions.push({ icon: 'collapse-all', title: 'Collapse All', run: () => model.collapseAll() });
    return actions;
}

/** A tree view an extension contributed and fills through `createTreeView` or `registerTreeDataProvider`. */
export function ExtensionTreeView(props: { viewId: string; title: string; when?: string; welcome?: { contents: string; when?: string }[] }) {
    const tree = () => trees().get(props.viewId);
    const model = createTreeModel(props.viewId, tree);
    const visible = whenSignal(props.when);
    onMount(() => void fireActivationEvent(`onView:${props.viewId}`));
    createEffect(
        on(
            () => [tree(), tree()?.refresh().tick] as const,
            ([current]) => {
                if (!current) return;
                current.connection.rpc.notify('$treeVisibility', props.viewId, true);
                void model.load(undefined);
            },
        ),
    );
    createEffect(
        on(
            () => tree()?.reveal(),
            async (reveal) => {
                if (!reveal) return;
                for (const handle of reveal.path.slice(0, -1)) {
                    if (!model.nodes[handle]?.expanded) model.setExpanded(handle, true);
                    await model.load(handle);
                }
                const last = reveal.path.at(-1);
                if (last && reveal.select) model.select(last);
                if (last && reveal.expand) model.setExpanded(last, true);
            },
        ),
    );
    onCleanup(() => tree()?.connection.rpc.notify('$treeVisibility', props.viewId, false));
    return (
        <Show when={visible()}>
            <ViewSection id={`ext.${props.viewId}`} title={viewTitle(tree()?.info(), props.title)} badge={tree()?.info().badge} actions={titleActions(props.viewId, tree(), model)} grow>
                <TreeTooltip />
                <div class="file-tree ext-tree" role="tree" tabIndex={0}>
                    <Show when={tree()?.info().message}>
                        <div class="ext-tree-message">
                            <IconLabel text={tree()?.info().message ?? ''} />
                        </div>
                    </Show>
                    <For each={model.rows()}>{(row) => <TreeRow viewId={props.viewId} row={row} model={model} tree={tree() as TreeRegistration} />}</For>
                    <Show when={model.roots()?.length === 0 || !tree()}>
                        <Welcome viewId={props.viewId} welcome={props.welcome} registered={tree() !== undefined} />
                    </Show>
                </div>
            </ViewSection>
        </Show>
    );
}

const LINK = /\[([^\]]+)\]\(command:([^)\s]+)\)/;

/** `viewsWelcome` content, lines of text where a line that is only a command link becomes a button. */
function Welcome(props: { viewId: string; welcome?: { contents: string; when?: string }[]; registered: boolean }) {
    const entries = () => (props.welcome ?? []).filter((w) => evaluateWhen(w.when));
    return (
        <Show when={entries().length} fallback={<Show when={!props.registered}><EmptyState>Waiting for the extension to provide this view...</EmptyState></Show>}>
            <div class="ext-tree-welcome">
                <For each={entries().flatMap((w) => w.contents.split('\n'))}>
                    {(line) => {
                        const link = LINK.exec(line.trim());
                        if (link && line.trim() === link[0]) {
                            return (
                                <button type="button" class="button ext-welcome-button" onClick={() => void executeCommand(link[2])}>
                                    {link[1]}
                                </button>
                            );
                        }
                        return (
                            <p>
                                <IconLabel text={line.replaceAll(new RegExp(LINK.source, 'g'), '$1')} />
                            </p>
                        );
                    }}
                </For>
            </div>
        </Show>
    );
}
