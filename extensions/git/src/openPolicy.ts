import { isInside } from '@/lib/paths';

/** What a workspace remembers about its repositories. */
export interface RepositoryMemory {
    /** Every repository discovered in the workspace so far. */
    seen: string[];
    /** Repositories that stay closed until the user scans for repositories. */
    closed: string[];
}

export interface OpenDecision {
    open: string[];
    memory: RepositoryMemory;
}

/**
 * The workspace's own repository. That is the workspace root itself when it is a repository,
 * otherwise the innermost discovered repository containing the root.
 */
export function workspaceRepository(root: string, discovered: readonly string[]): string | undefined {
    if (discovered.includes(root)) return root;
    return discovered.filter((r) => isInside(r, root)).toSorted((a, b) => b.length - a.length)[0];
}

/** Workspace repository first, the rest in path order. */
function ordered(root: string, repos: readonly string[]): string[] {
    const own = workspaceRepository(root, repos);
    return repos.toSorted((a, b) => Number(b === own) - Number(a === own) || a.localeCompare(b));
}

/**
 * Decides which discovered repositories open. The first time a workspace opens only its own
 * repository does, and every other one is remembered as closed. Later, repositories that were never
 * seen before open, and the ones the user closed stay closed.
 */
export function resolveOpenRepositories(root: string, discovered: readonly string[], memory: RepositoryMemory | undefined): OpenDecision {
    if (!memory) {
        const own = workspaceRepository(root, discovered);
        return {
            open: own ? [own] : [],
            memory: { seen: [...discovered].toSorted(), closed: discovered.filter((r) => r !== own).toSorted() },
        };
    }
    const closed = new Set(memory.closed);
    return {
        open: ordered(
            root,
            discovered.filter((r) => !closed.has(r)),
        ),
        memory: { seen: [...new Set([...memory.seen, ...discovered])].toSorted(), closed: memory.closed },
    };
}

/** Remembers a repository as closed. */
export function closeInMemory(memory: RepositoryMemory, repo: string): RepositoryMemory {
    return { seen: memory.seen.includes(repo) ? memory.seen : [...memory.seen, repo].toSorted(), closed: [...new Set([...memory.closed, repo])].toSorted() };
}

/** Opens every discovered repository and forgets which ones were closed. */
export function scanMemory(discovered: readonly string[], memory: RepositoryMemory | undefined): RepositoryMemory {
    return { seen: [...new Set([...(memory?.seen ?? []), ...discovered])].toSorted(), closed: [] };
}

export function sameMemory(a: RepositoryMemory | undefined, b: RepositoryMemory): boolean {
    return a !== undefined && a.seen.join('\0') === b.seen.join('\0') && a.closed.join('\0') === b.closed.join('\0');
}
