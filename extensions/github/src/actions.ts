import { git, gitRaw } from '@ext/git/src/api';
import { activeRepository, repositories, type Repository, runGit } from '@ext/git/src/repository';
import { errorMessage } from '@/lib/format';
import { setting } from '@/lib/settings';
import { confirm } from '@/workbench/dialog';
import { notify, withProgress } from '@/workbench/notifications';
import { api, type PullRequest, type RepoRef, repoPath } from './api';
import { prBranchKey } from './branch';
import { githubRepo, refreshAll } from './state';

export interface PrTarget {
    owner: string;
    repo: string;
    number: number;
}

const sameRepo = (a: { owner: string; repo: string }, b: { owner: string; repo: string }) => a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();

/** The local clone of the target repository, when the workspace has one. */
export function localRepo(target: { owner: string; repo: string }): RepoRef | undefined {
    const ref = githubRepo();
    return ref && sameRepo(ref, target) ? ref : undefined;
}

export function repositoryOf(ref: RepoRef): Repository | undefined {
    return repositories().find((r) => r.root === ref.root);
}

/** Runs a GitHub write request with a progress spinner and a notification on failure. */
export async function mutate<T>(title: string, task: () => Promise<T>): Promise<T | undefined> {
    try {
        const result = await withProgress(title, task);
        refreshAll();
        return result;
    } catch (err) {
        notify.error(errorMessage(err), { source: 'GitHub' });
        return undefined;
    }
}

async function branchExists(root: string, name: string): Promise<boolean> {
    return (await gitRaw(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0;
}

async function checkoutSameRepo(local: RepoRef, pr: PullRequest): Promise<void> {
    const name = pr.head.ref;
    const tracking = `refs/remotes/${local.remote}/${name}`;
    await git(local.root, ['fetch', local.remote, `+refs/heads/${name}:${tracking}`]);
    if (await branchExists(local.root, name)) {
        await git(local.root, ['checkout', name]);
        await gitRaw(local.root, ['merge', '--ff-only', `${local.remote}/${name}`]);
    } else {
        await git(local.root, ['checkout', '-b', name, '--track', `${local.remote}/${name}`]);
    }
}

async function checkoutFork(local: RepoRef, pr: PullRequest): Promise<void> {
    const name = `pr/${pr.number}`;
    const current = (await git(local.root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    if (current === name) {
        await git(local.root, ['pull', '--ff-only', local.remote, `pull/${pr.number}/head`]);
        return;
    }
    await git(local.root, ['fetch', local.remote, `+pull/${pr.number}/head:${name}`]);
    await git(local.root, ['config', prBranchKey(name), `${local.owner}#${local.repo}#${pr.number}`]);
    await git(local.root, ['checkout', name]);
}

/** Checks out the head branch of a pull request, or `pr/N` for pull requests from forks. */
export async function checkoutPullRequest(target: PrTarget, pr?: PullRequest): Promise<void> {
    const local = localRepo(target);
    const repo = local && repositoryOf(local);
    if (!local || !repo) {
        notify.warn(`Open a clone of ${target.owner}/${target.repo} to check out its pull requests.`);
        return;
    }
    const details = pr ?? (await api<PullRequest>(`${repoPath(target)}/pulls/${target.number}`));
    const fromFork = details.head.repo?.full_name.toLowerCase() !== details.base.repo?.full_name.toLowerCase();
    await runGit(repo, `Checking out #${target.number}`, () => (fromFork ? checkoutFork(local, details) : checkoutSameRepo(local, details)));
    refreshAll();
}

/** Pulls the current branch after a merge, following `githubPullRequests.pullBranch`. */
async function pullAfterMerge(pr: PullRequest): Promise<void> {
    const mode = setting<string>('githubPullRequests.pullBranch');
    const repo = activeRepository();
    const head = repo?.status()?.branch;
    if (mode === 'never' || !repo || !head?.upstream || (head.head !== pr.base.ref && head.head !== pr.head.ref)) return;
    if (mode === 'prompt' && !(await confirm(`Pull ${head.head} now that #${pr.number} is merged?`, undefined, 'Pull'))) return;
    await runGit(repo, 'Pulling', () => git(repo.root, ['pull', '--ff-only']));
}

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export async function mergePullRequest(target: PrTarget, pr: PullRequest, method: MergeMethod): Promise<boolean> {
    const label = { merge: 'Create a merge commit', squash: 'Squash and merge', rebase: 'Rebase and merge' }[method];
    const ok = await confirm(`Merge pull request #${pr.number} into ${pr.base.ref}?`, `${label}. This changes ${target.owner}/${target.repo} on GitHub.`, 'Merge');
    if (!ok) return false;
    const body: Record<string, unknown> = { merge_method: method, sha: pr.head.sha };
    if (method === 'squash') body.commit_title = `${pr.title} (#${pr.number})`;
    const result = await mutate(`Merging #${pr.number}`, () => api<{ merged: boolean; message: string }>(`${repoPath(target)}/pulls/${pr.number}/merge`, { method: 'PUT', body }));
    if (!result) return false;
    notify.info(result.message || `Merged #${pr.number}.`);
    await pullAfterMerge(pr);
    return true;
}

export async function setPullRequestState(target: PrTarget, state: 'open' | 'closed'): Promise<boolean> {
    if (state === 'closed' && !(await confirm(`Close pull request #${target.number}?`, undefined, 'Close Pull Request'))) return false;
    const verb = state === 'closed' ? 'Closing' : 'Reopening';
    return (await mutate(`${verb} #${target.number}`, () => api(`${repoPath(target)}/pulls/${target.number}`, { method: 'PATCH', body: { state } }))) !== undefined;
}

export async function addComment(target: PrTarget, body: string): Promise<boolean> {
    return (await mutate(`Commenting on #${target.number}`, () => api(`${repoPath(target)}/issues/${target.number}/comments`, { method: 'POST', body: { body } }))) !== undefined;
}
