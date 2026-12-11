import { createMemo, createRoot } from 'solid-js';
import { configGet } from '@ext/git/src/api';
import { activeRepository } from '@ext/git/src/repository';
import { api, type PullRequest, type RepoRef, remoteOwner, type Review, repoPath } from './api';
import { type ChecksSummary, loadChecks, type ReviewDecision, reviewDecision } from './status';
import { branchTick, createLoader, githubRepo, refreshTick } from './state';
import { githubViewVisible } from './visibility';

export interface BranchInfo {
    ref: RepoRef;
    /** Local branch name. */
    branch: string;
    /** Upstream like `origin/feature`, when the branch tracks one. */
    upstream?: string;
}

export interface BranchPullRequest {
    pr: PullRequest;
    checks: ChecksSummary;
    review: ReviewDecision;
}

/** Owner and branch name of the pushed branch, following the upstream into forks. */
export async function headOf(info: BranchInfo): Promise<{ owner: string; branch: string }> {
    const slash = info.upstream?.indexOf('/') ?? -1;
    if (!info.upstream || slash < 0) return { owner: info.ref.owner, branch: info.branch };
    const remote = info.upstream.slice(0, slash);
    const branch = info.upstream.slice(slash + 1);
    const owner = remote === info.ref.remote ? info.ref.owner : ((await remoteOwner(info.ref.root, remote)) ?? info.ref.owner);
    return { owner, branch };
}

/** Git config key that links a local branch to the pull request it was checked out from, the same key VS Code uses. */
export const prBranchKey = (branch: string) => `branch.${branch}.github-pr-owner-number`;

/** The newest pull request whose head is the given branch, open ones first. */
export async function findPullRequest(info: BranchInfo): Promise<PullRequest | undefined> {
    const linked = /^(.+)#(.+)#(\d+)$/.exec((await configGet(info.ref.root, prBranchKey(info.branch))) ?? '');
    if (linked) return api<PullRequest>(`${repoPath({ owner: linked[1], repo: linked[2] })}/pulls/${linked[3]}`);
    const head = await headOf(info);
    const query = `head=${encodeURIComponent(`${head.owner}:${head.branch}`)}&state=all&per_page=10`;
    const list = await api<PullRequest[]>(`${repoPath(info.ref)}/pulls?${query}`);
    return list.find((pr) => pr.state === 'open') ?? list[0];
}

async function loadBranchPullRequest(info: BranchInfo): Promise<BranchPullRequest | null> {
    const pr = await findPullRequest(info);
    if (!pr) return null;
    const [checks, reviews] = await Promise.all([loadChecks(info.ref, pr.head.sha), api<Review[]>(`${repoPath(info.ref)}/pulls/${pr.number}/reviews?per_page=100`)]);
    return { pr, checks, review: reviewDecision(pr, reviews) };
}

const branchKey = (info: BranchInfo | undefined) => (info ? `${info.ref.root}\n${info.ref.owner}/${info.ref.repo}\n${info.branch}\n${info.upstream ?? ''}` : '');

export const branch = createRoot(() => {
    const info = createMemo<BranchInfo | undefined>(
        () => {
            const ref = githubRepo();
            const status = activeRepository()?.status();
            const head = status?.branch.head;
            if (!ref || !head || status.branch.detached) return undefined;
            return { ref, branch: head, upstream: status.branch.upstream };
        },
        undefined,
        { equals: (a, b) => branchKey(a) === branchKey(b) },
    );
    const pullRequest = createLoader(info, loadBranchPullRequest, () => refreshTick() + branchTick(), githubViewVisible);
    return { info, pullRequest };
});

/** Pull request of the current branch, when it has one. */
export const currentPullRequest = () => branch.pullRequest.data() ?? undefined;
