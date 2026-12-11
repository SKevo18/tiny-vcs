import { type Accessor, type Component, createMemo, createRoot, createSignal, type JSX } from 'solid-js';
import { loadState, saveState } from '../lib/storage';
import { type Arrangeable, arrangeItems, createCustomization, groupOf, placeItem, releaseGroup, resetGroup, setItemHidden } from './customization';
import type { ToolbarAction } from './ui';

export interface SidebarView {
    id: string;
    title: string;
    /** Codicon name for the activity bar. */
    icon: string;
    order: number;
    /** What the container shows. A container with `hasViews` shows it above its views, like a welcome message. */
    component?: Component;
    /** The container shows the views registered into it with `registerView` and accepts views users move in. */
    hasViews?: boolean;
    badge?: Accessor<number | undefined>;
    /** Explains the badge. Appended to the activity bar tooltip while the badge shows. */
    badgeTooltip?: Accessor<string | undefined>;
    /** Actions shown in the view title bar. An accessor lets them change, like menu entries extensions contribute. */
    actions?: ToolbarAction[] | Accessor<ToolbarAction[]>;
    /** Command that focuses this view. Used for the activity tooltip keybinding. */
    command?: string;
    /** Where the container starts out, the primary side bar unless an extension contributed it to the secondary one. */
    location?: 'sidebar' | 'auxiliarybar';
}

export interface PanelView {
    id: string;
    title: string;
    order: number;
    component?: Component;
    hasViews?: boolean;
    /** Codicon shown when the user moves the view into a side bar. */
    icon?: string;
    badge?: Accessor<number | undefined>;
    badgeTooltip?: Accessor<string | undefined>;
    actions?: Accessor<ToolbarAction[]>;
}

/** A collapsible view inside a view container, like Outline in the Explorer. Its component renders one `ViewSection`. */
export interface ContainedView {
    id: string;
    title: string;
    order: number;
    /** Id of the container that shows the view, like `explorer`. */
    container: string;
    open?: boolean;
    /** Codicon shown when the user moves the view out into its own container. */
    icon?: string;
    component: () => JSX.Element;
}

/** A view container the user created. Views get into it by drag and drop, Move To or Add View. */
export interface CustomContainer {
    id: string;
    title: string;
    icon: string;
    /** Where the container was created. Moving it later goes through the arrangement like any container. */
    location: ViewLocation;
}

export type ViewLocation = 'sidebar' | 'auxiliarybar' | 'panel';

export const VIEW_LOCATIONS: readonly ViewLocation[] = ['sidebar', 'auxiliarybar', 'panel'];

export const LOCATION_LABELS: Record<ViewLocation, string> = {
    sidebar: 'Primary Side Bar',
    auxiliarybar: 'Secondary Side Bar',
    panel: 'Panel',
};

/**
 * What the primary side bar, the secondary side bar or the panel shows, whatever registered it. `group` is
 * the default location for side bar and panel views and the home container for a view moved out of it.
 */
export interface ViewContainer extends Arrangeable {
    title: string;
    icon: string;
    component?: Component;
    /** Shows the contained views the user left in it, below `component`. */
    hasViews: boolean;
    /** Created by the user with New View Container. */
    custom: boolean;
    badge?: Accessor<number | undefined>;
    badgeTooltip?: Accessor<string | undefined>;
    actions?: Accessor<ToolbarAction[]>;
    command?: string;
    /** Panel views stay mounted while their part is visible, so terminals keep running. */
    keepAlive: boolean;
}

const CUSTOM_KEY = 'workbench.viewContainers';

const [sidebarViews, setSidebarViews] = createSignal<SidebarView[]>([]);
const [panelViews, setPanelViews] = createSignal<PanelView[]>([]);
const [containedViews, setContainedViews] = createSignal<ContainedView[]>([]);
const [customContainers, setCustomContainers] = createSignal<CustomContainer[]>([]);
export { panelViews, sidebarViews };

/** Visibility, order and location of view containers and contained views. Persisted globally. */
export const viewCustomization = createCustomization('workbench.views');

export async function loadCustomContainers(): Promise<void> {
    setCustomContainers(await loadState<CustomContainer[]>(CUSTOM_KEY, []));
}

function saveCustomContainers(change: (list: CustomContainer[]) => CustomContainer[]): void {
    setCustomContainers(change);
    saveState(CUSTOM_KEY, customContainers());
}

function upsert<T extends { id: string; order: number }>(list: T[], item: T): T[] {
    return [...list.filter((v) => v.id !== item.id), item].toSorted((a, b) => a.order - b.order);
}

function remover<T extends { id: string }>(set: (change: (list: T[]) => T[]) => void, item: T): () => void {
    return () => set((list) => list.filter((v) => v !== item));
}

export function registerSidebarView(view: SidebarView): () => void {
    setSidebarViews((views) => upsert(views, view));
    return remover(setSidebarViews, view);
}

export function registerPanelView(view: PanelView): () => void {
    setPanelViews((views) => upsert(views, view));
    return remover(setPanelViews, view);
}

/** Adds a view to a container that renders `viewsIn(container)`, like the Explorer. */
export function registerView(view: ContainedView): () => void {
    setContainedViews((views) => upsert(views, view));
    return remover(setContainedViews, view);
}

const containerCache = new WeakMap<object, ViewContainer>();

function cached(source: object, build: () => ViewContainer): ViewContainer {
    let container = containerCache.get(source);
    if (!container) {
        container = build();
        containerCache.set(source, container);
    }
    return container;
}

function fromSidebar(view: SidebarView): ViewContainer {
    const actions = view.actions;
    return cached(view, () => ({
        ...view,
        group: view.location ?? 'sidebar',
        actions: typeof actions === 'function' ? actions : actions && (() => actions),
        hasViews: view.hasViews ?? false,
        custom: false,
        keepAlive: false,
    }));
}

function fromPanel(view: PanelView): ViewContainer {
    return cached(view, () => ({ ...view, icon: view.icon ?? 'window', group: 'panel', hasViews: view.hasViews ?? false, custom: false, keepAlive: true }));
}

function fromContained(view: ContainedView): ViewContainer {
    return cached(view, () => ({ id: view.id, title: view.title, order: view.order, icon: view.icon ?? 'list-flat', component: view.component, group: view.container, hasViews: false, custom: false, keepAlive: false }));
}

function fromCustom(container: CustomContainer, index: number): ViewContainer {
    return cached(container, () => ({ id: container.id, title: container.title, icon: container.icon, order: 1000 + index, group: container.location, hasViews: true, custom: true, keepAlive: false }));
}

export function isViewLocation(group: string): group is ViewLocation {
    return (VIEW_LOCATIONS as readonly string[]).includes(group);
}

const derived = createRoot(() => {
    const contained = createMemo(() => containedViews().map(fromContained));
    const all = createMemo(() => [...sidebarViews().map(fromSidebar), ...panelViews().map(fromPanel), ...customContainers().map(fromCustom), ...contained()]);
    const containers = createMemo(() => all().filter((c) => isViewLocation(groupOf(viewCustomization.state(), c))));
    return { contained, all, containers };
});

/** Every view container and contained view, wherever it is. */
export function allViews(): ViewContainer[] {
    return derived.all();
}

/** Every view container in a location, hidden ones included, in the user's order. */
export function containersIn(location: ViewLocation): ViewContainer[] {
    return arrangeItems(viewCustomization.state(), derived.containers(), location);
}

/** Contained views the user left in `container`, hidden ones included, in order. */
export function viewsIn(container: string): ContainedView[] {
    const ids = arrangeItems(viewCustomization.state(), derived.contained(), container).map((c) => c.id);
    const byId = new Map(containedViews().map((v) => [v.id, v]));
    return ids.flatMap((id) => byId.get(id) ?? []);
}

/** Contained views of `container` the user did not hide, in order. */
export function visibleViewsIn(container: string): ContainedView[] {
    return viewsIn(container).filter((v) => !viewCustomization.isHidden(v.id));
}

export function findContainer(id: string): ViewContainer | undefined {
    return derived.containers().find((c) => c.id === id);
}

export function findView(id: string): ViewContainer | undefined {
    return derived.all().find((c) => c.id === id);
}

/** True for a view registered with `registerView`, wherever it shows now. */
export function isContainedView(id: string): boolean {
    const view = findView(id);
    return view !== undefined && !isViewLocation(view.group);
}

/** True for a container that shows contained views, so views can move into it. */
export function hostsViews(id: string): boolean {
    const container = findContainer(id);
    return container !== undefined && isViewLocation(container.group) && container.hasViews;
}

/** Containers that accept views, wherever they are. */
export function viewHosts(): ViewContainer[] {
    return derived.containers().filter((c) => hostsViews(c.id));
}

/** The container a contained view shows in now, or undefined while it is a container of its own. */
export function containerOf(id: string): string | undefined {
    const view = findView(id);
    if (!view || isViewLocation(view.group)) return undefined;
    const group = groupOf(viewCustomization.state(), view);
    return isViewLocation(group) ? undefined : group;
}

/** Where a container or contained view shows, and the container to activate there. */
export function viewPlacement(id: string): { location: ViewLocation; container: string } | undefined {
    const item = findView(id);
    if (!item) return undefined;
    const group = groupOf(viewCustomization.state(), item);
    if (isViewLocation(group)) return { location: group, container: id };
    return viewPlacement(group);
}

export function viewLocationOf(container: ViewContainer): ViewLocation {
    const group = groupOf(viewCustomization.state(), container);
    return isViewLocation(group) ? group : 'sidebar';
}

/** True for a container that left its default location, or a contained view moved out of its container. */
export function isViewMoved(id: string): boolean {
    return id in viewCustomization.state().location;
}

/** Moves a container or contained view to a location, or into a container, before `before`. See `placeItem`. */
export function moveView(id: string, group: string, before?: string | null): void {
    viewCustomization.update((state) => placeItem(state, derived.all(), id, group, before));
}

export function setViewHidden(id: string, hidden: boolean): void {
    viewCustomization.update((state) => setItemHidden(state, id, hidden));
}

/** Shows every container of a location again in default order. */
export function resetLocation(location: ViewLocation): void {
    viewCustomization.update((state) => resetGroup(state, derived.containers(), location));
}

/** Shows every view of a container again in default order. Views moved in from elsewhere stay. */
export function resetContainerViews(container: string): void {
    viewCustomization.update((state) => resetGroup(state, derived.contained(), container));
}

export function resetViewLocations(): void {
    viewCustomization.update((state) => ({ ...state, location: {} }));
}

/** Creates an empty view container at the end of `location` and returns its id. */
export function createCustomContainer(title: string, icon: string, location: ViewLocation): string {
    const id = `workbench.view.custom.${crypto.randomUUID().slice(0, 8)}`;
    saveCustomContainers((list) => [...list, { id, title, icon, location }]);
    return id;
}

export function updateCustomContainer(id: string, patch: Partial<Pick<CustomContainer, 'title' | 'icon'>>): void {
    saveCustomContainers((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)));
}

/** Deletes a custom container. Its views go back to their home containers. */
export function removeCustomContainer(id: string): void {
    viewCustomization.update((state) => releaseGroup(state, derived.all(), id));
    saveCustomContainers((list) => list.filter((c) => c.id !== id));
}

/** Locations and containers a view can move to, for Move To menus. */
export function moveTargets(id: string): { group: string; label: string }[] {
    const item = findView(id);
    if (!item) return [];
    const targets = VIEW_LOCATIONS.map((location) => ({ group: location, label: LOCATION_LABELS[location] }));
    if (isViewLocation(item.group)) return targets;
    const home = { group: item.group, label: findContainer(item.group)?.title ?? item.group };
    const hosts = viewHosts()
        .filter((c) => c.id !== item.group)
        .map((c) => ({ group: c.id, label: c.title }));
    return [home, ...hosts, ...targets];
}
