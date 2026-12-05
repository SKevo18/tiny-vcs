import { createSignal } from 'solid-js';
import { globToRegExp } from '@/lib/glob';
import { setting } from '@/lib/settings';

/** Says whether another extension considers a branch protected, like GitHub branch protection rules. */
export type BranchProtectionSource = (repo: string, branch: string) => boolean;

const [sources, setSources] = createSignal<readonly BranchProtectionSource[]>([]);

/** Adds a source of protected branches. Sources may read Solid signals. Returns the unregister function. */
export function registerBranchProtectionSource(source: BranchProtectionSource): () => void {
    setSources((list) => [...list, source]);
    return () => setSources((list) => list.filter((s) => s !== source));
}

/** True when a `git.branchProtection` entry, a branch name or glob, matches the branch. */
export function matchesBranchProtection(branch: string, patterns: readonly string[]): boolean {
    return patterns.some((pattern) => pattern === branch || globToRegExp(pattern).test(branch));
}

/** Whether committing on `branch` should prompt. Reactive. */
export function isBranchProtected(repo: string, branch: string | undefined): boolean {
    if (!branch) return false;
    const patterns = setting<string[]>('git.branchProtection') ?? [];
    return matchesBranchProtection(branch, patterns) || sources().some((source) => source(repo, branch));
}
