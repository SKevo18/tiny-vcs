import { createResource, createSignal, For, Show } from 'solid-js';
import { git, mergeDiffStats, remotes, type Stash, stashes } from '@ext/git/src/api';
import { parseRemote } from '@ext/git/src/remoteUrl';
import { executeCommand } from '@/lib/commands';
import { fromNow, pluralize } from '@/lib/format';
import { basename, dirname, join } from '@/lib/paths';
import { call } from '@/lib/rpc';
import { confirm } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { showInputBox, showQuickPick } from '@/workbench/quickinput';
import { EmptyState, ViewSection } from '@/workbench/ui';
import { openFolderInNewWindow } from '@/workspace';
import { openCommitFileDiff, showRefMenu, stashApply, stashDrop } from './actions';
import { dropAllStashes, removeAllRemotes } from './bulk';
import { contributors, runGitCommand, worktrees } from './git';
import { GitRow, type SectionContext, SectionError, useGitData } from './GitRow';

function StashRow(props: { root: string; stash: Stash }) {
    const [open, setOpen] = createSignal(false);
    const parent = () => `${props.stash.hash}^1`;
    const [files] = createResource(
        () => open() && props.stash.hash,
        async (hash) => {
            const [nameStatus, numstat] = await Promise.all([git(props.root, ['diff', '--name-status', '-z', '-M', `${hash}^1`, hash]), git(props.root, ['diff', '--numstat', '-z', '-M', `${hash}^1`, hash])]);
            return mergeDiffStats(nameStatus, numstat);
        },
    );
    return (
        <>
            <GitRow
                icon="git-stash"
                label={props.stash.message}
                description={`${props.stash.ref} ${fromNow(props.stash.time)}`}
                twistie={open() ? 'open' : 'closed'}
                onClick={() => setOpen(!open())}
                onContextMenu={(e) => showRefMenu(e, props.root, { kind: 'stash', name: props.stash.ref })}
                actions={[
                    { icon: 'git-stash-apply', title: 'Apply Stash', run: () => void stashApply(props.root, props.stash.ref) },
                    { icon: 'git-stash-pop', title: 'Pop Stash', run: () => void stashApply(props.root, props.stash.ref, true) },
                    { icon: 'trash', title: 'Drop Stash', run: () => void stashDrop(props.root, props.stash.ref) },
                ]}
            />
            <Show when={open()}>
                <For each={files.latest ?? []}>
                    {(file) => (
                        <GitRow
                            fileIcon={basename(file.path)}
                            depth={1}
                            label={basename(file.path)}
                            description={`${dirname(file.path) === '.' ? '' : dirname(file.path)}  ${file.status}`}
                            title={file.path}
                            onClick={() => void openCommitFileDiff(props.root, props.stash.hash, parent(), file, [`${props.stash.ref}^`, props.stash.ref])}
                        />
                    )}
                </For>
            </Show>
        </>
    );
}

export function StashesSection(props: { ctx: SectionContext }) {
    const data = useGitData(props.ctx, stashes);
    const stash = async () => {
        const message = await showInputBox({ prompt: 'Stash message (optional)', placeholder: 'Message' });
        if (message === undefined) return;
        await runGitCommand(props.ctx.root, 'Stashing', ['stash', 'push', '--include-untracked', ...(message ? ['-m', message] : [])]);
    };
    return (
        <ViewSection
            title="Stashes"
            badge={data.latest?.length}
            actions={[
                { icon: 'add', title: 'Stash All Changes...', run: () => void stash() },
                { icon: 'trash', title: 'Drop All Stashes...', run: () => void dropAllStashes(props.ctx.root) },
            ]}
        >
            <div class="list git-list">
                <SectionError data={data} what="stashes" />
                <Show when={data.latest?.length !== 0} fallback={<EmptyState>No stashes.</EmptyState>}>
                    <For each={data.latest}>{(s) => <StashRow root={props.ctx.root} stash={s} />}</For>
                </Show>
            </div>
        </ViewSection>
    );
}

async function addRemote(root: string): Promise<void> {
    const name = await showInputBox({ prompt: 'Remote name', value: 'origin', validate: (v) => (/^[\w.-]+$/.test(v) ? undefined : 'Not a valid remote name') });
    if (!name) return;
    const url = await showInputBox({ prompt: `URL of ${name}`, placeholder: 'git@github.com:owner/repo.git' });
    if (!url) return;
    if (await runGitCommand(root, 'Adding remote', ['remote', 'add', name, url])) await runGitCommand(root, `Fetching ${name}`, ['fetch', name]);
}

export function RemotesSection(props: { ctx: SectionContext }) {
    const data = useGitData(props.ctx, remotes);
    const root = props.ctx.root;
    const remove = async (name: string) => {
        if (await confirm(`Remove remote ${name}?`, 'Its remote-tracking branches are deleted too.', 'Remove')) await runGitCommand(root, 'Removing remote', ['remote', 'remove', name]);
    };
    const openUrl = (url: string) => {
        const web = parseRemote(url)?.web;
        if (web) void call('fs.openExternal', { target: web });
        else notify.warn(`Cannot open ${url} in a browser.`);
    };
    return (
        <ViewSection
            title="Remotes"
            open={false}
            badge={data.latest?.length}
            actions={[
                { icon: 'add', title: 'Add Remote...', run: () => void addRemote(root) },
                { icon: 'trash', title: 'Remove All Remotes...', run: () => void removeAllRemotes(root) },
            ]}
        >
            <div class="list git-list">
                <SectionError data={data} what="remotes" />
                <Show when={data.latest?.length !== 0} fallback={<EmptyState>No remotes.</EmptyState>}>
                    <For each={data.latest}>
                        {(remote) => (
                            <GitRow
                                icon="cloud"
                                label={remote.name}
                                description={remote.fetchUrl}
                                title={`${remote.name}\nfetch ${remote.fetchUrl}\npush ${remote.pushUrl}`}
                                onDblClick={() => openUrl(remote.fetchUrl)}
                                actions={[
                                    { icon: 'cloud-download', title: 'Fetch', run: () => void runGitCommand(root, `Fetching ${remote.name}`, ['fetch', '--prune', remote.name]) },
                                    { icon: 'link-external', title: 'Open in Browser', run: () => openUrl(remote.fetchUrl) },
                                    { icon: 'trash', title: 'Remove Remote', run: () => void remove(remote.name) },
                                ]}
                            />
                        )}
                    </For>
                </Show>
            </div>
        </ViewSection>
    );
}

async function addWorktree(root: string): Promise<void> {
    const branchName = await showInputBox({ prompt: 'Branch to check out in the new worktree. A missing branch is created from HEAD.', placeholder: 'feature/my-change' });
    if (!branchName) return;
    const suggested = join(dirname(root), `${basename(root)}-${branchName.replaceAll('/', '-')}`);
    const path = await showInputBox({ prompt: 'Folder of the new worktree', value: suggested });
    if (!path) return;
    const exists = (await git(root, ['branch', '--list', branchName])).trim() !== '';
    const args = exists ? ['worktree', 'add', path, branchName] : ['worktree', 'add', '-b', branchName, path];
    if (!(await runGitCommand(root, 'Adding worktree', args))) return;
    const choice = await showQuickPick({ placeholder: `Worktree created at ${path}`, items: [{ label: 'Open in New Window', icon: 'empty-window' }, { label: 'Done', icon: 'check' }] });
    if (choice?.label === 'Open in New Window') await openFolderInNewWindow(path);
}

export function WorktreesSection(props: { ctx: SectionContext }) {
    const data = useGitData(props.ctx, worktrees);
    const root = props.ctx.root;
    const remove = async (path: string) => {
        if (await confirm(`Remove the worktree at ${path}?`, 'The folder is deleted. Uncommitted changes in it block the removal.', 'Remove')) await runGitCommand(root, 'Removing worktree', ['worktree', 'remove', path]);
    };
    return (
        <ViewSection title="Worktrees" open={false} badge={data.latest?.length} actions={[{ icon: 'add', title: 'Add Worktree...', run: () => void addWorktree(root) }]}>
            <div class="list git-list">
                <For each={data.latest}>
                    {(tree) => (
                        <GitRow
                            icon={tree.main ? 'repo' : 'worktree'}
                            label={basename(tree.path)}
                            strong={tree.path === root}
                            description={[tree.branch ?? (tree.detached ? `detached ${tree.head?.slice(0, 7) ?? ''}` : ''), tree.locked ? 'locked' : '', tree.prunable ? 'prunable' : ''].filter(Boolean).join(' ')}
                            title={tree.path}
                            onDblClick={() => void openFolderInNewWindow(tree.path)}
                            actions={[
                                { icon: 'empty-window', title: 'Open in New Window', run: () => void openFolderInNewWindow(tree.path) },
                                { icon: 'trash', title: 'Remove Worktree', hidden: () => tree.main, run: () => void remove(tree.path) },
                            ]}
                        />
                    )}
                </For>
            </div>
        </ViewSection>
    );
}

export function ContributorsSection(props: { ctx: SectionContext }) {
    const data = useGitData(props.ctx, (root) => contributors(root));
    return (
        <ViewSection title="Contributors" open={false} actions={[{ icon: 'graph', title: 'Show Insights', run: () => void executeCommand('git.showInsights') }]}>
            <div class="list git-list">
                <For each={data.latest}>
                    {(person) => (
                        <GitRow
                            icon="person"
                            label={person.name}
                            description={pluralize(person.commits, 'commit')}
                            title={`${person.name} <${person.email}>`}
                            onClick={() => void executeCommand('git.showInsights')}
                        />
                    )}
                </For>
            </div>
        </ViewSection>
    );
}
