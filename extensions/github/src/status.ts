import { fromNow } from '@/lib/format';
import { api, type CheckRun, type CommitStatus, listField, type PullRequest, paginate, type Review, repoPath } from './api';

export type Tone = 'success' | 'failure' | 'pending' | 'neutral';

export interface StatusIcon {
    icon: string;
    tone: Tone;
    label: string;
}

/** Icon for a workflow run, job, step or check run from its GitHub status and conclusion. */
export function runStatusIcon(status: string | null, conclusion: string | null): StatusIcon {
    if (status === 'in_progress') return { icon: 'sync~spin', tone: 'pending', label: 'In progress' };
    if (status === 'queued' || status === 'waiting' || status === 'requested' || status === 'pending') return { icon: 'clock', tone: 'pending', label: 'Queued' };
    switch (conclusion) {
        case 'success':
            return { icon: 'pass-filled', tone: 'success', label: 'Success' };
        case 'failure':
        case 'timed_out':
        case 'startup_failure':
            return { icon: 'error', tone: 'failure', label: conclusion === 'timed_out' ? 'Timed out' : 'Failure' };
        case 'cancelled':
            return { icon: 'circle-slash', tone: 'neutral', label: 'Cancelled' };
        case 'skipped':
            return { icon: 'debug-step-over', tone: 'neutral', label: 'Skipped' };
        case 'action_required':
            return { icon: 'warning', tone: 'pending', label: 'Action required' };
        case 'neutral':
            return { icon: 'circle-filled', tone: 'neutral', label: 'Neutral' };
        default:
            return { icon: 'circle-outline', tone: 'neutral', label: conclusion ?? status ?? 'Unknown' };
    }
}

/** `$(icon)` text for a status, used where only label syntax works, such as the status bar. */
export const iconText = (icon: StatusIcon) => `$(${icon.icon})`;

export type PrState = 'open' | 'draft' | 'merged' | 'closed';

export function prState(pr: { state: string; draft?: boolean; merged?: boolean; merged_at?: string | null; pull_request?: { merged_at?: string | null } }): PrState {
    if (pr.merged || pr.merged_at || pr.pull_request?.merged_at) return 'merged';
    if (pr.state === 'closed') return 'closed';
    return pr.draft ? 'draft' : 'open';
}

export const PR_STATE_ICON: Record<PrState, string> = {
    open: 'git-pull-request',
    draft: 'git-pull-request-draft',
    merged: 'git-merge',
    closed: 'git-pull-request-closed',
};

export const PR_STATE_LABEL: Record<PrState, string> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };

export interface CheckItem {
    name: string;
    icon: StatusIcon;
    url?: string;
    description?: string;
}

export interface ChecksSummary {
    items: CheckItem[];
    passed: number;
    failed: number;
    pending: number;
    overall: StatusIcon | undefined;
}

function statusItem(status: CommitStatus): CheckItem {
    const conclusion = status.state === 'error' ? 'failure' : status.state;
    return {
        name: status.context,
        icon: runStatusIcon(status.state === 'pending' ? 'pending' : 'completed', conclusion),
        url: status.target_url ?? undefined,
        description: status.description ?? undefined,
    };
}

/** Check runs and commit statuses of a commit, with counts per outcome. */
export async function loadChecks(ref: { owner: string; repo: string }, sha: string): Promise<ChecksSummary> {
    const base = `${repoPath(ref)}/commits/${sha}`;
    const [runs, combined] = await Promise.all([
        paginate<CheckRun>(`${base}/check-runs?per_page=100`, 300, listField<CheckRun>('check_runs')),
        api<{ statuses: CommitStatus[] }>(`${base}/status?per_page=100`),
    ]);
    const items: CheckItem[] = [
        ...runs.map((run) => ({
            name: run.app?.name && run.app.name !== 'GitHub Actions' ? `${run.app.name} / ${run.name}` : run.name,
            icon: runStatusIcon(run.status, run.conclusion),
            url: run.html_url ?? run.details_url ?? undefined,
            description: run.completed_at ? `Completed ${fromNow(Date.parse(run.completed_at) / 1000)}` : run.started_at ? `Started ${fromNow(Date.parse(run.started_at) / 1000)}` : undefined,
        })),
        ...combined.statuses.map(statusItem),
    ];
    const failed = items.filter((i) => i.icon.tone === 'failure').length;
    const pending = items.filter((i) => i.icon.tone === 'pending').length;
    const passed = items.filter((i) => i.icon.tone === 'success').length;
    let overall: StatusIcon | undefined;
    if (failed > 0) overall = { icon: 'error', tone: 'failure', label: `${failed} of ${items.length} checks failed` };
    else if (pending > 0) overall = { icon: 'sync~spin', tone: 'pending', label: `${pending} of ${items.length} checks pending` };
    else if (items.length > 0) overall = { icon: 'pass-filled', tone: 'success', label: `All ${items.length} checks passed` };
    const order: Record<string, number> = { failure: 0, pending: 1, success: 2, neutral: 3 };
    return { items: items.toSorted((a, b) => order[a.icon.tone] - order[b.icon.tone] || a.name.localeCompare(b.name)), passed, failed, pending, overall };
}

export type ReviewDecision = 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | undefined;

/** Latest meaningful review of each reviewer. Comments only count when the reviewer left nothing else. */
export function latestReviews(reviews: Review[]): Review[] {
    const byUser = new Map<string, Review>();
    for (const review of reviews) {
        const login = review.user?.login;
        if (!login || review.state === 'PENDING') continue;
        const previous = byUser.get(login);
        if (review.state === 'COMMENTED' && previous && previous.state !== 'COMMENTED') continue;
        byUser.set(login, review);
    }
    return [...byUser.values()];
}

export function reviewDecision(pr: PullRequest, reviews: Review[]): ReviewDecision {
    const latest = latestReviews(reviews);
    if (latest.some((r) => r.state === 'CHANGES_REQUESTED')) return 'CHANGES_REQUESTED';
    if (latest.some((r) => r.state === 'APPROVED')) return 'APPROVED';
    if ((pr.requested_reviewers?.length ?? 0) > 0) return 'REVIEW_REQUIRED';
    return undefined;
}

export const REVIEW_DECISION_ICON: Record<NonNullable<ReviewDecision>, StatusIcon> = {
    APPROVED: { icon: 'check', tone: 'success', label: 'Approved' },
    CHANGES_REQUESTED: { icon: 'request-changes', tone: 'failure', label: 'Changes requested' },
    REVIEW_REQUIRED: { icon: 'eye', tone: 'pending', label: 'Review required' },
};

/** Relative time of an ISO date string. */
export const ago = (iso: string | null | undefined) => (iso ? fromNow(Date.parse(iso) / 1000) : '');

/** Human readable duration between two ISO dates, like `1m 12s`. */
export function duration(start: string | null | undefined, end: string | null | undefined): string {
    if (!start) return '';
    const ms = (end ? Date.parse(end) : Date.now()) - Date.parse(start);
    const seconds = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
}
