import { createEffect, createSignal, For, type JSX, on, onCleanup, onMount, Show } from 'solid-js';
import { showMenuAt, type MenuItem } from './contextmenu';
import { Codicon } from './ui';
import { droppedView, hasViewData, startViewDrag } from './viewdrag';

const MORE_WIDTH = 30;

interface StripItem {
    id: string;
}

/** Ids of the items that fit into `available` pixels. The active item always stays visible. */
function fitItems(ids: readonly string[], widths: ReadonlyMap<string, number>, available: number, active: string | undefined): Set<string> {
    const width = (id: string) => widths.get(id) ?? 0;
    if (ids.reduce((sum, id) => sum + width(id), 0) <= available) return new Set(ids);
    const room = available - MORE_WIDTH;
    const shown: string[] = [];
    let used = 0;
    for (const id of ids) {
        if (used + width(id) > room) break;
        used += width(id);
        shown.push(id);
    }
    if (active !== undefined && ids.includes(active) && !shown.includes(active)) {
        while (shown.length > 0 && used + width(active) > room) used -= width(shown.pop() ?? '');
        shown.push(active);
    }
    return new Set(shown);
}

/** Where a drop at `event` lands. `into` is an item that takes the dropped view, else it lands before `before`, or at the end. */
interface StripDrop<T> {
    before?: string;
    into?: T;
}

function dropPosition<T extends StripItem>(event: DragEvent, items: readonly T[], canDropInto: (item: T) => boolean): StripDrop<T> {
    const element = (event.target as Element).closest<HTMLElement>('[data-view-id]');
    const id = element?.dataset.viewId;
    if (!element || id === undefined) return {};
    const rect = element.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const item = items.find((i) => i.id === id);
    if (item && x > 0.2 && x < 0.8 && canDropInto(item)) return { into: item };
    if (x < 0.5) return { before: id };
    return { before: items[items.findIndex((i) => i.id === id) + 1]?.id };
}

interface StripHandlers<T> {
    canDropInto: (item: T) => boolean;
    onDropView: (id: string, before: string | undefined) => void;
    onDropInto: (id: string, item: T) => void;
}

/** Drop handling of a strip. `dropTarget` is the id a drop lands before or into, '' for the end, null while idle. */
function createStripDrop<T extends StripItem>(items: () => readonly T[], contains: (node: Node | null) => boolean, handlers: StripHandlers<T>) {
    const [dropTarget, setDropTarget] = createSignal<{ id: string; into: boolean } | null>(null);
    return {
        dropTarget,
        clear: () => setDropTarget(null),
        onDragOver(e: DragEvent) {
            if (!hasViewData(e)) return;
            e.preventDefault();
            e.stopPropagation();
            const drop = dropPosition(e, items(), handlers.canDropInto);
            setDropTarget(drop.into ? { id: drop.into.id, into: true } : { id: drop.before ?? '', into: false });
        },
        onDragLeave(e: DragEvent) {
            if (!contains(e.relatedTarget as Node | null)) setDropTarget(null);
        },
        onDrop(e: DragEvent) {
            const id = droppedView(e);
            setDropTarget(null);
            if (!id) return;
            e.preventDefault();
            e.stopPropagation();
            const drop = dropPosition(e, items(), handlers.canDropInto);
            if (drop.into) handlers.onDropInto(id, drop.into);
            else handlers.onDropView(id, drop.before);
        },
    };
}

/**
 * A row of activity bar items or panel tabs. Items that do not fit move into a `...` menu, and view
 * containers dragged onto the row drop between items. A contained view dropped onto the middle of an item
 * that takes views moves into that container.
 */
export function OverflowStrip<T extends StripItem>(props: {
    class: string;
    items: T[];
    active?: string;
    moreTitle: string;
    label: (item: T) => string;
    children: (item: T) => JSX.Element;
    onActivate: (item: T) => void;
    canDropInto: (item: T) => boolean;
    onDropView: (id: string, before: string | undefined) => void;
    onDropInto: (id: string, item: T) => void;
    onContextMenu: (event: MouseEvent, item: T | undefined) => void;
}) {
    let strip!: HTMLDivElement;
    const widths = new Map<string, number>();
    const [shown, setShown] = createSignal<ReadonlySet<string>>(new Set(props.items.map((i) => i.id)));
    const drop = createStripDrop(
        () => props.items,
        (node) => strip.contains(node),
        { canDropInto: (item) => props.canDropInto(item), onDropView: (id, before) => props.onDropView(id, before), onDropInto: (id, item) => props.onDropInto(id, item) },
    );
    const observer = new ResizeObserver(() => measure());
    const measure = () => {
        for (const element of strip.querySelectorAll<HTMLElement>('[data-view-id]')) {
            widths.set(element.dataset.viewId ?? '', element.offsetWidth);
            observer.observe(element);
        }
        const style = getComputedStyle(strip);
        const available = strip.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
        const next = fitItems(
            props.items.map((i) => i.id),
            widths,
            available,
            props.active,
        );
        const current = shown();
        if (next.size !== current.size || [...next].some((id) => !current.has(id))) setShown(next);
    };
    onMount(() => observer.observe(strip));
    onCleanup(() => observer.disconnect());
    createEffect(on([() => props.items, () => props.active], () => queueMicrotask(measure)));
    const overflow = () => props.items.filter((i) => !shown().has(i.id));
    const moreMenu = (event: MouseEvent) => {
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
        const entries: MenuItem[] = overflow().map((item) => ({ label: props.label(item), checked: item.id === props.active, run: () => props.onActivate(item) }));
        showMenuAt(rect.left, rect.bottom, entries);
    };
    const target = (id: string, into: boolean) => drop.dropTarget()?.id === id && drop.dropTarget()?.into === into;
    return (
        <div
            ref={strip}
            class={`overflow-strip ${props.class}`}
            classList={{ 'drop-end': target('', false) }}
            role="tablist"
            onContextMenu={(e) => {
                const id = (e.target as Element).closest<HTMLElement>('[data-view-id]')?.dataset.viewId;
                props.onContextMenu(e, props.items.find((i) => i.id === id));
            }}
            onDragOver={drop.onDragOver}
            onDragLeave={drop.onDragLeave}
            onDrop={drop.onDrop}
        >
            <For each={props.items}>
                {(item) => (
                    <div
                        class="strip-item"
                        classList={{ overflowed: !shown().has(item.id), 'drop-before': target(item.id, false), 'drop-into': target(item.id, true) }}
                        data-view-id={item.id}
                        draggable={true}
                        onDragStart={(e) => startViewDrag(e, item.id)}
                        onDragEnd={drop.clear}
                    >
                        {props.children(item)}
                    </div>
                )}
            </For>
            <Show when={overflow().length > 0}>
                <button type="button" class="action-button strip-more" title={props.moreTitle} aria-label={props.moreTitle} onClick={moreMenu}>
                    <Codicon name="ellipsis" />
                </button>
            </Show>
        </div>
    );
}
