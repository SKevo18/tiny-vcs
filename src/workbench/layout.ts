import { batch, createSignal } from 'solid-js';
import { setting, updateSetting } from '../lib/settings';
import { loadState, saveState } from '../lib/storage';
import { loadSectionSizes } from './sectiongroup';
import { loadCustomContainers, type ViewLocation, viewCustomization, viewPlacement } from './views';

export type PanelPosition = 'bottom' | 'top' | 'left' | 'right';

export interface LayoutState {
    sidebarVisible: boolean;
    sidebarWidth: number;
    sidebarView: string;
    auxiliaryBarVisible: boolean;
    auxiliaryBarWidth: number;
    auxiliaryBarView: string;
    panelVisible: boolean;
    /** Height of the panel at the bottom or top. */
    panelHeight: number;
    /** Width of the panel on the left or right. */
    panelWidth: number;
    panelView: string;
    panelMaximized: boolean;
    zenMode: boolean;
}

export const LAYOUT_DEFAULTS: LayoutState = {
    sidebarVisible: true,
    sidebarWidth: 300,
    sidebarView: 'explorer',
    auxiliaryBarVisible: false,
    auxiliaryBarWidth: 300,
    auxiliaryBarView: '',
    panelVisible: false,
    panelHeight: 280,
    panelWidth: 420,
    panelView: 'terminal',
    panelMaximized: false,
    zenMode: false,
};

interface GlobalLayout {
    panelPosition: PanelPosition;
}

const GLOBAL_KEY = 'layout.global';

const [layout, setLayoutSignal] = createSignal<LayoutState>(LAYOUT_DEFAULTS);
const [globalLayout, setGlobalLayout] = createSignal<GlobalLayout>({ panelPosition: 'bottom' });
export { layout };

let storageKey = 'layout';

/** Loads the layout of a workspace and the global view arrangement. Runs before the workbench renders. */
export async function loadLayout(workspaceRoot: string | undefined): Promise<void> {
    storageKey = workspaceRoot ? `layout:${workspaceRoot}` : 'layout';
    const [saved, global] = await Promise.all([
        loadState<Partial<LayoutState>>(storageKey, {}),
        loadState<Partial<GlobalLayout>>(GLOBAL_KEY, {}),
        viewCustomization.load(),
        loadCustomContainers(),
        loadSectionSizes(),
    ]);
    setLayoutSignal({ ...LAYOUT_DEFAULTS, ...saved, zenMode: false });
    setGlobalLayout((current) => ({ ...current, ...global }));
}

export function setLayout(patch: Partial<LayoutState>): void {
    batch(() => setLayoutSignal((current) => ({ ...current, ...patch })));
    saveState(storageKey, layout());
}

export function panelPosition(): PanelPosition {
    return globalLayout().panelPosition;
}

export function setPanelPosition(position: PanelPosition): void {
    setGlobalLayout((current) => ({ ...current, panelPosition: position }));
    saveState(GLOBAL_KEY, globalLayout());
    setLayout({ panelVisible: true });
}

export function sidebarOnRight(): boolean {
    return setting<string>('workbench.sideBar.location') === 'right';
}

/** Moves the primary side bar. The secondary side bar takes the other side. */
export async function setSidebarPosition(position: 'left' | 'right'): Promise<void> {
    // Left is the default, so it removes the key and the settings file keeps only real choices.
    await updateSetting('workbench.sideBar.location', position === 'left' ? undefined : position);
}

export function toggleSidebar(): void {
    setLayout({ sidebarVisible: !layout().sidebarVisible });
}

export function toggleAuxiliaryBar(): void {
    setLayout({ auxiliaryBarVisible: !layout().auxiliaryBarVisible });
}

export function togglePanel(): void {
    setLayout({ panelVisible: !layout().panelVisible });
}

const ACTIVE_KEY = { sidebar: 'sidebarView', auxiliaryBar: 'auxiliaryBarView', panel: 'panelView' } as const;
const VISIBLE_KEY = { sidebar: 'sidebarVisible', auxiliaryBar: 'auxiliaryBarVisible', panel: 'panelVisible' } as const;

function partKey(location: ViewLocation): keyof typeof ACTIVE_KEY {
    return location === 'auxiliarybar' ? 'auxiliaryBar' : location;
}

/** The container a location shows, as last chosen by the user. */
export function activeViewIn(location: ViewLocation): string {
    return layout()[ACTIVE_KEY[partKey(location)]];
}

export function isLocationVisible(location: ViewLocation): boolean {
    return layout()[VISIBLE_KEY[partKey(location)]] && !layout().zenMode;
}

export function setLocationVisible(location: ViewLocation, visible: boolean): void {
    setLayout({ [VISIBLE_KEY[partKey(location)]]: visible });
}

/** True while a view container or contained view is on screen. */
export function isViewVisible(id: string): boolean {
    const placement = viewPlacement(id);
    return Boolean(placement && isLocationVisible(placement.location) && activeViewIn(placement.location) === placement.container);
}

/**
 * Shows a view wherever the user put it. Activating the visible view again hides its part when `toggle` is
 * set, like VS Code. Views that are not registered yet open in `fallback`.
 */
export function showView(id: string, toggle = false, fallback: ViewLocation = 'sidebar'): void {
    const { location, container } = viewPlacement(id) ?? { location: fallback, container: id };
    const part = partKey(location);
    if (toggle && isViewVisible(id)) setLayout({ [VISIBLE_KEY[part]]: false });
    else setLayout({ [ACTIVE_KEY[part]]: container, [VISIBLE_KEY[part]]: true });
}

export function showSidebarView(id: string, toggle = false): void {
    showView(id, toggle, 'sidebar');
}

export function showPanelView(id: string, toggle = false): void {
    showView(id, toggle, 'panel');
}
