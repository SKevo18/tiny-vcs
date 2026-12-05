import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js';
import { setting } from '@/lib/settings';
import { Button, Codicon } from '@/workbench/ui';
import type { IssueComment, PullRequest, Review, ReviewComment, User } from './api';
import { addComment, type MergeMethod, mergePullRequest, setPullRequestState } from './actions';
import { Markdown } from './markdown';
import { type PullRequestData, timeline } from './prData';
import { Avatar } from './rows';
import { ago, prState } from './status';
import { session } from './state';

const REVIEW_VERB: Record<Review['state'], string> = {
    APPROVED: 'approved these changes',
    CHANGES_REQUESTED: 'requested changes',
    COMMENTED: 'reviewed',
    DISMISSED: 'left a dismissed review',
    PENDING: 'started a review',
};

const REVIEW_ICON: Record<Review['state'], string> = {
    APPROVED: 'check',
    CHANGES_REQUESTED: 'request-changes',
    COMMENTED: 'eye',
    DISMISSED: 'circle-slash',
    PENDING: 'clock',
};

function CommentCard(props: { user: User | null; date: string; action?: string; body: string | null; repoUrl: string; url?: string; icon?: string; tone?: string }) {
    return (
        <div class="gh-card">
            <div class="gh-card-header">
                <Show when={props.icon} fallback={<Avatar url={props.user?.avatar_url} size={20} />}>
                    {(icon) => <Codicon name={icon()} class={`gh-timeline-icon gh-tone-${props.tone ?? 'neutral'}`} />}
                </Show>
                <strong>{props.user?.login ?? 'ghost'}</strong>
                <span class="muted">
                    {props.action ?? 'commented'} {ago(props.date)}
                </span>
            </div>
            <Show when={props.body}>
                <Markdown class="gh-card-body" source={props.body} repoUrl={props.repoUrl} />
            </Show>
        </div>
    );
}

function ReviewThread(props: { comment: ReviewComment; repoUrl: string }) {
    const hunk = () => props.comment.diff_hunk.split('\n').slice(-4).join('\n');
    return (
        <div class="gh-thread">
            <div class="gh-thread-path">
                <Codicon name="file" /> {props.comment.path}
                <Show when={props.comment.line ?? props.comment.original_line}>{(line) => <span class="muted">:{line()}</span>}</Show>
            </div>
            <pre class="gh-hunk">{hunk()}</pre>
            <CommentCard user={props.comment.user} date={props.comment.created_at} body={props.comment.body} repoUrl={props.repoUrl} />
        </div>
    );
}

function Timeline(props: { data: PullRequestData; repoUrl: string }) {
    const items = createMemo(() => timeline(props.data.comments.data() ?? [], props.data.reviews.data() ?? [], props.data.reviewComments.data() ?? []));
    return (
        <For each={items()}>
            {(item) => (
                <Switch>
                    <Match when={item.kind === 'comment' && item}>{(c) => <CommentCard user={c().comment.user} date={c().date} body={c().comment.body} repoUrl={props.repoUrl} />}</Match>
                    <Match when={item.kind === 'review' && item}>
                        {(r) => (
                            <div class="gh-review">
                                <CommentCard
                                    user={r().review.user}
                                    date={r().date}
                                    action={REVIEW_VERB[r().review.state]}
                                    body={r().review.body}
                                    repoUrl={props.repoUrl}
                                    icon={REVIEW_ICON[r().review.state]}
                                    tone={r().review.state === 'APPROVED' ? 'success' : r().review.state === 'CHANGES_REQUESTED' ? 'failure' : 'neutral'}
                                />
                                <For each={r().comments}>{(comment) => <ReviewThread comment={comment} repoUrl={props.repoUrl} />}</For>
                            </div>
                        )}
                    </Match>
                    <Match when={item.kind === 'reviewComment' && item}>{(c) => <ReviewThread comment={c().comment} repoUrl={props.repoUrl} />}</Match>
                </Switch>
            )}
        </For>
    );
}

function mergeBlocker(pr: PullRequest, canPush: boolean | undefined): string | undefined {
    if (canPush === false) return 'You do not have write access to this repository, so you cannot merge this pull request.';
    if (pr.draft) return 'This pull request is still a draft. Mark it ready for review on GitHub before merging.';
    if (pr.mergeable === false) return 'This branch has conflicts that must be resolved before merging.';
    if (pr.mergeable_state === 'blocked') return 'Merging is blocked by branch protection, such as required reviews or checks.';
    if (pr.mergeable === null || pr.mergeable === undefined) return 'Checking whether this branch can be merged...';
    return undefined;
}

function OpenControls(props: { data: PullRequestData; pr: PullRequest; busy: boolean; run: (task: () => Promise<boolean>) => void }) {
    const [method, setMethod] = createSignal<MergeMethod>(setting<MergeMethod>('githubPullRequests.defaultMergeMethod'));
    const canPush = () => props.data.canPush.data();
    const canClose = () => canPush() === true || props.pr.user.login === session()?.login;
    return (
        <>
            <Show when={mergeBlocker(props.pr, canPush())}>{(blocker) => <p class="gh-merge-note">{blocker()}</p>}</Show>
            <div class="gh-merge-row" classList={{ 'gh-hidden': canPush() === false && !canClose() }}>
                <Show when={canPush() !== false}>
                    <select class="gh-select" value={method()} onChange={(e) => setMethod(e.currentTarget.value as MergeMethod)} aria-label="Merge method">
                        <option value="merge">Create a merge commit</option>
                        <option value="squash">Squash and merge</option>
                        <option value="rebase">Rebase and merge</option>
                    </select>
                    <Button icon="git-merge" disabled={props.busy || canPush() !== true || props.pr.draft === true || props.pr.mergeable === false} onClick={() => props.run(() => mergePullRequest(props.data.target, props.pr, method()))}>
                        Merge Pull Request
                    </Button>
                </Show>
                <span class="gh-spacer" />
                <Show when={canClose()}>
                    <Button secondary disabled={props.busy} onClick={() => props.run(() => setPullRequestState(props.data.target, 'closed'))}>
                        Close Pull Request
                    </Button>
                </Show>
            </div>
        </>
    );
}

function MergeBox(props: { data: PullRequestData; pr: PullRequest }) {
    const [busy, setBusy] = createSignal(false);
    const state = () => prState(props.pr);
    const run = async (task: () => Promise<boolean>) => {
        setBusy(true);
        try {
            if (await task()) props.data.reload();
        } finally {
            setBusy(false);
        }
    };
    return (
        <div class="gh-card gh-merge">
            <Show
                when={state() === 'open' || state() === 'draft'}
                fallback={
                    <div class="gh-merge-row">
                        <Codicon name={state() === 'merged' ? 'git-merge' : 'git-pull-request-closed'} class={`gh-state-${state()}`} />
                        <span>{state() === 'merged' ? `Merged ${ago(props.pr.merged_at)}.` : 'This pull request is closed.'}</span>
                        <Show when={state() === 'closed' && (props.data.canPush.data() || props.pr.user.login === session()?.login)}>
                            <Button secondary disabled={busy()} onClick={() => void run(() => setPullRequestState(props.data.target, 'open'))}>
                                Reopen Pull Request
                            </Button>
                        </Show>
                    </div>
                }
            >
                <OpenControls data={props.data} pr={props.pr} busy={busy()} run={(task) => void run(task)} />
            </Show>
        </div>
    );
}

function CommentBox(props: { data: PullRequestData }) {
    const [text, setText] = createSignal('');
    const [busy, setBusy] = createSignal(false);
    const submit = async () => {
        if (!text().trim()) return;
        setBusy(true);
        try {
            if (await addComment(props.data.target, text())) {
                setText('');
                props.data.reload();
            }
        } finally {
            setBusy(false);
        }
    };
    return (
        <div class="gh-comment-box">
            <textarea
                class="textarea"
                rows={4}
                placeholder="Leave a comment. Markdown is supported."
                value={text()}
                onInput={(e) => setText(e.currentTarget.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && void submit()}
            />
            <div class="gh-form-actions">
                <Button disabled={busy() || !text().trim()} onClick={() => void submit()}>
                    Comment
                </Button>
            </div>
        </div>
    );
}

export function Conversation(props: { data: PullRequestData; pr: PullRequest; repoUrl: string }) {
    const description = (): IssueComment => ({ id: 0, user: props.pr.user, body: props.pr.body ?? '*No description provided.*', created_at: props.pr.created_at, html_url: props.pr.html_url });
    return (
        <div class="gh-conversation">
            <CommentCard user={description().user} date={description().created_at} action="opened this pull request" body={description().body} repoUrl={props.repoUrl} />
            <Show when={props.data.comments.error() ?? props.data.reviews.error() ?? props.data.reviewComments.error()}>{(error) => <p class="gh-error-text">{error()}</p>}</Show>
            <Timeline data={props.data} repoUrl={props.repoUrl} />
            <MergeBox data={props.data} pr={props.pr} />
            <CommentBox data={props.data} />
        </div>
    );
}
