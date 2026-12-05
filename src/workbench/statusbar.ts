import { type Accessor, createSignal } from 'solid-js';

export interface StatusItem {
    id: string;
    alignment: 'left' | 'right';
    /** Higher priority sits further left in its group. */
    priority: number;
    /** Text with `$(icon)` codicon syntax. Empty hides the item. */
    text: Accessor<string>;
    tooltip?: Accessor<string | undefined>;
    command?: string | (() => void);
    kind?: Accessor<'error' | 'warning' | undefined>;
}

const [items, setItems] = createSignal<StatusItem[]>([]);
export { items as statusItems };

export function registerStatusItem(item: StatusItem): () => void {
    setItems((list) => [...list.filter((i) => i.id !== item.id), item].toSorted((a, b) => b.priority - a.priority));
    return () => setItems((list) => list.filter((i) => i !== item));
}

const [message, setMessage] = createSignal<string | undefined>();
export { message as statusMessage };

/** Shows a transient message in the status bar. */
export function setStatusMessage(text: string | undefined, timeoutMs = 4000): void {
    setMessage(text);
    if (text) setTimeout(() => setMessage((current) => (current === text ? undefined : current)), timeoutMs);
}
