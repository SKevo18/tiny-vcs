import { type Page, page, type PullRequest, type RepoRef, repoPath } from './api';

const CACHE_MS = 2 * 60 * 1000;

interface CachedPulls {
    items: PullRequest[];
    next?: string;
    fetchedAt: number;
    pending?: Promise<Page<PullRequest>>;
}

const cache = new Map<string, CachedPulls>();

export function invalidatePullRequestLists(): void {
    for (const entry of cache.values()) entry.fetchedAt = 0;
}

async function fetchPage(ref: RepoRef, entry: CachedPulls, more: boolean): Promise<Page<PullRequest>> {
    const path = more && entry.next ? entry.next : `${repoPath(ref)}/pulls?state=all&sort=updated&direction=desc&per_page=100`;
    try {
        const result = await page<PullRequest>(path);
        const known = new Set((more ? entry.items : result.items).map((pr) => pr.number));
        entry.items = more ? [...entry.items, ...result.items.filter((pr) => !known.has(pr.number))] : [...result.items, ...entry.items.filter((pr) => !known.has(pr.number))];
        entry.next = result.next;
        entry.fetchedAt = Date.now();
        return { items: entry.items, next: entry.next };
    } finally {
        entry.pending = undefined;
    }
}

/** One shared page per visible repository. More pages load only through the explicit Load More action. */
export function repositoryPullRequests(ref: RepoRef, more = false): Promise<Page<PullRequest>> {
    const key = `${ref.owner}/${ref.repo}`.toLowerCase();
    let entry = cache.get(key);
    if (!entry) {
        entry = { items: [], fetchedAt: 0 };
        cache.set(key, entry);
    }
    if (entry.pending) return entry.pending;
    if (entry.fetchedAt && ((more && !entry.next) || (!more && Date.now() - entry.fetchedAt < CACHE_MS))) return Promise.resolve({ items: entry.items, next: entry.next });
    entry.pending = fetchPage(ref, entry, more);
    return entry.pending;
}
