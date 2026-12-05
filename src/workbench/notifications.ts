import { createSignal } from 'solid-js';
import { errorMessage } from '../lib/format';

export type Severity = 'info' | 'warning' | 'error';

export interface NotificationAction {
    label: string;
    run: () => unknown;
    primary?: boolean;
}

export interface Notification {
    id: number;
    severity: Severity;
    message: string;
    detail?: string;
    source?: string;
    actions: NotificationAction[];
    progress?: boolean;
    time: number;
}

export interface Progress {
    id: number;
    title: string;
    message?: string;
}

let nextId = 1;
const [toasts, setToasts] = createSignal<Notification[]>([]);
const [history, setHistory] = createSignal<Notification[]>([]);
const [progress, setProgress] = createSignal<Progress[]>([]);
export { history as notificationHistory, progress as runningProgress, toasts };

export function dismiss(id: number): void {
    setToasts((list) => list.filter((n) => n.id !== id));
}

export function clearNotifications(): void {
    setToasts([]);
    setHistory([]);
}

function show(severity: Severity, message: string, options: { actions?: NotificationAction[]; detail?: string; source?: string; sticky?: boolean } = {}): number {
    const notification: Notification = { id: nextId++, severity, message, detail: options.detail, source: options.source, actions: options.actions ?? [], time: Date.now() };
    setToasts((list) => [...list.slice(-4), notification]);
    setHistory((list) => [notification, ...list].slice(0, 100));
    const sticky = options.sticky ?? (severity === 'error' || notification.actions.length > 0);
    if (!sticky) setTimeout(() => dismiss(notification.id), severity === 'info' ? 5000 : 10_000);
    return notification.id;
}

export const notify = {
    info: (message: string, options?: Parameters<typeof show>[2]) => show('info', message, options),
    warn: (message: string, options?: Parameters<typeof show>[2]) => show('warning', message, options),
    error: (message: string | unknown, options?: Parameters<typeof show>[2]) => show('error', typeof message === 'string' ? message : errorMessage(message), options),
};

/** Shows a spinner in the status bar while `task` runs. */
export async function withProgress<T>(title: string, task: (report: (message: string) => void) => Promise<T>): Promise<T> {
    const id = nextId++;
    setProgress((list) => [...list, { id, title }]);
    try {
        return await task((message) => setProgress((list) => list.map((p) => (p.id === id ? { ...p, message } : p))));
    } finally {
        setProgress((list) => list.filter((p) => p.id !== id));
    }
}
