import { type Accessor, createSignal } from 'solid-js';
import { loadState, saveState } from '../lib/storage';

/**
 * How the user arranged a set of items that live in groups, like view containers in the side bars and the
 * panel, or entries of a menu. Items the user never touched keep their defaults, so new items from
 * extensions appear at the end of their group.
 */
export interface Arrangement {
    /** Item ids per group in the order the user left them. Items missing from a list follow it in default order. */
    order: Record<string, string[]>;
    hidden: string[];
    /** Group of each item the user moved away from its default group. */
    location: Record<string, string>;
}

/** An item that can be arranged. `group` is where it lives unless the user moved it. */
export interface Arrangeable {
    id: string;
    order: number;
    group: string;
}

export const EMPTY_ARRANGEMENT: Arrangement = { order: {}, hidden: [], location: {} };

export function groupOf(state: Arrangement, item: Arrangeable): string {
    return state.location[item.id] ?? item.group;
}

/** Every item of `group`, hidden ones included, in the user's order. */
export function arrangeItems<T extends Arrangeable>(state: Arrangement, items: readonly T[], group: string): T[] {
    const ranks = new Map((state.order[group] ?? []).map((id, index) => [id, index]));
    const rank = (item: T) => ranks.get(item.id) ?? Number.POSITIVE_INFINITY;
    return items.filter((item) => groupOf(state, item) === group).toSorted((a, b) => rank(a) - rank(b) || a.order - b.order);
}

/**
 * Takes an item back to its default group. When the user ordered that group, the item goes right after the
 * item that precedes it there by default, or before the one that follows it, as if it had never left.
 */
function returnHome(state: Arrangement, items: readonly Arrangeable[], item: Arrangeable): Arrangement {
    const location = { ...state.location };
    delete location[item.id];
    const back = { ...state, location };
    if (!state.order[item.group]) return back;
    const others = arrangeItems(back, items, item.group).filter((other) => other.id !== item.id);
    const natives = others.filter((other) => other.group === item.group);
    const previous = natives.filter((other) => other.order < item.order).reduce<Arrangeable | undefined>((best, other) => (best && best.order >= other.order ? best : other), undefined);
    const following = natives.filter((other) => other.order >= item.order).reduce<Arrangeable | undefined>((best, other) => (best && best.order <= other.order ? best : other), undefined);
    const index = previous ? others.indexOf(previous) + 1 : following ? others.indexOf(following) : others.length;
    const ids = others.map((other) => other.id).toSpliced(index, 0, item.id);
    return { ...back, order: { ...state.order, [item.group]: ids } };
}

/**
 * Moves an item into `group` before the item `before`, or to the end when `before` is null. Works for
 * reordering inside a group too. Without `before` an item that goes back to its default group takes its
 * default place there, and anywhere else it goes to the end.
 */
export function placeItem(state: Arrangement, items: readonly Arrangeable[], id: string, group: string, before?: string | null): Arrangement {
    const item = items.find((i) => i.id === id);
    if (!item || id === before) return state;
    if (before === undefined && group === item.group) return returnHome(state, items, item);
    const location = { ...state.location };
    if (group === item.group) delete location[id];
    else location[id] = group;
    const ids = arrangeItems(state, items, group)
        .map((i) => i.id)
        .filter((other) => other !== id);
    const index = before ? ids.indexOf(before) : -1;
    ids.splice(index < 0 ? ids.length : index, 0, id);
    return { ...state, location, order: { ...state.order, [group]: ids } };
}

export function setItemHidden(state: Arrangement, id: string, hidden: boolean): Arrangement {
    const rest = state.hidden.filter((other) => other !== id);
    return { ...state, hidden: hidden ? [...rest, id] : rest };
}

/** Forgets the order of `group` and shows its items again. Locations stay. */
export function resetGroup(state: Arrangement, items: readonly Arrangeable[], group: string): Arrangement {
    const ids = new Set(arrangeItems(state, items, group).map((i) => i.id));
    const order = { ...state.order };
    delete order[group];
    return { ...state, order, hidden: state.hidden.filter((id) => !ids.has(id)) };
}

/**
 * Forgets a group that goes away, like a view container the user removed. Items moved into it go back to
 * their default groups and default places, and the group's own place, order and visibility are dropped.
 */
export function releaseGroup(state: Arrangement, items: readonly Arrangeable[], group: string): Arrangement {
    const released = items.filter((item) => state.location[item.id] === group).toSorted((a, b) => a.order - b.order);
    const location = Object.fromEntries(Object.entries(state.location).filter(([id]) => id !== group));
    const order = Object.fromEntries(
        Object.entries(state.order)
            .filter(([key]) => key !== group)
            .map(([key, ids]) => [key, ids.filter((id) => id !== group)]),
    );
    return released.reduce((next, item) => returnHome(next, items, item), { order, hidden: state.hidden.filter((id) => id !== group), location });
}

export interface Customization {
    readonly state: Accessor<Arrangement>;
    load(): Promise<void>;
    update(change: (state: Arrangement) => Arrangement): void;
    isHidden(id: string): boolean;
}

/** An arrangement persisted globally under `key`. */
export function createCustomization(key: string): Customization {
    const [state, setState] = createSignal<Arrangement>(EMPTY_ARRANGEMENT);
    return {
        state,
        async load() {
            setState({ ...EMPTY_ARRANGEMENT, ...(await loadState<Partial<Arrangement>>(key, {})) });
        },
        update(change) {
            const next = change(state());
            if (next === state()) return;
            setState(next);
            saveState(key, next);
        },
        isHidden: (id) => state().hidden.includes(id),
    };
}
