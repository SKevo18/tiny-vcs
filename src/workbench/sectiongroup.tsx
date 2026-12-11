import { type Accessor, createContext, createMemo, createSignal, type JSX, useContext } from 'solid-js';
import { loadState, saveState } from '../lib/storage';

const SIZES_KEY = 'workbench.viewSections';
const OPEN_KEY = 'workbench.viewSectionsOpen';
const EDGES_KEY = 'workbench.viewSectionEdges';
const MIN_SECTION = 44;
const DEFAULT_SECTION = 200;

type SectionSizes = Record<string, Record<string, number>>;

/** The outer borders of a container's sections, above the first one and below the last one. */
export type SectionEdge = 'lead' | 'trail';
type SectionEdges = Record<string, Partial<Record<SectionEdge, number>>>;

const [sizes, setSizes] = createSignal<SectionSizes>({});
const [openStates, setOpenStates] = createSignal<Record<string, boolean>>({});
const [edges, setEdges] = createSignal<SectionEdges>({});

/** Loads section sizes, which contained views the user collapsed or expanded, and the space around each container's sections. */
export async function loadSectionSizes(): Promise<void> {
    const [storedSizes, storedOpen, storedEdges] = await Promise.all([
        loadState<SectionSizes>(SIZES_KEY, {}),
        loadState<Record<string, boolean>>(OPEN_KEY, {}),
        loadState<SectionEdges>(EDGES_KEY, {}),
    ]);
    setSizes(storedSizes);
    setOpenStates(storedOpen);
    setEdges(storedEdges);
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
    /** Space the user dragged in above the first section or below the last one, as margins of those sections. */
    edgeStyle(entry: SectionEntry): JSX.CSSProperties | undefined;
    /** The outer borders `entry` carries, the top of the first section and the bottom of the last one. */
    edgesOf(entry: SectionEntry): SectionEdge[];
    /** The nearest open section above `entry`, which the border at the top of `entry` resizes. */
    previous(entry: SectionEntry): SectionEntry | undefined;
    /** Measures the group and returns the drag handler for the border at the top of `entry`. */
    startResize(entry: SectionEntry): ((delta: number) => void) | undefined;
    /** Measures the group and returns the drag handler for an outer border. */
    startEdgeResize(edge: SectionEdge): (delta: number) => void;
    reset(): void;
    resetEdge(edge: SectionEdge): void;
}

function writeEdge(group: string, edge: SectionEdge, value: number | undefined) {
    const own = { ...edges()[group] };
    if (value) own[edge] = value;
    else delete own[edge];
    const next = { ...edges() };
    if (Object.keys(own).length > 0) next[group] = own;
    else delete next[group];
    setEdges(next);
    saveState(EDGES_KEY, next);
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
    const ownEdges = () => edges()[id()] ?? {};
    /** Height the open sections can still give up before they reach their minimum, the larger of their CSS minimum and `MIN_SECTION`. */
    const shrinkable = () =>
        ordered().reduce((sum, e) => {
            if (!e.open()) return sum;
            const min = Math.max(MIN_SECTION, Number.parseFloat(getComputedStyle(e.element).minHeight) || 0);
            return sum + Math.max(0, e.element.getBoundingClientRect().height - min);
        }, 0);
    /** Empty space below the last section, apart from the space the user dragged in. */
    const spare = () => {
        const last = ordered().at(-1)?.element;
        const parent = last?.parentElement;
        if (!last || !parent) return 0;
        return Math.max(0, parent.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom - (ownEdges().trail ?? 0));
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
        edgeStyle(entry) {
            const { lead, trail } = ownEdges();
            const list = ordered();
            const style: JSX.CSSProperties = {};
            if (lead && list[0] === entry) style['margin-top'] = `${lead}px`;
            if (trail && list.at(-1) === entry) style['margin-bottom'] = `${trail}px`;
            return Object.keys(style).length > 0 ? style : undefined;
        },
        edgesOf(entry) {
            const list = ordered();
            return [...(list[0] === entry ? (['lead'] as const) : []), ...(list.at(-1) === entry ? (['trail'] as const) : [])];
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
        startEdgeResize(edge) {
            // The bottom border starts from the visible bottom of the last section, so it follows the pointer even with empty space below.
            const free = spare();
            const start = edge === 'lead' ? (ownEdges().lead ?? 0) : (ownEdges().trail ?? 0) + free;
            const max = start + shrinkable() + (edge === 'lead' ? free : 0);
            return (delta) => writeEdge(id(), edge, Math.round(Math.max(0, Math.min(max, start + (edge === 'lead' ? delta : -delta)))));
        },
        reset() {
            const next = { ...sizes() };
            delete next[id()];
            writeSizes(next);
        },
        resetEdge: (edge) => writeEdge(id(), edge, undefined),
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
