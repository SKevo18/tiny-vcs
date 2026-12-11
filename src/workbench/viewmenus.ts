import { activeViewIn, layout, type PanelPosition, panelPosition, setLayout, setLocationVisible, setPanelPosition, setSidebarPosition, showView, sidebarOnRight } from './layout';
import type { MenuItem } from './contextmenu';
import { addViewPicker, changeViewContainerIcon, newViewContainer, removeViewContainer, renameViewContainer } from './viewcontainers';
import {
    containerOf,
    containersIn,
    findView,
    hostsViews,
    isViewLocation,
    isViewMoved,
    LOCATION_LABELS,
    moveTargets,
    moveView,
    resetContainerViews,
    resetLocation,
    setViewHidden,
    type ViewContainer,
    type ViewLocation,
    viewCustomization,
    viewLocationOf,
    viewPlacement,
    viewsIn,
} from './views';

/** Moves a view and shows it in its new place, like dropping it there. `before` works as in `placeItem`. */
export function moveViewTo(id: string, group: string, before?: string | null): void {
    const from = findLocation(id);
    moveView(id, group, before);
    if (from && from !== group && activeViewIn(from) === id) {
        const next = containersIn(from).find((c) => !viewCustomization.isHidden(c.id));
        if (next) showView(next.id);
        else setLocationVisible(from, false);
    }
    if (from !== group || !isViewLocation(group)) showView(id);
}

function findLocation(id: string): ViewLocation | undefined {
    for (const location of ['sidebar', 'auxiliarybar', 'panel'] as const) if (containersIn(location).some((c) => c.id === id)) return location;
    return undefined;
}

/** Hides a container from its activity bar or tab strip. A hidden active container gives way to the next one. */
function hideContainer(location: ViewLocation, id: string) {
    setViewHidden(id, true);
    if (activeViewIn(location) !== id) return;
    const next = containersIn(location).find((c) => !viewCustomization.isHidden(c.id));
    if (next) showView(next.id);
}

function moveToItem(id: string, current: string | undefined): MenuItem {
    return { label: 'Move To', submenu: moveTargets(id).filter((t) => t.group !== current).map((t) => ({ label: t.label, run: () => moveViewTo(id, t.group) })) };
}

function resetLocationItems(id: string): MenuItem[] {
    const view = findView(id);
    return view && isViewMoved(id) ? [{ label: 'Reset Location', run: () => moveViewTo(id, view.group) }] : [];
}

/** Items that hide or move one container, and rename or remove it when the user created it. */
function containerItems(location: ViewLocation, container: ViewContainer): MenuItem[] {
    const visibleCount = containersIn(location).filter((c) => !viewCustomization.isHidden(c.id)).length;
    const custom: MenuItem[] = container.custom
        ? [
              { separator: true },
              { label: 'Rename...', run: () => void renameViewContainer(container.id) },
              { label: 'Change Icon...', run: () => void changeViewContainerIcon(container.id) },
              { label: 'Remove', run: () => removeViewContainer(container.id) },
          ]
        : [];
    return [
        { label: `Hide '${container.title}'`, disabled: visibleCount <= 1, run: () => hideContainer(location, container.id) },
        moveToItem(container.id, viewLocationOf(container)),
        ...resetLocationItems(container.id),
        ...custom,
    ];
}

/** Checkbox list of every container in a location, with Reset. */
function visibilityItems(location: ViewLocation): MenuItem[] {
    const all = containersIn(location);
    const visible = all.filter((c) => !viewCustomization.isHidden(c.id));
    return [
        ...all.map((c) => {
            const hidden = viewCustomization.isHidden(c.id);
            return {
                label: c.title,
                checked: !hidden,
                disabled: !hidden && visible.length <= 1,
                run: () => (hidden ? setViewHidden(c.id, false) : hideContainer(location, c.id)),
            };
        }),
        { separator: true },
        { label: 'Reset Order and Visibility', run: () => resetLocation(location) },
    ];
}

/** Checkbox list of the views in a container, checked for the shown ones. */
function viewToggleItems(container: string): MenuItem[] {
    return viewsIn(container).map((view) => {
        const hidden = viewCustomization.isHidden(view.id);
        return { label: view.title, checked: !hidden, run: () => setViewHidden(view.id, !hidden) };
    });
}

/** Add View, the views of a container to show or hide, and Reset, for containers that show views. */
function containerViewItems(container: string): MenuItem[] {
    if (!hostsViews(container)) return [];
    return [
        { label: 'Add View...', run: () => void addViewPicker(container) },
        { separator: true },
        ...viewToggleItems(container),
        { separator: true },
        { label: 'Reset Views', run: () => resetContainerViews(container) },
        { separator: true },
    ];
}

/** Context menu of an activity bar or panel tab strip, for the item under the mouse when there is one. */
export function stripMenu(location: ViewLocation, container: ViewContainer | undefined): MenuItem[] {
    return [
        ...(container ? [...containerItems(location, container), { separator: true }] : []),
        ...visibilityItems(location),
        { separator: true },
        { label: 'New View Container...', run: () => void newViewContainer(location) },
    ];
}

/**
 * Context menu of a contained view's section header. Inside a container it hides the view, lists the
 * container's views and moves the view. On its own it only moves.
 */
export function containedViewMenu(id: string): MenuItem[] {
    const container = containerOf(id);
    if (container === undefined) return [moveToItem(id, viewPlacement(id)?.location), ...resetLocationItems(id)];
    const view = findView(id);
    return [
        { label: `Hide '${view?.title ?? id}'`, run: () => setViewHidden(id, true) },
        { separator: true },
        ...viewToggleItems(container),
        { separator: true },
        moveToItem(id, container),
        ...resetLocationItems(id),
        { label: 'Reset Views', run: () => resetContainerViews(container) },
    ];
}

/** Context menu of a side bar title. */
export function sideBarTitleMenu(location: 'sidebar' | 'auxiliarybar', container: ViewContainer | undefined): MenuItem[] {
    const primary = location === 'sidebar';
    const right = sidebarOnRight();
    return [
        ...(container ? [...containerViewItems(container.id), ...containerItems(location, container), { separator: true }] : []),
        { label: primary ? `Move Primary Side Bar ${right ? 'Left' : 'Right'}` : `Move Secondary Side Bar ${right ? 'Right' : 'Left'}`, run: () => setSidebarPosition(right ? 'left' : 'right') },
        { label: `Hide ${LOCATION_LABELS[location]}`, run: () => setLocationVisible(location, false) },
    ];
}

const POSITIONS: { position: PanelPosition; label: string }[] = [
    { position: 'top', label: 'Top' },
    { position: 'left', label: 'Left' },
    { position: 'right', label: 'Right' },
    { position: 'bottom', label: 'Bottom' },
];

/** Context menu of the panel title. */
export function panelMenu(container: ViewContainer | undefined): MenuItem[] {
    return [
        ...(container ? containerViewItems(container.id) : []),
        ...stripMenu('panel', container),
        { separator: true },
        { label: 'Panel Position', submenu: POSITIONS.map(({ position, label }) => ({ label, checked: panelPosition() === position, run: () => setPanelPosition(position) })) },
        { label: layout().panelMaximized ? 'Restore Panel Size' : 'Maximize Panel Size', run: () => setLayout({ panelMaximized: !layout().panelMaximized }) },
        { label: 'Hide Panel', run: () => setLayout({ panelVisible: false }) },
    ];
}
