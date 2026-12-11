import { createEffect, createRoot, createSignal, on, untrack } from 'solid-js';
import { branches, remotes } from '@ext/git/src/api';
import { activeRepository, repositories } from '@ext/git/src/repository';
import { notify, withProgress } from '@/workbench/notifications';
import { api, type RepoRef, repoPath, resolveGitHubRepo } from './api';
import { invalidatePullRequestLists, repositoryPullRequests } from './prCache';
import { type BranchPr, type HeadContext, headFor, headForBranch, headKey, loadHeadContext, loadProtectedBranches, matchPullRequests } from './prLookup';
import { branchTick, refreshTick, signedIn, signIn } from './state';
import { branchBadgesVisible } from './visibility';

/** Pull request data of one repository. */
interface RepoPrs {
    context: HeadContext;
    /** Pull request of each head key, null when the head has none. */
    results: ReadonlyMap<string, BranchPr | null>;
    protectedBranches: ReadonlySet<string>;
    defaultBranch: string;
}


const [refs, setRefs] = createSignal<ReadonlyMap<string, RepoRef | null>>(new Map());
const [data, setData] = createSignal<ReadonlyMap<string, RepoPrs>>(new Map());
const refRequests = new Map<string, Promise<RepoRef | null>>();
const dataRequested = new Set<string>();
const queues = new Map<string, Promise<void>>();
const defaultBranches = new Map<string, Promise<string>>();

function withEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V): Map<K, V> {
    return new Map(map).set(key, value);
}

/** The GitHub repository of a local repository root, resolved once and cached. */
export function githubRepoOf(root: string): Promise<RepoRef | null> {
    const pending = refRequests.get(root);
    if (pending) return pending;
    const repository = repositories().find((r) => r.root === root);
    const request = repository
        ? resolveGitHubRepo(repository).then((resolved) => ('error' in resolved ? null : resolved))
        : Promise.resolve(null);
    const settled = request.then(
        (ref) => {
            setRefs((map) => withEntry(map, root, ref));
            return ref;
        },
        (err: unknown) => {
            refRequests.delete(root);
            throw err;
        },
    );
    refRequests.set(root, settled);
    return settled;
}

/** True when the repository has a GitHub remote. Reactive, warmed up when repositories change. */
export function hasGitHubRemote(root: string): boolean {
    return refs().get(root) != null;
}

/** The default branch on GitHub, asked once per repository. */
export function defaultBranchOf(ref: RepoRef): Promise<string> {
    const key = `${ref.owner}/${ref.repo}`.toLowerCase();
    const cached = defaultBranches.get(key);
    if (cached) return cached;
    const request = api<{ default_branch: string }>(repoPath(ref)).then((info) => info.default_branch);
    defaultBranches.set(key, request);
    request.catch(() => defaultBranches.delete(key));
    return request;
}

/** Loads one cached pull request list only while branch badges are on screen. */
async function loadRepo(root: string): Promise<void> {
    const ref = await githubRepoOf(root);
    if (!ref || !signedIn() || !branchBadgesVisible()) return;
    const [remoteList, branchList] = await Promise.all([remotes(root), branches(root)]);
    const context = await loadHeadContext(ref, remoteList);
    const heads = branchList.map((branch) => headForBranch(context, branch)).filter((head) => head !== undefined);
    const [listing, protectedBranches, defaultBranch] = await Promise.all([
        repositoryPullRequests(ref),
        loadProtectedBranches(ref),
        defaultBranchOf(ref),
    ]);
    const results = matchPullRequests(heads, listing.items);
    for (const [key, pr] of untrack(data).get(root)?.results ?? []) {
        if (pr && results.has(key) && !results.get(key)) results.set(key, pr);
    }
    setData((map) => withEntry(map, root, { context, results, protectedBranches, defaultBranch }));
}

/** Runs loads of one repository one after another so a slow answer never overwrites a newer one. */
function queueLoad(root: string): Promise<void> {
    const next = (queues.get(root) ?? Promise.resolve()).then(() =>
        loadRepo(root).catch((err: unknown) => {
            // Background loads fail offline or when the rate limit is hit. Badges keep their last data and the next refresh retries.
            console.debug(`GitHub pull requests of ${root} failed to load`, err);
        }),
    );
    queues.set(root, next);
    return next;
}

/** Adds lookup results from elsewhere, like the merged branch search, to the cache. */
export function rememberPullRequests(root: string, results: ReadonlyMap<string, BranchPr | null>): void {
    const current = untrack(data).get(root);
    if (current) setData((map) => withEntry(map, root, { ...current, results: new Map([...current.results, ...results]) }));
}

/** Cached pull request answers of a repository, by head key. */
export function cachedPullRequests(root: string): ReadonlyMap<string, BranchPr | null> {
    return untrack(data).get(root)?.results ?? new Map();
}

export interface BranchRow {
    repo: string;
    name: string;
    remote?: string;
    upstream?: string;
}

export interface BranchPullRequest {
    ref: RepoRef;
    pr: BranchPr | undefined;
    isProtected: boolean;
    isDefault: boolean;
}

export function currentBranchPullRequest(): BranchPullRequest | undefined {
    const repo = activeRepository();
    const branch = repo?.status()?.branch;
    return repo && branch?.head && !branch.detached ? branchPullRequest({ repo: repo.root, name: branch.head, upstream: branch.upstream }) : undefined;
}

/** Loads the next page only when the user asks for older pull request badges. */
export async function loadMoreBranchPullRequests(root?: string): Promise<void> {
    const repo = root ? repositories().find((r) => r.root === root) : activeRepository();
    if (!repo) return void notify.warn('Open a Git repository to load pull request badges.');
    if (!signedIn() && !(await signIn(false)).authenticated) return;
    const ref = await githubRepoOf(repo.root);
    if (!ref) return void notify.warn(`No remote of ${repo.name} points at github.com.`);
    const listing = await repositoryPullRequests(ref);
    if (!listing.next) return void notify.info('All pull request badges are loaded.');
    await withProgress('Loading pull request badges', () => repositoryPullRequests(ref, true));
    await queueLoad(repo.root);
}

/** Pull request and protection of a branch row. Reactive, starts loading the repository on first use. */
export function branchPullRequest(branch: BranchRow): BranchPullRequest | undefined {
    if (!signedIn()) return undefined;
    const repoData = data().get(branch.repo);
    if (!repoData) {
        if (branchBadgesVisible() && !dataRequested.has(branch.repo)) {
            dataRequested.add(branch.repo);
            void queueLoad(branch.repo);
        }
        return undefined;
    }
    const head = headFor(repoData.context, branch);
    if (!head) return undefined;
    const sameRepo = head.owner.toLowerCase() === repoData.context.ref.owner.toLowerCase();
    const ownBranch = sameRepo && !head.number;
    return {
        ref: repoData.context.ref,
        pr: repoData.results.get(headKey(head)) ?? undefined,
        isProtected: ownBranch && repoData.protectedBranches.has(head.name),
        isDefault: ownBranch && head.name === repoData.defaultBranch,
    };
}

function refreshRepositoryRefs(): void {
    refRequests.clear();
    setRefs(new Map());
    for (const repo of untrack(repositories)) {
        void githubRepoOf(repo.root).catch((err: unknown) => {
            // A background remote lookup can fail during repository discovery. Explicit GitHub commands report their errors.
            console.debug(`GitHub remote of ${repo.root} failed to resolve`, err);
        });
    }
}

/** Reloads on GitHub refresh and git changes, and forgets everything on sign out. */
export function watchBranchPullRequests(): void {
    createRoot(() => {
        createEffect(on(() => refreshTick() + branchTick(), () => {
            invalidatePullRequestLists();
            refreshRepositoryRefs();
            if (branchBadgesVisible()) dataRequested.forEach((root) => void queueLoad(root));
        }, { defer: true }));
        createEffect(
            on(signedIn, () => {
                dataRequested.clear();
                setData(new Map());
            }),
        );
        createEffect(on(branchBadgesVisible, (visible) => {
            if (visible && signedIn()) dataRequested.forEach((root) => void queueLoad(root));
        }));
        createEffect(
            on(repositories, () => {
                refreshRepositoryRefs();
                dataRequested.clear();
                setData(new Map());
            }),
        );
    });
}
