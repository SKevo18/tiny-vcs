import { createSignal } from 'solid-js';
import type { ProgressValue } from './protocol';

export interface ServerProgress {
    key: string;
    /** Key of the client instance that reported it. */
    owner: string;
    server: string;
    title: string;
    message?: string;
    percentage?: number;
}

const [progress, setProgress] = createSignal<ServerProgress[]>([]);
export { progress as serverProgress };

/** Tracks `$/progress` work done reports of one server. */
export function reportProgress(owner: string, server: string, token: string | number, value: ProgressValue): void {
    const key = `${owner}:${token}`;
    if (value.kind === 'begin') {
        setProgress((list) => [...list.filter((p) => p.key !== key), { key, owner, server, title: value.title, message: value.message, percentage: value.percentage }]);
    } else if (value.kind === 'report') {
        setProgress((list) => list.map((p) => (p.key === key ? { ...p, message: value.message ?? p.message, percentage: value.percentage ?? p.percentage } : p)));
    } else {
        setProgress((list) => list.filter((p) => p.key !== key));
    }
}

export function clearProgress(owner: string): void {
    setProgress((list) => list.filter((p) => p.owner !== owner));
}

/** Status bar text for the newest running progress, like `gopls: Loading packages 40%`. */
export function progressText(entry: ServerProgress): string {
    const percent = entry.percentage === undefined ? '' : ` ${Math.round(entry.percentage)}%`;
    const message = entry.message ? `: ${entry.message}` : '';
    return `${entry.server}: ${entry.title}${message}${percent}`;
}
