import { type Accessor, createSignal, For, Show } from 'solid-js';
import { executeCommand } from '@/lib/commands';
import { loadState, saveState } from '@/lib/storage';
import { Codicon, ViewSection } from '@/workbench/ui';
import { type IssueItem, listField, type RepoRef, repoPath, type WorkflowRun } from './api';
import { openExternal } from './markdown';
import { createPagedList, type PagedList } from './paged';
import { IssueRow, LoadMoreRow, MessageRow, type PullItem, PullRow, Row, RunRow } from './rows';
import { refreshTick, session } from './state';

interface PullCategory {
    id: string;
    label: string;
    /** Search qualifiers, or undefined to list open pull requests through the pulls API, which has a far higher rate limit than search. */
    query?: string;
}

const CATEGORIES: PullCategory[] = [
    { id: 'review', label: 'Waiting For My Review', query: 'review-requested:@me' },
    { id: 'assigned', label: 'Assigned To Me', query: 'assignee:@me' },
    { id: 'created', label: 'Created By Me', query: 'author:@me' },
    { id: 'all', label: 'All Open' },
];

const EXPANDED_KEY = 'github.expandedCategories';
const [expanded, setExpanded] = createSignal<string[]>(CATEGORIES.map((c) => c.id));

export async function restoreExpandedCategories(): Promise<void> {
    setExpanded(await loadState(EXPANDED_KEY, CATEGORIES.map((c) => c.id)));
}

function toggleCategory(id: string): void {
    const next = expanded().includes(id) ? expanded().filter((e) => e !== id) : [...expanded(), id];
    setExpanded(next);
    saveState(EXPANDED_KEY, next);
}

/** Loading, error and empty messages of a paged list, plus its Load more row. */
function ListStatus<T>(props: { list: PagedList<T>; depth: number; empty: string }) {
    return (
        <>
            <Show when={props.list.loader.error()}>{(error) => <MessageRow depth={props.depth} text={error()} error />}</Show>
            <Show when={!props.list.loader.error() && props.list.loader.data() === undefined && props.list.loader.loading()}>
                <MessageRow depth={props.depth} text="Loading..." />
            </Show>
            <Show when={!props.list.loader.error() && props.list.loader.data() !== undefined && props.list.items().length === 0}>
                <MessageRow depth={props.depth} text={props.empty} />
            </Show>
            <Show when={props.list.hasMore()}>
                <LoadMoreRow depth={props.depth} loading={props.list.loadingMore()} onClick={() => void props.list.loadMore()} />
            </Show>
        </>
    );
}

function Category(props: { repo: RepoRef; category: PullCategory; tick: Accessor<number> }) {
    const open = () => expanded().includes(props.category.id);
    const path = () => {
        if (!open()) return undefined;
        if (props.category.query === undefined) return `${repoPath(props.repo)}/pulls?state=open&per_page=30`;
        const q = `repo:${props.repo.owner}/${props.repo.repo} is:pr is:open ${props.category.query}`;
        return `/search/issues?q=${encodeURIComponent(q)}&per_page=30`;
    };
    const list = createPagedList<PullItem>(path, props.category.query === undefined ? undefined : listField<PullItem>('items'), props.tick);
    return (
        <>
            <Row depth={0} twistie={open() ? 'open' : 'closed'} label={props.category.label} onClick={() => toggleCategory(props.category.id)}>
                <Show when={open() && list.loader.data()}>
                    <span class="badge gh-count">{list.loader.data()?.items.length}{list.hasMore() ? '+' : ''}</span>
                </Show>
            </Row>
            <Show when={open()}>
                <For each={list.items()}>{(pr) => <PullRow repo={props.repo} pr={pr} depth={2} />}</For>
                <ListStatus list={list} depth={2} empty="No pull requests" />
            </Show>
        </>
    );
}

function useTick(): [Accessor<number>, () => void] {
    const [local, setLocal] = createSignal(0);
    return [() => refreshTick() + local(), () => setLocal((n) => n + 1)];
}

export function PullRequestsSection(props: { repo: RepoRef }) {
    const [tick, bump] = useTick();
    return (
        <ViewSection
            title="Pull Requests"
            grow
            actions={[
                { icon: 'add', title: 'Create Pull Request', run: () => void executeCommand('github.createPullRequest') },
                { icon: 'refresh', title: 'Refresh', run: bump },
            ]}
        >
            <div class="gh-list">
                <For each={CATEGORIES}>{(category) => <Category repo={props.repo} category={category} tick={tick} />}</For>
            </div>
        </ViewSection>
    );
}

export function IssuesSection(props: { repo: RepoRef }) {
    const [tick, bump] = useTick();
    const path = () => {
        const login = session()?.login;
        return login ? `${repoPath(props.repo)}/issues?assignee=${encodeURIComponent(login)}&state=open&per_page=30` : undefined;
    };
    const list = createPagedList<IssueItem>(path, (body) => (Array.isArray(body) ? body : []).filter((i: IssueItem) => !i.pull_request), tick);
    return (
        <ViewSection
            title="Issues"
            actions={[
                { icon: 'link-external', title: 'Open Issues on GitHub', run: () => openExternal(`https://github.com/${props.repo.owner}/${props.repo.repo}/issues`) },
                { icon: 'refresh', title: 'Refresh', run: bump },
            ]}
        >
            <div class="gh-list">
                <For each={list.items()}>{(issue) => <IssueRow issue={issue} depth={0} />}</For>
                <ListStatus list={list} depth={0} empty="No open issues assigned to you" />
            </div>
        </ViewSection>
    );
}

export function ActionsSection(props: { repo: RepoRef }) {
    const [tick, bump] = useTick();
    const list = createPagedList<WorkflowRun>(() => `${repoPath(props.repo)}/actions/runs?per_page=20`, listField<WorkflowRun>('workflow_runs'), tick);
    return (
        <ViewSection
            title="Actions"
            actions={[
                { icon: 'link-external', title: 'Open Actions on GitHub', run: () => void executeCommand('github.openActions') },
                { icon: 'refresh', title: 'Refresh', run: bump },
            ]}
        >
            <div class="gh-list">
                <For each={list.items()}>{(run) => <RunRow repo={props.repo} run={run} depth={0} />}</For>
                <ListStatus list={list} depth={0} empty="No workflow runs" />
            </div>
        </ViewSection>
    );
}

export function AccountRow() {
    return (
        <Show when={session()}>
            {(state) => (
                <Row
                    depth={0}
                    icon={<img class="gh-avatar" src={state().avatarUrl} width={16} height={16} alt="" draggable={false} />}
                    label={state().login ?? ''}
                    description={state().name ?? undefined}
                    title={`Signed in to GitHub as ${state().login ?? ''} (token from ${state().source ?? 'unknown'})`}
                    onClick={() => state().login && openExternal(`https://github.com/${state().login}`)}
                >
                    <Codicon name="github" class="gh-account-icon" />
                </Row>
            )}
        </Show>
    );
}
