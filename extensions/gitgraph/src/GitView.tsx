import { type Accessor, type Component, createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { type Branch, branches, tags } from '@ext/git/src/api';
import { activeRepository, fetchRepository } from '@ext/git/src/repository';
import { executeCommand } from '@/lib/commands';
import { debounce } from '@/lib/emitter';
import { fromNow } from '@/lib/format';
import { on as onEvent } from '@/lib/rpc';
import { EmptyState, type ToolbarAction, ViewSection } from '@/workbench/ui';
import { registerSidebarView, registerView } from '@/workbench/views';
import { checkoutBranch, createBranch, createTag, deleteBranch, deleteTag, mergeIntoCurrent, pushTag, renameBranch, showRefMenu } from './actions';
import { BranchBadges, decorationText } from './BranchBadges';
import { deleteAllLocalTags, deleteMergedBranches, pruneGoneBranches } from './bulk';
import { branchesContributions, refOfBranch } from './decorations';
import { findRepository, shortHash } from './git';
import { GitflowSection } from './GitflowSection';
import { GitRow, type SectionContext, SectionError, useGitData } from './GitRow';
import { GraphSection, revealInGraphSection } from './GraphSection';
import { ContributorsSection, RemotesSection, StashesSection, WorktreesSection } from './GitViewSections';

function trackDescription(branch: Branch): string {
    const parts: string[] = [];
    if (branch.ahead) parts.push(`$(arrow-up)${branch.ahead}`);
    if (branch.behind) parts.push(`$(arrow-down)${branch.behind}`);
    if (branch.gone) parts.push('upstream gone');
    else if (branch.upstream) parts.push(branch.upstream);
    return parts.join(' ');
}

interface BranchSelection {
    selected: Accessor<string | undefined>;
    select: (branch: Branch) => void;
}

function BranchRow(props: { ctx: SectionContext; branch: Branch; depth?: number; label: string; selection: BranchSelection }) {
    const root = props.ctx.root;
    const kind = () => (props.branch.remote ? 'remote' : 'branch');
    const ref = () => ({ kind: kind(), name: props.branch.name, current: props.branch.current }) as const;
    const branchRef = createMemo(() => refOfBranch(root, props.branch));
    const description = () => [props.branch.remote ? fromNow(props.branch.time) : trackDescription(props.branch), decorationText(branchRef(), 'description')].filter(Boolean).join('  ');
    const title = () => [`${props.branch.name}\n${props.branch.subject}\n${props.branch.author}, ${fromNow(props.branch.time)}`, decorationText(branchRef(), 'tooltip')].filter(Boolean).join('\n');
    return (
        <GitRow
            icon={props.branch.current ? 'check' : 'git-branch'}
            label={props.label}
            strong={props.branch.current}
            selected={props.selection.selected() === props.branch.ref}
            depth={props.depth}
            labelSuffix={<BranchBadges branch={branchRef()} />}
            description={description()}
            title={title()}
            onClick={() => props.selection.select(props.branch)}
            onDblClick={() => !props.branch.current && void checkoutBranch(root, props.branch.name, props.branch.remote)}
            onContextMenu={(e) => showRefMenu(e, root, ref(), branchRef())}
            actions={[
                { icon: 'check', title: 'Checkout', hidden: () => props.branch.current, run: () => void checkoutBranch(root, props.branch.name, props.branch.remote) },
                { icon: 'git-merge', title: 'Merge into Current Branch', hidden: () => props.branch.current, run: () => void mergeIntoCurrent(root, props.branch.name) },
                { icon: 'edit', title: 'Rename', hidden: () => props.branch.remote, run: () => void renameBranch(root, props.branch.name) },
                { icon: 'trash', title: 'Delete', hidden: () => props.branch.current, run: () => void deleteBranch(root, props.branch.name, props.branch.remote) },
                { icon: 'ellipsis', title: 'More Actions...', run: (e) => showRefMenu(e, root, ref(), branchRef()) },
            ]}
        />
    );
}

function branchesActions(root: string): ToolbarAction[] {
    const contributed = branchesContributions().map((a): ToolbarAction => ({ icon: a.icon, title: a.title, run: () => void a.run(root) }));
    return [
        { icon: 'add', title: 'Create Branch...', run: () => void createBranch(root) },
        {
            icon: 'cloud-download',
            title: 'Fetch',
            run: () => {
                const repo = findRepository(root);
                if (repo) void fetchRepository(repo);
            },
        },
        { icon: 'git-commit', title: 'Show Commit Graph', run: () => void executeCommand('git.showGraph', root) },
        { icon: 'git-pull-request-closed', title: 'Delete Merged Branches...', run: () => void deleteMergedBranches(root) },
        { icon: 'clear-all', title: 'Prune Gone Branches...', run: () => void pruneGoneBranches(root) },
        ...contributed,
    ];
}

function BranchesSection(props: { ctx: SectionContext }) {
    const data = useGitData(props.ctx, branches);
    const local = createMemo(() => (data.latest ?? []).filter((b) => !b.remote).toSorted((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name)));
    const remoteGroups = createMemo(() => Object.entries(Object.groupBy((data.latest ?? []).filter((b) => b.remote), (b) => b.ref.split('/')[2])));
    const [open, setOpen] = createSignal(new Set<string>());
    const toggle = (remote: string) => setOpen((set) => (set.has(remote) ? new Set([...set].filter((r) => r !== remote)) : new Set([...set, remote])));
    const [selected, setSelected] = createSignal<string>();
    const selection: BranchSelection = {
        selected,
        select: (branch) => {
            setSelected(branch.ref);
            revealInGraphSection(props.ctx.root, branch.hash);
        },
    };
    return (
        <ViewSection title="Branches" grow badge={local().length} actions={branchesActions(props.ctx.root)}>
            <div class="list git-list">
                <SectionError data={data} what="branches" />
                <For each={local()}>{(branch) => <BranchRow ctx={props.ctx} branch={branch} label={branch.name} selection={selection} />}</For>
                <For each={remoteGroups()}>
                    {([remote, list]) => (
                        <>
                            <GitRow icon="cloud" label={remote} twistie={open().has(remote) ? 'open' : 'closed'} description={`${list?.length ?? 0}`} onClick={() => toggle(remote)} />
                            <Show when={open().has(remote)}>
                                <For each={list}>{(branch) => <BranchRow ctx={props.ctx} branch={branch} depth={1} label={branch.name.slice(remote.length + 1)} selection={selection} />}</For>
                            </Show>
                        </>
                    )}
                </For>
            </div>
        </ViewSection>
    );
}

function TagsSection(props: { ctx: SectionContext }) {
    const data = useGitData(props.ctx, tags);
    const root = props.ctx.root;
    return (
        <ViewSection
            title="Tags"
            open={false}
            badge={data.latest?.length}
            actions={[
                { icon: 'add', title: 'Create Tag...', run: () => void createTag(root) },
                { icon: 'trash', title: 'Delete All Local Tags...', run: () => void deleteAllLocalTags(root) },
            ]}
        >
            <div class="list git-list">
                <SectionError data={data} what="tags" />
                <Show when={data.latest?.length !== 0} fallback={<EmptyState>No tags.</EmptyState>}>
                    <For each={data.latest}>
                        {(tag) => (
                            <GitRow
                                icon="tag"
                                label={tag.name}
                                description={tag.annotated && tag.subject ? tag.subject : shortHash(tag.hash)}
                                title={`${tag.name} ${shortHash(tag.hash)}\n${tag.subject}`}
                                onClick={() => void executeCommand('git.showCommit', root, tag.hash)}
                                onContextMenu={(e) => showRefMenu(e, root, { kind: 'tag', name: tag.name })}
                                actions={[
                                    { icon: 'cloud-upload', title: 'Push Tag', run: () => void pushTag(root, tag.name) },
                                    { icon: 'trash', title: 'Delete Tag', run: () => void deleteTag(root, tag.name) },
                                ]}
                            />
                        )}
                    </For>
                </Show>
            </div>
        </ViewSection>
    );
}

/** Gives a section the repository and a version that bumps whenever the repository changes. */
function RepositorySection(props: { root: string; section: Component<{ ctx: SectionContext }> }) {
    const [version, setVersion] = createSignal(0);
    const bump = debounce(() => setVersion((v) => v + 1), 300);
    onCleanup(onEvent('git.changed', () => bump()));
    onCleanup(() => bump.cancel());
    const statusKey = () => {
        const branch = findRepository(props.root)?.status()?.branch;
        return `${branch?.head}|${branch?.oid}|${branch?.ahead}|${branch?.behind}|${findRepository(props.root)?.status()?.stashCount}`;
    };
    createEffect(on(statusKey, () => bump(), { defer: true }));
    return <Dynamic component={props.section} ctx={{ root: props.root, version }} />;
}

/** A section of the active repository. It shows nothing while the folder has none. */
function repositorySection(section: Component<{ ctx: SectionContext }>): () => JSX.Element {
    return () => (
        <Show when={activeRepository()?.root} keyed>
            {(root) => <RepositorySection root={root} section={section} />}
        </Show>
    );
}

/** Shown above the sections of the Git view while the folder has no repository. */
function GitViewWelcome() {
    return (
        <Show when={!activeRepository()}>
            <EmptyState>The folder currently open doesn't have a git repository.</EmptyState>
        </Show>
    );
}

const SECTIONS: { id: string; title: string; icon: string; section: Component<{ ctx: SectionContext }> }[] = [
    { id: 'git.branches', title: 'Branches', icon: 'git-branch', section: BranchesSection },
    { id: 'git.graph', title: 'Graph', icon: 'git-commit', section: GraphSection },
    { id: 'git.tags', title: 'Tags', icon: 'tag', section: TagsSection },
    { id: 'git.stashes', title: 'Stashes', icon: 'git-stash', section: StashesSection },
    { id: 'git.remotes', title: 'Remotes', icon: 'cloud', section: RemotesSection },
    { id: 'git.worktrees', title: 'Worktrees', icon: 'worktree', section: WorktreesSection },
    { id: 'git.contributors', title: 'Contributors', icon: 'organization', section: ContributorsSection },
    { id: 'git.gitflow', title: 'Gitflow', icon: 'git-merge', section: GitflowSection },
];

/** Registers the Git view container and each of its sections as a view of its own. */
export function registerGitView(): void {
    registerSidebarView({ id: 'git', title: 'Git', icon: 'repo', order: 3, component: GitViewWelcome, hasViews: true, command: 'workbench.view.git' });
    for (const [index, { id, title, icon, section }] of SECTIONS.entries()) registerView({ id, title, icon, order: index, container: 'git', component: repositorySection(section) });
}
