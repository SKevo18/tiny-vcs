import { type Accessor, createEffect, createSignal, on } from 'solid-js';
import { errorMessage } from '@/lib/format';
import { notify } from '@/workbench/notifications';
import { type Page, page } from './api';
import { createLoader, type Loader } from './state';
import { githubViewVisible } from './visibility';

export interface PagedList<T> {
    items: Accessor<T[]>;
    hasMore: Accessor<boolean>;
    loadingMore: Accessor<boolean>;
    loadMore: () => Promise<void>;
    loader: Loader<Page<T>>;
}

/** A list endpoint loaded one page at a time, following the Link header for more. */
export function createPagedList<T>(path: Accessor<string | undefined>, select?: (body: unknown) => T[], tick?: Accessor<number>): PagedList<T> {
    const loader = createLoader(path, (p) => page<T>(p, select), tick, githubViewVisible);
    const [extra, setExtra] = createSignal<Page<T>[]>([]);
    const [loadingMore, setLoadingMore] = createSignal(false);
    createEffect(on(loader.data, () => setExtra([])));
    const next = () => (extra().at(-1) ?? loader.data())?.next;
    return {
        items: () => [...(loader.data()?.items ?? []), ...extra().flatMap((p) => p.items)],
        hasMore: () => next() !== undefined,
        loadingMore,
        loader,
        loadMore: async () => {
            const url = next();
            if (!url || loadingMore()) return;
            setLoadingMore(true);
            try {
                const result = await page<T>(url, select);
                setExtra((pages) => [...pages, result]);
            } catch (err) {
                notify.error(errorMessage(err));
            } finally {
                setLoadingMore(false);
            }
        },
    };
}
