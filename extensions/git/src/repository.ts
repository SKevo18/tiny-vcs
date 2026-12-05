import { type Accessor, createEffect, createMemo, createRoot, createSignal, on as onChange, type Setter } from 'solid-js';
import { activeInput, inputPath } from '@/editor/editors';
import { executeCommand } from '@/lib/commands';
import { debounce } from '@/lib/emitter';
import { errorMessage } from '@/lib/format';
import { basename, isInside, join } from '@/lib/paths';
import { on } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { loadState, saveState } from '@/lib/storage';
import { notify, withProgress } from '@/workbench/notifications';
import { workspaceRoot } from '@/workspace';
import { findRepositories, GitError, git, type RepoStatus, status as fetchStatus } from './api';
import { closeInMemory, type RepositoryMemory, resolveOpenRepositories, sameMemory, scanMemory } from './openPolicy';

export interface Repository {
    root: string;
    name: string;
    status: Accessor<RepoStatus | undefined>;
    /** Text of the running operation, like "Pushing", for spinners. */
    operation: Accessor<string | undefined>;
    lastFetch: Accessor<number | undefined>;
    setStatus: Setter<RepoStatus | undefined>;
    setOperation: Setter<string | undefined>;
    setLastFetch: Setter<number | undefined>;
    refresh: () => void;
    refreshNow: () => Promise<void>;
}

const [repositories, setRepositories] = createSignal<Repository[]>([]);
const [closedRepositories, setClosedRepositories] = createSignal<string[]>([]);
const [selectedRoot, setSelectedRoot] = createSignal<string | undefined>();
export { closedRepositories, repositories };

/** Every repository found in the workspace, open or closed. */
let discovered: string[] = [];
let memory: RepositoryMemory | undefined;
let discoveryToken = 0;

const memoryKey = (root: string) => `git.repositories:${root}`;

function createRepository(root: string): Repository {
    const [status, setStatus] = createSignal<RepoStatus | undefined>();
    const [operation, setOperation] = createSignal<string | undefined>();
    const [lastFetch, setLastFetch] = createSignal<number | undefined>();
    const refreshNow = async () => {
        try {
            setStatus(await fetchStatus(root));
        } catch (err) {
            // The repository may be mid-rebase or locked. The next change event retries, and the Git log has the error.
            console.warn(`git status failed for ${root}`, err);
        }
    };
    const refresh = debounce(() => void refreshNow(), 250);
    return { root, name: basename(root), status, operation, lastFetch, setStatus, setOperation, setLastFetch, refresh, refreshNow };
}

/** Shows the open repositories, reusing the objects of repositories that stay open. */
async function applyOpen(open: string[]): Promise<void> {
    const existing = new Map(repositories().map((r) => [r.root, r]));
    const repos = open.map((r) => existing.get(r) ?? createRepository(r));
    const fresh = repos.filter((r) => !existing.has(r.root));
    const openSet = new Set(open);
    setRepositories(repos);
    setClosedRepositories(discovered.filter((r) => !openSet.has(r)));
    await Promise.all(fresh.map((r) => r.refreshNow()));
}

function remember(root: string, next: RepositoryMemory): void {
    if (sameMemory(memory, next)) return;
    memory = next;
    saveState(memoryKey(root), next);
}

async function findWorkspaceRepositories(root: string): Promise<string[] | undefined> {
    const detection = setting<string>('git.autoRepositoryDetection');
    const depth = detection === 'subFolders' ? 3 : 0;
    try {
        const roots = detection === 'false' ? [] : await findRepositories(root, depth);
        return setting<string>('git.openRepositoryInParentFolders') === 'never' ? roots.filter((r) => isInside(root, r)) : roots;
    } catch (err) {
        notify.error(`Git is not available: ${errorMessage(err)}`, { actions: [{ label: 'Open Git Log', run: openGitLog }] });
        return undefined;
    }
}

/**
 * Finds repositories in the workspace and opens them by the workspace's open policy. With `scan`
 * every discovered repository opens and the closed list is cleared.
 */
export async function discoverRepositories(scan = false): Promise<void> {
    const root = workspaceRoot();
    const token = ++discoveryToken;
    if (!root || !setting<boolean>('git.enabled')) {
        discovered = [];
        await applyOpen([]);
        return;
    }
    const [roots, stored] = await Promise.all([findWorkspaceRepositories(root), memory ? Promise.resolve(memory) : loadState<RepositoryMemory | null>(memoryKey(root), null)]);
    if (!roots || token !== discoveryToken || root !== workspaceRoot()) return;
    discovered = roots;
    const base = scan ? scanMemory(roots, stored ?? undefined) : (stored ?? undefined);
    const decision = resolveOpenRepositories(root, roots, base);
    remember(root, decision.memory);
    await applyOpen(decision.open);
}

/** Closes a repository and remembers it, so it stays closed after a reload. */
export async function closeRepository(repoRoot: string): Promise<void> {
    const root = workspaceRoot();
    if (!root || !memory) return;
    remember(root, closeInMemory(memory, repoRoot));
    if (selectedRoot() === repoRoot) setSelectedRoot(undefined);
    await applyOpen(repositories().filter((r) => r.root !== repoRoot).map((r) => r.root));
}

/** Opens every repository in the workspace again, like VS Code's Scan for Repositories. */
export function scanRepositories(): Promise<void> {
    return discoverRepositories(true);
}

/** The repository containing `path`, preferring the innermost one. */
export function repositoryFor(path: string | undefined): Repository | undefined {
    if (!path) return undefined;
    return repositories()
        .filter((r) => isInside(r.root, path))
        .toSorted((a, b) => b.root.length - a.root.length)[0];
}

/**
 * The repository git commands act on. The one the user picked in the SCM view wins until the user
 * switches to an editor of another repository, then the one containing the active editor, then
 * the workspace's own repository.
 */
export const activeRepository = createRoot(() => {
    const editorRepository = createMemo(() => {
        const input = activeInput();
        return repositoryFor(input ? inputPath(input) : undefined);
    });
    createEffect(
        onChange(
            editorRepository,
            (repo) => {
                if (repo && repo.root !== selectedRoot()) setSelectedRoot(undefined);
            },
            { defer: true },
        ),
    );
    return createMemo<Repository | undefined>(() => {
        const repos = repositories();
        return repos.find((r) => r.root === selectedRoot()) ?? editorRepository() ?? repos[0];
    });
});

export function selectRepository(root: string | undefined): void {
    setSelectedRoot(root);
}

/** Shows the Git output channel with the log of every git command. */
export function openGitLog(): void {
    void executeCommand('git.showOutput');
}

/** Reports a failed git operation, naming the repository and offering the Git log. */
export function reportGitError(repoName: string, title: string, err: unknown): void {
    const message = err instanceof GitError ? err.message : errorMessage(err);
    notify.error(`${title} failed in '${repoName}': ${message}`, { source: 'Git', actions: [{ label: 'Open Git Log', run: openGitLog }] });
}

/**
 * Runs a git operation with a status bar spinner, reports failures as notifications and refreshes
 * the repository afterwards. Returns undefined when the operation failed.
 */
export async function runGit<T>(repo: Repository, title: string, task: () => Promise<T>): Promise<T | undefined> {
    repo.setOperation(title);
    try {
        return await withProgress(`${title} (${repo.name})`, task);
    } catch (err) {
        reportGitError(repo.name, title, err);
        return undefined;
    } finally {
        repo.setOperation(undefined);
        await repo.refreshNow();
    }
}

export async function fetchRepository(repo: Repository, quiet = false): Promise<void> {
    const args = ['fetch', '--all', ...(setting<boolean>('git.pruneOnFetch') ? ['--prune'] : []), ...(setting<boolean>('git.replaceTagsWhenPull') ? ['--tags', '--force'] : [])];
    if (quiet) {
        try {
            await git(repo.root, args);
            repo.setLastFetch(Date.now());
            await repo.refreshNow();
        } catch (err) {
            // Background fetches fail offline or without credentials. The user gets errors from explicit fetches.
            console.debug(`auto fetch failed for ${repo.root}`, err);
        }
        return;
    }
    await runGit(repo, 'Fetching', async () => {
        await git(repo.root, args);
        repo.setLastFetch(Date.now());
    });
}

let autofetchTimer: ReturnType<typeof setInterval> | undefined;

/** Discovery after changes that may add a repository, like a folder created by `git clone` or a `.git` created by `git init`. */
const rediscover = debounce(() => void discoverRepositories(), 2000);

/** Watches the workspace for changes that affect git state and starts periodic fetching. */
export function installRepositoryWatchers(): void {
    on<{ root: string; changes: { path: string; kind: string }[] }>('fs.changed', ({ changes }) => {
        for (const repo of repositories()) {
            if (changes.some((c) => isInside(repo.root, c.path))) repo.refresh();
        }
        if (changes.some((c) => c.kind === 'create' || c.kind === 'rename')) rediscover();
    });
    on<{ root: string }>('git.changed', () => {
        for (const repo of repositories()) repo.refresh();
        rediscover();
    });
    window.addEventListener('focus', () => {
        for (const repo of repositories()) repo.refresh();
    });
    clearInterval(autofetchTimer);
    autofetchTimer = setInterval(() => {
        if (!setting<boolean>('git.autofetch')) return;
        const period = setting<number>('git.autofetchPeriod') * 1000;
        for (const repo of repositories()) {
            if (Date.now() - (repo.lastFetch() ?? 0) >= period) void fetchRepository(repo, true);
        }
    }, 30_000);
}

/** Path of a status entry as an absolute path. */
export function absolutePath(repo: Repository, relativePath: string): string {
    return join(repo.root, ...relativePath.split('/'));
}
