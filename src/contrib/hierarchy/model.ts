import * as monaco from 'monaco-editor';
import { type Accessor, createSignal, type Setter } from 'solid-js';
import { activeCodeEditor, openUri } from '../../editor/editors';
import { errorMessage } from '../../lib/format';
import { notify } from '../../workbench/notifications';
import { type HierarchyDirection, type HierarchyKind, type HierarchyNode, type HierarchyRoots, hierarchyProviders } from './registry';

/** A tree row whose children load the first time it expands. */
export class HierarchyRow {
    readonly expanded: Accessor<boolean>;
    readonly children: Accessor<HierarchyRow[] | undefined>;
    readonly loading: Accessor<boolean>;
    readonly #setExpanded: Setter<boolean>;
    readonly #setChildren: Setter<HierarchyRow[] | undefined>;
    readonly #setLoading: Setter<boolean>;

    constructor(
        readonly id: string,
        readonly node: HierarchyNode,
        readonly ranges: monaco.IRange[],
        readonly depth: number,
        readonly direction: HierarchyDirection,
    ) {
        [this.expanded, this.#setExpanded] = createSignal(false);
        [this.children, this.#setChildren] = createSignal<HierarchyRow[] | undefined>();
        [this.loading, this.#setLoading] = createSignal(false);
    }

    async toggle(open = !this.expanded()): Promise<void> {
        this.#setExpanded(open);
        if (!open || this.children() || this.loading()) return;
        this.#setLoading(true);
        try {
            const children = await this.node.children(this.direction);
            this.#setChildren(children.map((child, index) => new HierarchyRow(`${this.id}/${index}`, child.node, child.ranges, this.depth + 1, this.direction)));
        } catch (err) {
            notify.error(`Cannot load the hierarchy of '${this.node.item.name}': ${errorMessage(err)}`);
            this.#setChildren([]);
        } finally {
            this.#setLoading(false);
        }
    }

    /** Clicking a caller goes to its call site, and any other row to the symbol itself. */
    target(): monaco.IRange {
        return this.direction === 'incoming' && this.ranges[0] ? this.ranges[0] : this.node.item.selectionRange;
    }
}

export interface Hierarchy {
    kind: HierarchyKind;
    direction: HierarchyDirection;
    roots: HierarchyRoots;
    rows: HierarchyRow[];
}

const [current, setCurrent] = createSignal<Hierarchy | undefined>();
const [message, setMessage] = createSignal<string | undefined>();
export { current as currentHierarchy, message as hierarchyMessage };

const DEFAULT_DIRECTION: Record<HierarchyKind, HierarchyDirection> = { call: 'incoming', type: 'subtypes' };

function buildRows(roots: HierarchyRoots, direction: HierarchyDirection): HierarchyRow[] {
    const rows = roots.nodes.map((node, index) => new HierarchyRow(String(index), node, [], 0, direction));
    for (const row of rows) void row.toggle(true);
    return rows;
}

function replace(next: Hierarchy | undefined) {
    const previous = current();
    if (previous && previous.roots !== next?.roots) previous.roots.dispose?.();
    setCurrent(next);
}

const EMPTY: Record<HierarchyKind, string> = { call: 'No call hierarchy results.', type: 'No type hierarchy results.' };

/** Asks the providers of the active editor for the hierarchy at its cursor. Undefined when it has none. */
async function prepareAtCursor(kind: HierarchyKind): Promise<HierarchyRoots | undefined> {
    const editor = activeCodeEditor();
    const model = editor?.getModel();
    const position = editor?.getPosition();
    if (!model || !position) return undefined;
    for (const provider of hierarchyProviders(kind, model)) {
        const roots = await provider.prepare(model, position).catch((err: unknown) => {
            // A failing provider should not hide the results of the next one.
            console.warn(`${kind} hierarchy provider failed`, err);
            return undefined;
        });
        if (roots?.nodes.length) return roots;
        roots?.dispose?.();
    }
    return undefined;
}

/** Shows the hierarchy at the cursor of the active editor, starting in `direction` or the usual one for the kind. */
export async function showHierarchy(kind: HierarchyKind, direction?: HierarchyDirection): Promise<boolean> {
    const roots = await prepareAtCursor(kind);
    if (!roots) {
        replace(undefined);
        setMessage(EMPTY[kind]);
        return false;
    }
    const dir = direction ?? DEFAULT_DIRECTION[kind];
    setMessage(undefined);
    replace({ kind, direction: dir, roots, rows: buildRows(roots, dir) });
    return true;
}

/** Shows the same items in the other direction, like the toggle in VS Code's view title. */
export function setHierarchyDirection(direction: HierarchyDirection): void {
    const shown = current();
    if (!shown || shown.direction === direction) return;
    replace({ ...shown, direction, rows: buildRows(shown.roots, direction) });
}

export function clearHierarchy(): void {
    replace(undefined);
    setMessage(undefined);
}

export function revealRow(row: HierarchyRow, preserveFocus = false): void {
    const range = row.target();
    void openUri(monaco.Uri.parse(row.node.item.uri), { preserveFocus, selection: { line: range.startLineNumber, column: range.startColumn, endLine: range.endLineNumber, endColumn: range.endColumn } });
}
