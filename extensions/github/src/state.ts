import { type Accessor, createEffect, createMemo, createRoot, createSignal, on, untrack } from 'solid-js';
import { activeRepository, repositories } from '@ext/git/src/repository';
import { errorMessage } from '@/lib/format';
import { call } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { type AuthState, authenticate, forgetAuthentication, type RepoRef, resolveGitHubRepo } from './api';
import { githubVisible } from './visibility';

export interface Loader<T> {
    data: Accessor<T | undefined>;
    error: Accessor<string | undefined>;
    loading: Accessor<boolean>;
    reload: () => Promise<void>;
}

/**
 * Loads data whenever `source` or `tick` changes. A new source clears the old data, a new tick keeps
 * it on screen until the reload finishes. Errors become messages instead of throwing on read.
 */
export function createLoader<S, T>(source: Accessor<S | undefined>, fetcher: (source: S) => Promise<T>, tick?: Accessor<number>, enabled: Accessor<boolean> = () => true): Loader<T> {
    const [data, setData] = createSignal<T>();
    const [error, setError] = createSignal<string>();
    const [loading, setLoading] = createSignal(false);
    let version = 0;
    let fetchedTick: number | undefined;
    let pendingTick: number | undefined;
    const load = async (value: S, currentTick: number) => {
        const current = ++version;
        pendingTick = currentTick;
        setLoading(true);
        try {
            const result = await fetcher(value);
            if (current !== version) return;
            setData(() => result);
            setError(undefined);
            fetchedTick = currentTick;
        } catch (err) {
            if (current === version) setError(errorMessage(err));
        } finally {
            if (current === version) {
                pendingTick = undefined;
                setLoading(false);
            }
        }
    };
    createEffect(on([createMemo(source), enabled, () => tick?.() ?? 0] as const, ([value, visible, currentTick], previous) => {
        if (!previous || value !== previous[0]) {
            version += 1;
            fetchedTick = undefined;
            pendingTick = undefined;
            setData(undefined);
            setError(undefined);
            setLoading(false);
        }
        if (value !== undefined && visible && fetchedTick !== currentTick && pendingTick !== currentTick) void load(value, currentTick);
    }));
    return {
        data,
        error,
        loading,
        reload: async () => {
            const value = untrack(source);
            if (value !== undefined && untrack(enabled)) await load(value, tick ? untrack(tick) : 0);
        },
    };
}

const [session, setSession] = createSignal<AuthState | undefined>();
const [signingIn, setSigningIn] = createSignal(false);
const [refreshTick, setRefreshTick] = createSignal(0);
const [branchTick, setBranchTick] = createSignal(0);
export { branchTick, refreshTick, session, signingIn };

/** Checks the GitHub token. `refresh` drops the cached token so a new `gh auth login` is picked up. */
export async function signIn(refresh = true): Promise<AuthState> {
    setSigningIn(true);
    try {
        const state = await authenticate(setting<string>('github.token'), refresh);
        setSession(state);
        return state;
    } catch (err) {
        const state: AuthState = { authenticated: false, error: errorMessage(err) };
        setSession(state);
        return state;
    } finally {
        setSigningIn(false);
    }
}

export async function signOut(): Promise<void> {
    forgetAuthentication();
    await call('github.logout');
    setSession({ authenticated: false });
}

export const signedIn = () => session()?.authenticated === true;

/** Asks every GitHub view and page to reload its data. */
export function refreshAll(): void {
    setRefreshTick((t) => t + 1);
}

/** Reloads only the current branch's pull request, used when local git state changes. */
export function refreshBranch(): void {
    setBranchTick((t) => t + 1);
}

/** The GitHub repository behind the active git repository, or why there is none. */
export const repoContext = createRoot(() =>
    createLoader(
        () => (signedIn() ? activeRepository() : undefined),
        (repo) => resolveGitHubRepo(repo),
        undefined,
        githubVisible,
    ),
);

export function githubRepo(): RepoRef | undefined {
    const value = repoContext.data();
    return value && 'owner' in value ? value : undefined;
}

/** The current or given GitHub repository, or an error explaining why commands cannot run. */
export async function requireRepo(root?: string): Promise<RepoRef> {
    if (!signedIn()) {
        const state = await signIn(false);
        if (!state.authenticated) throw new Error('Not signed in to GitHub. Run `gh auth login` in a terminal or set github.token, then retry.');
    }
    const repo = root ? repositories().find((r) => r.root === root) : activeRepository();
    if (!repo) throw new Error('Open a folder with a git repository to use GitHub features.');
    const active = githubRepo();
    const resolved = active?.root === repo.root ? active : await resolveGitHubRepo(repo);
    if ('error' in resolved) throw new Error(resolved.error);
    return resolved;
}
