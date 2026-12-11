import { For, type JSX, Show } from 'solid-js';
import { dirname } from '@/lib/paths';
import { notify } from '@/workbench/notifications';
import { Codicon, FileIcon } from '@/workbench/ui';
import type { PullFile, PullRequest } from './api';
import { openPullFileDiff } from './diff';
import { openExternal } from './markdown';
import type { PullRequestData } from './prData';
import { Avatar, StatusGlyph } from './rows';
import { latestReviews, REVIEW_DECISION_ICON } from './status';

const FILE_STATUS: Record<PullFile['status'], { letter: string; tone: string }> = {
    added: { letter: 'A', tone: 'added' },
    removed: { letter: 'D', tone: 'deleted' },
    modified: { letter: 'M', tone: 'modified' },
    renamed: { letter: 'R', tone: 'renamed' },
    copied: { letter: 'C', tone: 'added' },
    changed: { letter: 'T', tone: 'modified' },
    unchanged: { letter: 'U', tone: 'modified' },
};

export function Files(props: { data: PullRequestData; pr: PullRequest }) {
    const open = (file: PullFile, preview: boolean) => openPullFileDiff(props.data.target, props.pr, file, preview).catch((err: unknown) => notify.error(err, { source: 'GitHub' }));
    return (
        <div class="gh-files">
            <Show when={props.data.files.error()}>{(error) => <p class="gh-error-text">{error()}</p>}</Show>
            <Show when={!props.data.files.data() && props.data.files.loading()}>
                <p class="muted">Loading files...</p>
            </Show>
            <For each={props.data.files.data()}>
                {(file) => {
                    const name = file.filename.split('/').at(-1) ?? file.filename;
                    const status = FILE_STATUS[file.status];
                    return (
                        <div class="list-row gh-file-row" title={file.filename} onClick={() => void open(file, true)} onDblClick={() => void open(file, false)}>
                            <FileIcon name={name} />
                            <span class="gh-file-name">{name}</span>
                            <span class="gh-row-description">{dirname(file.filename) === '.' ? '' : dirname(file.filename)}</span>
                            <span class="gh-diffstat">
                                <span class="gh-additions">+{file.additions}</span> <span class="gh-deletions">-{file.deletions}</span>
                            </span>
                            <span class={`gh-file-status gh-file-${status.tone}`}>{status.letter}</span>
                        </div>
                    );
                }}
            </For>
        </div>
    );
}

export function Checks(props: { data: PullRequestData }) {
    return (
        <div class="gh-checks">
            <Show when={props.data.checks.error()}>{(error) => <p class="gh-error-text">{error()}</p>}</Show>
            <Show when={props.data.checks.data()?.items.length === 0}>
                <p class="muted">No checks reported for the head commit.</p>
            </Show>
            <For each={props.data.checks.data()?.items}>
                {(check) => (
                    <div class="list-row gh-check-row" title={check.url ?? check.name} onClick={() => check.url && openExternal(check.url)}>
                        <StatusGlyph status={check.icon} />
                        <span class="gh-row-label">{check.name}</span>
                        <span class="gh-row-description">{check.description ?? check.icon.label}</span>
                        <Show when={check.url}>
                            <Codicon name="link-external" class="gh-row-trailing" />
                        </Show>
                    </div>
                )}
            </For>
        </div>
    );
}

export function SidebarGroup(props: { title: string; children: JSX.Element }) {
    return (
        <div class="gh-side-group">
            <h3>{props.title}</h3>
            {props.children}
        </div>
    );
}

export function Sidebar(props: { data: PullRequestData; pr: PullRequest }) {
    const reviewers = () => {
        const latest = latestReviews(props.data.reviews.data() ?? []);
        const reviewed = new Set(latest.map((r) => r.user?.login));
        const pending = (props.pr.requested_reviewers ?? []).filter((u) => !reviewed.has(u.login)).map((user) => ({ user, state: 'REVIEW_REQUIRED' as const }));
        const done = latest.map((r) => ({ user: r.user, state: r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED' ? r.state : ('COMMENTED' as const) }));
        return [...pending, ...done];
    };
    return (
        <aside class="gh-sidebar">
            <SidebarGroup title="Reviewers">
                <Show when={reviewers().length > 0} fallback={<p class="muted">No reviewers</p>}>
                    <For each={reviewers()}>
                        {(reviewer) => (
                            <div class="gh-side-row">
                                <Avatar url={reviewer.user?.avatar_url} />
                                <span class="gh-row-label">{reviewer.user?.login ?? 'ghost'}</span>
                                <Show when={reviewer.state !== 'COMMENTED' && REVIEW_DECISION_ICON[reviewer.state as keyof typeof REVIEW_DECISION_ICON]} fallback={<Codicon name="comment" class="gh-tone-neutral" title="Commented" />}>
                                    {(icon) => <StatusGlyph status={icon()} />}
                                </Show>
                            </div>
                        )}
                    </For>
                </Show>
            </SidebarGroup>
            <SidebarGroup title="Assignees">
                <Show when={(props.pr.assignees?.length ?? 0) > 0} fallback={<p class="muted">No one assigned</p>}>
                    <For each={props.pr.assignees}>
                        {(user) => (
                            <div class="gh-side-row">
                                <Avatar url={user.avatar_url} />
                                <span class="gh-row-label">{user.login}</span>
                            </div>
                        )}
                    </For>
                </Show>
            </SidebarGroup>
            <SidebarGroup title="Labels">
                <Show when={props.pr.labels.length > 0} fallback={<p class="muted">None yet</p>}>
                    <div class="gh-labels">
                        <For each={props.pr.labels}>
                            {(label) => (
                                <span class="gh-label" title={label.description ?? label.name}>
                                    <span class="gh-label-dot" style={{ background: `#${label.color}` }} />
                                    {label.name}
                                </span>
                            )}
                        </For>
                    </div>
                </Show>
            </SidebarGroup>
        </aside>
    );
}

