import { type Accessor, createEffect, createSignal, on, onCleanup } from 'solid-js';
import { api, type IssueComment, type PullFile, type PullRequest, paginate, type Review, type ReviewComment, repoPath } from './api';
import type { PrTarget } from './actions';
import { type ChecksSummary, loadChecks } from './status';
import { createLoader, type Loader, refreshTick } from './state';

export type TimelineItem =
    | { kind: 'comment'; date: string; comment: IssueComment }
    | { kind: 'review'; date: string; review: Review; comments: ReviewComment[] }
    | { kind: 'reviewComment'; date: string; comment: ReviewComment };

export interface PullRequestData {
    target: PrTarget;
    pr: Loader<PullRequest>;
    reviews: Loader<Review[]>;
    comments: Loader<IssueComment[]>;
    reviewComments: Loader<ReviewComment[]>;
    files: Loader<PullFile[]>;
    checks: Loader<ChecksSummary>;
    /** Whether the signed-in user can push to the repository, which merging and closing need. */
    canPush: Loader<boolean>;
    reload: () => void;
}

/** Reads the page props of a pull request page. */
export function readTarget(props: Record<string, unknown>): PrTarget {
    return { owner: String(props.owner), repo: String(props.repo), number: Number(props.number) };
}

/** Loads every part of a pull request separately, so the page fills in as responses arrive. */
export function createPullRequestData(target: PrTarget, enabled: Accessor<boolean>): PullRequestData {
    const [local, setLocal] = createSignal(0);
    const tick: Accessor<number> = () => refreshTick() + local();
    const source = () => target;
    const base = repoPath(target);
    const pr = createLoader(source, () => api<PullRequest>(`${base}/pulls/${target.number}`), tick, enabled);
    const reviews = createLoader(source, () => paginate<Review>(`${base}/pulls/${target.number}/reviews?per_page=100`), tick, enabled);
    const comments = createLoader(source, () => paginate<IssueComment>(`${base}/issues/${target.number}/comments?per_page=100`, 1000), tick, enabled);
    const reviewComments = createLoader(source, () => paginate<ReviewComment>(`${base}/pulls/${target.number}/comments?per_page=100`, 1000), tick, enabled);
    const files = createLoader(source, () => paginate<PullFile>(`${base}/pulls/${target.number}/files?per_page=100`, 3000), tick, enabled);
    const headSha = () => pr.data()?.head.sha;
    const checks = createLoader(headSha, (sha) => loadChecks(target, sha), tick, enabled);
    const canPush = createLoader(source, async () => (await api<{ permissions?: { push?: boolean } }>(base)).permissions?.push === true, undefined, enabled);
    retryUnknownMergeability(pr);
    return { target, pr, reviews, comments, reviewComments, files, checks, canPush, reload: () => setLocal((n) => n + 1) };
}

/** GitHub computes mergeability in the background and reports null until it is done, so ask again shortly. */
function retryUnknownMergeability(pr: Loader<PullRequest>): void {
    let retries = 0;
    createEffect(
        on(pr.data, (data) => {
            if (!data || data.state !== 'open' || data.mergeable !== null || retries >= 3) return;
            retries += 1;
            const timer = setTimeout(() => void pr.reload(), 3000);
            onCleanup(() => clearTimeout(timer));
        }),
    );
}

/** Comments, reviews and review comments in date order. Review comments sit under their review. */
export function timeline(comments: IssueComment[], reviews: Review[], reviewComments: ReviewComment[]): TimelineItem[] {
    const byReview = Map.groupBy(reviewComments, (c) => c.pull_request_review_id ?? -1);
    const reviewIds = new Set(reviews.map((r) => r.id));
    const items: TimelineItem[] = comments.map((comment) => ({ kind: 'comment', date: comment.created_at, comment }));
    for (const review of reviews) {
        const attached = byReview.get(review.id) ?? [];
        if (review.state === 'PENDING' || (review.state === 'COMMENTED' && !review.body && attached.length === 0)) continue;
        items.push({ kind: 'review', date: review.submitted_at ?? attached[0]?.created_at ?? '', review, comments: attached });
    }
    for (const comment of reviewComments) {
        if (comment.pull_request_review_id === null || !reviewIds.has(comment.pull_request_review_id)) items.push({ kind: 'reviewComment', date: comment.created_at, comment });
    }
    return items.toSorted((a, b) => a.date.localeCompare(b.date));
}
