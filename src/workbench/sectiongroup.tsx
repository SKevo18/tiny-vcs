import { type Accessor, createContext, createMemo, createSignal, type JSX, useContext } from 'solid-js';
import { loadState, saveState } from '../lib/storage';

const SIZES_KEY = 'workbench.viewSections';
const OPEN_KEY = 'workbench.viewSectionsOpen';
const TOP_KEY = 'workbench.viewContainerTops';
const MIN_SECTION = 44;
const DEFAULT_SECTION = 200;

type SectionSizes = Record<string, Record<string, number>>;

const [sizes, setSizes] = createSignal<SectionSizes>({});
const [openStates, setOpenStates] = createSignal<Record<string, boolean>>({});
const [topHeights, setTopHeights] = createSignal<Record<string, number>>({});

/** Loads section sizes, which contained views the user collapsed or expanded, and the heights of container tops. */
export async function loadSectionSizes(): Promise<void> {
    const [storedSizes, storedOpen, storedTops] = await Promise.all([
        loadState<SectionSizes>(SIZES_KEY, {}),
        loadState<Record<string, boolean>>(OPEN_KEY, {}),
        loadState<Record<string, number>>(TOP_KEY, {}),
    ]);
    setSizes(storedSizes);
    setOpenStates(storedOpen);
    setTopHeights(storedTops);
}

function writeSizes(next: SectionSizes) {
    setSizes(next);
    saveState(SIZES_KEY, next);
}

/** Whether the user left a contained view expanded, so it stays that way when it moves or the window reloads. */
export function storedSectionOpen(viewId: string): boolean | undefined {
    return openStates()[viewId];
}

export function storeSectionOpen(viewId: string, open: boolean): void {
    setOpenStates((states) => ({ ...states, [viewId]: open }));
    saveState(OPEN_KEY, openStates());
}

/** The height the user dragged the top area of a container to, above its first section. */
export function storedTopHeight(container: string): number | undefined {
    return topHeights()[container];
}

/** Remembers the height of a container's top area, or forgets it to go back to the natural height. */
export function storeTopHeight(container: string, height: number | undefined): void {
    const next = { ...topHeights() };
    if (height === undefined) delete next[container];
    else next[container] = height;
    setTopHeights(next);
    saveState(TOP_KEY, next);
}

export interface SectionEntry {
    /** Sizes persist under this key, the section id or else its title. */
    key: Accessor<string>;
    readonly element: HTMLElement;
    open: Accessor<boolean>;
}

/**
 * The sections of one view container, laid out like VS Code's split view. Until the user drags a border the
 * sections keep their natural sizes. The first drag measures every open section and from then on they share
 * the height in proportion to their stored sizes.
 */
export interface SectionGroup {
    register(entry: SectionEntry): () => void;
    /** Flex style of an open section once the user resized the group. */
    style(entry: SectionEntry): JSX.CSSProperties | undefined;
    /** The nearest open section above `entry`, which the border at the top of `entry` resizes. */
    previous(entry: SectionEntry): SectionEntry | undefined;
    /** Measures the group and returns the drag handler for the border at the top of `entry`. */
    startResize(entry: SectionEntry): ((delta: number) => void) | undefined;
    reset(): void;
}

function createSectionGroup(id: Accessor<string>): SectionGroup {
    const [entries, setEntries] = createSignal<SectionEntry[]>([]);
    const ordered = createMemo(() => entries().toSorted((a, b) => (a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)));
    const own = () => sizes()[id()];
    const resized = createMemo(() => {
        const stored = own();
        return stored !== undefined && entries().some((e) => e.key() in stored);
    });
    const previous = (entry: SectionEntry) => {
        const list = ordered();
        return list.slice(0, list.indexOf(entry)).findLast((e) => e.open());
    };
    return {
        register(entry) {
            setEntries((list) => [...list, entry]);
            return () => setEntries((list) => list.filter((e) => e !== entry));
        },
        style(entry) {
            if (!resized() || !entry.open()) return undefined;
            const size = own()?.[entry.key()] ?? DEFAULT_SECTION;
            return { flex: `${size} ${size} 0px`, 'max-height': 'none', 'min-height': `${MIN_SECTION}px` };
        },
        previous,
        startResize(entry) {
            const above = previous(entry);
            if (!above) return undefined;
            const measured = Object.fromEntries(ordered().filter((e) => e.open()).map((e) => [e.key(), Math.round(e.element.getBoundingClientRect().height)]));
            const start = measured[above.key()];
            const total = start + measured[entry.key()];
            return (delta) => {
                const size = Math.round(Math.max(MIN_SECTION, Math.min(total - MIN_SECTION, start + delta)));
                writeSizes({ ...sizes(), [id()]: { ...own(), ...measured, [above.key()]: size, [entry.key()]: total - size } });
            };
        },
        reset() {
            const next = { ...sizes() };
            delete next[id()];
            writeSizes(next);
        },
    };
}

const SectionGroupContext = createContext<SectionGroup>();

export function useSectionGroup(): SectionGroup | undefined {
    return useContext(SectionGroupContext);
}

/** Lets every `ViewSection` inside a view container resize against its neighbors. Sizes persist per `id`. */
export function SectionGroupProvider(props: { id: string; children: JSX.Element }) {
    const group = createSectionGroup(() => props.id);
    return <SectionGroupContext.Provider value={group}>{props.children}</SectionGroupContext.Provider>;
}

/** Where a dragged view lands relative to a section. */
export type SectionDrop = 'before' | 'after';

/**
 * The contained view a `ViewSection` renders. Its header opens the view's menu and drags the view, and
 * containers that take views let other views drop before or after it.
 */
export interface SectionView {
    id: string;
    menu: (event: MouseEvent) => void;
    drop?: {
        indicator: Accessor<SectionDrop | undefined>;
        over: (event: DragEvent, section: HTMLElement) => void;
        leave: (event: DragEvent, section: HTMLElement) => void;
        drop: (event: DragEvent) => void;
    };
}

const SectionViewContext = createContext<SectionView>();

export function useSectionView(): SectionView | undefined {
    return useContext(SectionViewContext);
}

export function SectionViewProvider(props: { view: SectionView; children: JSX.Element }) {
    return <SectionViewContext.Provider value={props.view}>{props.children}</SectionViewContext.Provider>;
}
