import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { keybindingFor } from '../lib/keybindings';
import { showContextMenu } from './contextmenu';
import { activeViewIn, layout, setLayout, showView } from './layout';
import { type SectionDrop, SectionGroupProvider, type SectionView, SectionViewProvider, storedTopHeight, storeTopHeight } from './sectiongroup';
import { Sash } from './Sash';
import { OverflowStrip } from './strip';
import { Button, Codicon, EmptyState, Toolbar } from './ui';
import { draggedView, droppedView, hasViewData } from './viewdrag';
import { addViewPicker } from './viewcontainers';
import { containedViewMenu, moveViewTo, panelMenu, sideBarTitleMenu, stripMenu } from './viewmenus';
import { containersIn, hostsViews, isContainedView, isViewLocation, setViewHidden, type ViewContainer, type ViewLocation, viewCustomization, viewsIn, visibleViewsIn } from './views';

/** Containers of a location and the one it shows. Hidden containers stay out of the strip unless active. */
function useLocation(location: () => ViewLocation) {
    const all = createMemo(() => containersIn(location()));
    const active = createMemo(() => {
        const list = all();
        const id = activeViewIn(location());
        return list.find((c) => c.id === id) ?? list.find((c) => !viewCustomization.isHidden(c.id));
    });
    const strip = createMemo(() => all().filter((c) => !viewCustomization.isHidden(c.id) || c.id === active()?.id));
    return { all, active, strip };
}

/** True while a contained view is dragged that `container` can take. */
function canTakeDraggedView(container: string | undefined): boolean {
    const dragged = draggedView();
    return container !== undefined && dragged !== undefined && dragged !== container && isContainedView(dragged) && hostsViews(container);
}

/**
 * Lets a part accept views dropped anywhere on it. A contained view goes to the end of the container the
 * part shows when that container takes views, anything else to the end of the location.
 */
function useDropZone(location: () => ViewLocation, active: () => ViewContainer | undefined) {
    const [over, setOver] = createSignal(false);
    const handlers: JSX.HTMLAttributes<HTMLDivElement> = {
        onDragOver: (e) => {
            if (!hasViewData(e)) return;
            e.preventDefault();
            setOver(true);
        },
        onDragLeave: (e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        },
        onDrop: (e) => {
            setOver(false);
            const id = droppedView(e);
            if (!id) return;
            e.preventDefault();
            const container = active()?.id;
            moveViewTo(id, container !== undefined && canTakeDraggedView(container) ? container : location());
        },
    };
    return { over, handlers };
}

function badgeText(count: number): string {
    return count > 99 ? '99+' : String(count);
}

/** Title of an activity bar item or panel tab, with the badge explanation while the badge shows. */
function itemTitle(view: ViewContainer): string {
    const keys = view.command ? keybindingFor(view.command) : undefined;
    const base = `${view.title}${keys ? ` (${keys})` : ''}`;
    const tip = view.badge?.() ? view.badgeTooltip?.() : undefined;
    return tip ? `${base} - ${tip}` : base;
}

/** Space between the top area of a container and its first section. */
const TOP_GAP = 8;

/**
 * Drop handling between the sections of a container. A view dropped on a section lands before or after it,
 * and one dropped on the container's top area lands before the first section.
 */
function createSectionDrop(container: () => string) {
    const [target, setTarget] = createSignal<{ id: string; side: SectionDrop }>();
    const accept = (event: DragEvent) => {
        if (!hasViewData(event) || !canTakeDraggedView(container())) return false;
        event.preventDefault();
        event.stopPropagation();
        return true;
    };
    const finish = (event: DragEvent, id: string) => {
        const dropped = droppedView(event);
        const current = target();
        setTarget(undefined);
        if (!dropped || current?.id !== id) return;
        event.preventDefault();
        event.stopPropagation();
        const ids = visibleViewsIn(container()).map((v) => v.id);
        moveViewTo(dropped, container(), current.side === 'before' ? id : (ids[ids.indexOf(id) + 1] ?? null));
    };
    const first = () => visibleViewsIn(container())[0]?.id;
    return {
        forView: (id: string): SectionView['drop'] => ({
            indicator: () => (target()?.id === id ? target()?.side : undefined),
            over(event, section) {
                if (!accept(event)) return;
                const rect = section.getBoundingClientRect();
                setTarget({ id, side: event.clientY < rect.top + rect.height / 2 ? 'before' : 'after' });
            },
            leave(event, section) {
                if (!section.contains(event.relatedTarget as Node | null) && target()?.id === id) setTarget(undefined);
            },
            drop: (event) => finish(event, id),
        }),
        top: {
            onDragOver(event: DragEvent) {
                const id = first();
                if (id !== undefined && accept(event)) setTarget({ id, side: 'before' });
            },
            onDragLeave(event: DragEvent) {
                const area = event.currentTarget as HTMLElement;
                if (!area.contains(event.relatedTarget as Node | null) && target()?.id === first() && target()?.side === 'before') setTarget(undefined);
            },
            onDrop(event: DragEvent) {
                const id = first();
                if (id !== undefined) finish(event, id);
            },
        },
    };
}

type SectionDrops = ReturnType<typeof createSectionDrop>;

/** The views the user left in `container` and did not hide, each with the view menu and drop handling on its section. */
function ContainedViews(props: { container: string; drops: SectionDrops }) {
    return (
        <For each={visibleViewsIn(props.container)}>
            {(view) => (
                <SectionViewProvider view={{ id: view.id, menu: (event) => showContextMenu(event, containedViewMenu(view.id)), drop: props.drops.forView(view.id) }}>
                    <Dynamic component={view.component} />
                </SectionViewProvider>
            )}
        </For>
    );
}

/**
 * What a container shows above its sections, like the GitHub account or the Run and Debug configuration bar.
 * The sash below it grows the area, never below the content's own height plus a small gap, and the height
 * persists per container. Views dropped on the area go before the first section.
 */
function TopArea(props: { view: ViewContainer; drops: SectionDrops; onContent: (content: HTMLElement) => void }) {
    const [filled, setFilled] = createSignal(false);
    let content!: HTMLDivElement;
    onMount(() => {
        const observer = new ResizeObserver(() => setFilled(content.offsetHeight > 0));
        observer.observe(content);
        onCleanup(() => observer.disconnect());
        props.onContent(content);
    });
    const natural = () => content.offsetHeight + TOP_GAP;
    const height = () => storedTopHeight(props.view.id);
    let start = 0;
    return (
        <div class="view-container-top" classList={{ filled: filled() }} style={{ 'min-height': filled() && height() ? `${height()}px` : undefined }} {...props.drops.top}>
            <div ref={content} class="view-container-top-content">
                <Dynamic component={props.view.component} />
            </div>
            <Show when={filled()}>
                <Sash
                    orientation="horizontal"
                    class="view-container-top-sash"
                    onStart={() => (start = Math.max(height() ?? 0, natural()))}
                    onDrag={(delta) => storeTopHeight(props.view.id, Math.round(Math.max(natural(), start + delta)))}
                    onReset={() => storeTopHeight(props.view.id, undefined)}
                />
            </Show>
        </div>
    );
}

/** Shown in a container that takes views while nothing in it shows, with a way to get views back. */
function NoViews(props: { container: string }) {
    const views = () => viewsIn(props.container);
    const hidden = () => views().filter((v) => viewCustomization.isHidden(v.id));
    const message = () => {
        if (views().length === 0) return 'This view container is empty. Drag a view here or add one.';
        return hidden().length > 0 ? 'The views of this container are hidden.' : 'The views of this container have nothing to show right now.';
    };
    return (
        <div class="empty-state no-views">
            <p>{message()}</p>
            <Show when={hidden().length > 0}>
                <Button onClick={() => hidden().forEach((v) => setViewHidden(v.id, false))}>Show All Views</Button>
                <p />
            </Show>
            <Button secondary={hidden().length > 0} icon="add" onClick={() => void addViewPicker(props.container)}>
                Add View...
            </Button>
        </div>
    );
}

/**
 * A container that takes views. Views can render nothing, like extension views whose `when` clause is false or
 * Git sections without a repository, so the empty state follows what is on screen rather than the view list.
 * It shows while neither a section nor a message of the container's own component is there.
 */
function ViewsBody(props: { view: ViewContainer }) {
    const [empty, setEmpty] = createSignal(false);
    const drops = createSectionDrop(() => props.view.id);
    let element!: HTMLDivElement;
    let content: HTMLElement | undefined;
    const update = () => setEmpty(!element.querySelector(':scope > .view-section') && !content?.querySelector(':scope > .empty-state'));
    const observer = new MutationObserver(update);
    onMount(() => {
        observer.observe(element, { childList: true });
        update();
    });
    onCleanup(() => observer.disconnect());
    return (
        <div ref={element} class="view-container">
            <TopArea
                view={props.view}
                drops={drops}
                onContent={(node) => {
                    content = node;
                    observer.observe(node, { childList: true });
                }}
            />
            <ContainedViews container={props.view.id} drops={drops} />
            <Show when={empty()}>
                <NoViews container={props.view.id} />
            </Show>
        </div>
    );
}

function ContainerBody(props: { view: ViewContainer }) {
    const own = () => !isViewLocation(props.view.group);
    return (
        <SectionGroupProvider id={props.view.id}>
            <Show
                when={own()}
                fallback={
                    <Show when={props.view.hasViews} fallback={<Dynamic component={props.view.component} />}>
                        <ViewsBody view={props.view} />
                    </Show>
                }
            >
                <SectionViewProvider view={{ id: props.view.id, menu: (event) => showContextMenu(event, containedViewMenu(props.view.id)) }}>
                    <Dynamic component={props.view.component} />
                </SectionViewProvider>
            </Show>
        </SectionGroupProvider>
    );
}

/** The primary or secondary side bar. Its activity bar sits on top of the active container. */
export function SideBarPart(props: { location: 'sidebar' | 'auxiliarybar' }) {
    const { active, strip } = useLocation(() => props.location);
    const drop = useDropZone(() => props.location, active);
    return (
        <div class="sidebar" classList={{ 'drop-target': drop.over() }} data-context={props.location === 'sidebar' ? 'sideBarFocus' : 'auxiliaryBarFocus'} {...drop.handlers}>
            <OverflowStrip
                class="activitybar-top"
                items={strip()}
                active={active()?.id}
                moreTitle="Additional Views"
                label={(view) => view.title}
                onActivate={(view) => showView(view.id)}
                canDropInto={(view) => canTakeDraggedView(view.id)}
                onDropView={(id, before) => moveViewTo(id, props.location, before ?? null)}
                onDropInto={(id, view) => moveViewTo(id, view.id)}
                onContextMenu={(event, view) => showContextMenu(event, stripMenu(props.location, view))}
            >
                {(view) => (
                    <button
                        type="button"
                        class="activity-item"
                        classList={{ active: active()?.id === view.id }}
                        title={itemTitle(view)}
                        onClick={() => showView(view.id, true)}
                    >
                        <Codicon name={view.icon} />
                        <Show when={view.badge?.()}>{(count) => <span class="activity-badge">{badgeText(count())}</span>}</Show>
                    </button>
                )}
            </OverflowStrip>
            <Show when={active()} keyed fallback={<EmptyState>Drag a view here to display.</EmptyState>}>
                {(view) => (
                    <>
                        <div class="sidebar-title" onContextMenu={(e) => showContextMenu(e, sideBarTitleMenu(props.location, view))}>
                            <span class="sidebar-title-text">{view.title}</span>
                            <Toolbar
                                actions={[
                                    ...(view.actions?.() ?? []),
                                    { icon: 'ellipsis', title: 'Views and More Actions...', run: (e) => showContextMenu(e, sideBarTitleMenu(props.location, view)) },
                                ]}
                            />
                        </div>
                        <div class="sidebar-content">
                            <ContainerBody view={view} />
                        </div>
                    </>
                )}
            </Show>
        </div>
    );
}

function PanelTabs(props: { strip: ViewContainer[]; active: ViewContainer | undefined }) {
    return (
        <OverflowStrip
            class="panel-tabs"
            items={props.strip}
            active={props.active?.id}
            moreTitle="More Views"
            label={(view) => view.title}
            onActivate={(view) => showView(view.id)}
            canDropInto={(view) => canTakeDraggedView(view.id)}
            onDropView={(id, before) => moveViewTo(id, 'panel', before ?? null)}
            onDropInto={(id, view) => moveViewTo(id, view.id)}
            onContextMenu={(event, view) => showContextMenu(event, panelMenu(view))}
        >
            {(view) => (
                <button type="button" class="panel-tab" classList={{ active: props.active?.id === view.id }} title={itemTitle(view)} onClick={() => showView(view.id)}>
                    {view.title}
                    <Show when={view.badge?.()}>{(count) => <span class="badge">{count()}</span>}</Show>
                </button>
            )}
        </OverflowStrip>
    );
}

/** The panel. Views registered as panel views stay mounted while it is open, so terminals keep their state. */
export function PanelPart() {
    const { all, active, strip } = useLocation(() => 'panel');
    const drop = useDropZone(() => 'panel', active);
    return (
        <div class="panel" classList={{ 'drop-target': drop.over() }} data-context="panelFocus" {...drop.handlers}>
            <div class="panel-header" onContextMenu={(e) => showContextMenu(e, panelMenu(undefined))}>
                <PanelTabs strip={strip()} active={active()} />
                <div class="panel-actions">
                    <Show when={active()?.actions?.()}>{(actions) => <Toolbar actions={actions()} />}</Show>
                    <Toolbar
                        actions={[
                            { icon: 'ellipsis', title: 'Views and More Actions...', run: (e) => showContextMenu(e, panelMenu(active())) },
                            { icon: layout().panelMaximized ? 'chevron-down' : 'chevron-up', title: layout().panelMaximized ? 'Restore Panel Size' : 'Maximize Panel Size', run: () => setLayout({ panelMaximized: !layout().panelMaximized }) },
                            { icon: 'close', title: 'Hide Panel', run: () => setLayout({ panelVisible: false }) },
                        ]}
                    />
                </div>
            </div>
            <div class="panel-content">
                <Show when={all().length === 0}>
                    <EmptyState>Drag a view here to display.</EmptyState>
                </Show>
                <For each={all()}>
                    {(view) => (
                        <Show when={view.keepAlive || active()?.id === view.id}>
                            <div class="panel-view" style={{ display: active()?.id === view.id ? 'flex' : 'none' }}>
                                <ContainerBody view={view} />
                            </div>
                        </Show>
                    )}
                </For>
            </div>
        </div>
    );
}
