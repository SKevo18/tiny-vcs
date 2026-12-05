import { createSignal } from 'solid-js';
import { git, gitRaw } from '@ext/git/src/api';
import { type Repository, repositories, reportGitError, runGit } from '@ext/git/src/repository';
import { basename } from '@/lib/paths';
import { withProgress } from '@/workbench/notifications';

export const shortHash = (hash: string) => hash.slice(0, 7);

const [gitViewTick, setGitViewTick] = createSignal(0);
export { gitViewTick };

/** Reloads the Git view sections. Git config changes, like GitFlow settings, fire no change event. */
export function refreshGitView(): void {
    setGitViewTick((t) => t + 1);
}

/**
 * Runs a git operation on the repository at `root` with progress, error notification and a status
 * refresh. Falls back to a plain progress task when the folder is not a discovered repository.
 */
export async function runIn<T>(root: string, title: string, task: () => Promise<T>): Promise<T | undefined> {
    const repo = findRepository(root);
    try {
        if (repo) return await runGit(repo, title, task);
        return await withProgress(`${title} (${basename(root)})`, task);
    } catch (err) {
        reportGitError(basename(root), title, err);
        return undefined;
    } finally {
        refreshGitView();
    }
}

/** Runs one git command through {@link runIn}. Resolves true when it succeeded. */
export async function runGitCommand(root: string, title: string, args: string[]): Promise<boolean> {
    return (await runIn(root, title, () => git(root, args))) !== undefined;
}

export function findRepository(root: string): Repository | undefined {
    return repositories().find((r) => r.root === root);
}

/** Paths with unresolved merge conflicts. */
export async function conflictedFiles(root: string): Promise<string[]> {
    const result = await gitRaw(root, ['diff', '--name-only', '--diff-filter=U']);
    return result.stdout.split('\n').filter(Boolean);
}

export interface Worktree {
    path: string;
    head?: string;
    branch?: string;
    detached: boolean;
    bare: boolean;
    locked: boolean;
    prunable: boolean;
    main: boolean;
}

export function parseWorktrees(porcelain: string): Worktree[] {
    return porcelain
        .split(/\n\n+/)
        .filter((block) => block.trim())
        .map((block, index) => {
            const tree: Worktree = { path: '', detached: false, bare: false, locked: false, prunable: false, main: index === 0 };
            for (const line of block.split('\n')) {
                const [key, ...rest] = line.split(' ');
                const value = rest.join(' ');
                if (key === 'worktree') tree.path = value;
                else if (key === 'HEAD') tree.head = value;
                else if (key === 'branch') tree.branch = value.replace(/^refs\/heads\//, '');
                else if (key === 'detached') tree.detached = true;
                else if (key === 'bare') tree.bare = true;
                else if (key === 'locked') tree.locked = true;
                else if (key === 'prunable') tree.prunable = true;
            }
            return tree;
        });
}

export async function worktrees(root: string): Promise<Worktree[]> {
    return parseWorktrees(await git(root, ['worktree', 'list', '--porcelain']));
}

export interface Contributor {
    name: string;
    email: string;
    commits: number;
}

export async function contributors(root: string, limit = 20): Promise<Contributor[]> {
    const result = await gitRaw(root, ['shortlog', '-sne', 'HEAD']);
    if (result.code !== 0) return [];
    return result.stdout
        .split('\n')
        .map((line) => /^\s*(\d+)\s+(.*?)\s+<([^>]*)>\s*$/.exec(line))
        .filter((m) => m !== null)
        .map((m) => ({ commits: Number(m[1]), name: m[2], email: m[3] }))
        .slice(0, limit);
}

/** Browser URL of a remote, converting scp-like and ssh URLs to https. */
export function remoteWebUrl(url: string): string | undefined {
    const trimmed = url.trim().replace(/\.git$/, '');
    const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(trimmed);
    if (scp) return `https://${scp[1]}/${scp[2]}`;
    const ssh = /^ssh:\/\/(?:[\w.-]+@)?([\w.-]+)(?::\d+)?\/(.+)$/.exec(trimmed);
    if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
    if (/^https?:\/\//.test(trimmed)) return trimmed.replace(/\/\/[^@/]+@/, '//');
    return undefined;
}
