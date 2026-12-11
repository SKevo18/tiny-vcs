import { openFile } from '@/editor/editors';
import { git } from '@ext/git/src/api';
import { discoverRepositories, fetchRepository, type Repository, repositories, repositoryFor } from '@ext/git/src/repository';
import { type Command, registerCommands } from '@/lib/commands';
import { errorMessage } from '@/lib/format';
import { basename, join, relative } from '@/lib/paths';
import { setting } from '@/lib/settings';
import { notify, withProgress } from '@/workbench/notifications';
import { showInputBox } from '@/workbench/quickinput';
import { pickFolder, switchWorkspace, workspaceRoot } from '@/workspace';
import { addRemote, cherryPick, checkout, createBranch, createTag, deleteBranch, deleteTag, mergeBranch, pushTags, rebaseBranch, removeRemote, renameBranch } from './branches';
import { abortOperation, type CommitMode, commitRepository, continueOperation, undoCommit } from './commit';
import { groupResources, type Resource } from './model';
import { addToGitignore, argumentPaths, discardAll, discardResources, openChange, resourcesFor, stageResources, targetRepository, unstageResources } from './operations';
import { stash, stashAction } from './stash';
import { publishRepository, pullRepository, pushRepository, syncRepository } from './sync';

/** Wraps a command that needs a repository. Does nothing while another operation runs on it. */
function onRepo(run: (repo: Repository) => unknown): () => unknown {
    return () => {
        const repo = targetRepository();
        if (repo && !repo.operation()) return run(repo);
        return undefined;
    };
}

function resourcesFromArgs(arg: unknown): Resource[] {
    return resourcesFor(argumentPaths(arg));
}

async function initRepository(): Promise<void> {
    const root = workspaceRoot() ?? (await pickFolder());
    if (!root) return;
    try {
        await withProgress('Initializing Repository', () => git(root, ['init', '-b', setting<string>('git.defaultBranchName') || 'main']));
    } catch (err) {
        notify.error(`Git: ${errorMessage(err)}`);
        return;
    }
    if (workspaceRoot()) await discoverRepositories();
    else await switchWorkspace(root);
}

async function cloneRepository(): Promise<void> {
    const url = (await showInputBox({ title: 'Clone Repository', placeholder: 'Repository URL', prompt: 'Provide the repository URL', validate: (v) => (v.trim() ? undefined : 'Please provide a URL') }))?.trim();
    if (!url) return;
    const parent = await pickFolder();
    if (!parent) return;
    const name = basename(url.replace(/[\\/]+$/, '')).replace(/\.git$/, '') || 'repository';
    try {
        await withProgress(`Cloning ${url}`, () => git(parent, ['clone', url, name]));
    } catch (err) {
        notify.error(`Git: ${errorMessage(err)}`);
        return;
    }
    await switchWorkspace(join(parent, name));
}

async function ignorePaths(arg: unknown): Promise<void> {
    const paths = argumentPaths(arg);
    const repo = repositoryFor(paths[0]);
    if (!repo) {
        notify.info('The file is not in a git repository.');
        return;
    }
    await addToGitignore(
        repo,
        paths.map((p) => relative(repo.root, p) ?? '').filter(Boolean),
    );
}

async function openChangeOf(arg: unknown): Promise<void> {
    const resources = resourcesFromArgs(arg);
    const resource = resources.find((r) => r.group === 'workingTree') ?? resources[0];
    if (resource) await openChange(resource);
    else notify.info('The file has no changes.');
}

async function openFileOf(arg: unknown): Promise<void> {
    const path = argumentPaths(arg)[0];
    if (path) await openFile(path);
}

const commit = (mode: CommitMode, after?: 'push' | 'sync') => onRepo((repo) => commitRepository(repo, mode, after));

function commitCommands(): Command[] {
    return [
        { id: 'git.commit', title: 'Commit', category: 'Git', icon: 'check', run: commit('default') },
        { id: 'git.commitStaged', title: 'Commit Staged', category: 'Git', run: commit('staged') },
        { id: 'git.commitAll', title: 'Commit All', category: 'Git', run: commit('all') },
        { id: 'git.commitAmend', title: 'Commit (Amend)', category: 'Git', run: commit('amend') },
        { id: 'git.commitAndPush', title: 'Commit and Push', category: 'Git', run: commit('default', 'push') },
        { id: 'git.commitAndSync', title: 'Commit and Sync', category: 'Git', run: commit('default', 'sync') },
        { id: 'git.undoCommit', title: 'Undo Last Commit', category: 'Git', run: onRepo(undoCommit) },
        { id: 'git.continueOperation', title: 'Continue Merge or Rebase', category: 'Git', run: onRepo(continueOperation) },
        { id: 'git.abortOperation', title: 'Abort Merge or Rebase', category: 'Git', run: onRepo(abortOperation) },
    ];
}

function changeCommands(): Command[] {
    return [
        { id: 'git.stage', title: 'Stage Changes', category: 'Git', icon: 'add', run: (arg?: string | string[]) => stageResources(resourcesFromArgs(arg).filter((r) => r.group !== 'index')) },
        { id: 'git.unstage', title: 'Unstage Changes', category: 'Git', icon: 'remove', run: (arg?: string | string[]) => unstageResources(resourcesFromArgs(arg).filter((r) => r.group === 'index')) },
        { id: 'git.stageAll', title: 'Stage All Changes', category: 'Git', run: onRepo((repo) => stageResources([...groupResources(repo, 'merge'), ...groupResources(repo, 'workingTree'), ...groupResources(repo, 'untracked')])) },
        { id: 'git.unstageAll', title: 'Unstage All Changes', category: 'Git', run: onRepo((repo) => unstageResources(groupResources(repo, 'index'))) },
        { id: 'git.clean', title: 'Discard Changes', category: 'Git', icon: 'discard', run: (arg?: string | string[]) => discardResources(resourcesFromArgs(arg)) },
        { id: 'git.discardAll', title: 'Discard All Changes', category: 'Git', run: onRepo((repo) => discardAll([...groupResources(repo, 'workingTree'), ...groupResources(repo, 'untracked')])) },
        { id: 'git.openChange', title: 'Open Changes', category: 'Git', icon: 'git-compare', run: (arg?: string) => openChangeOf(arg) },
        { id: 'git.openFile', title: 'Open File', category: 'Git', icon: 'go-to-file', run: (arg?: string) => openFileOf(arg) },
        { id: 'git.ignore', title: 'Add to .gitignore', category: 'Git', run: (arg?: string | string[]) => ignorePaths(arg) },
        { id: 'git.refresh', title: 'Refresh', category: 'Git', icon: 'refresh', run: () => Promise.all(repositories().map((r) => r.refreshNow())) },
        { id: 'git.init', title: 'Initialize Repository', category: 'Git', run: initRepository },
        { id: 'git.clone', title: 'Clone', category: 'Git', run: cloneRepository },
    ];
}

function remoteCommands(): Command[] {
    return [
        { id: 'git.push', title: 'Push', category: 'Git', run: onRepo((repo) => pushRepository(repo)) },
        { id: 'git.pushForce', title: 'Push (Force)', category: 'Git', run: onRepo((repo) => pushRepository(repo, { force: true })) },
        { id: 'git.pull', title: 'Pull', category: 'Git', run: onRepo((repo) => pullRepository(repo)) },
        { id: 'git.pullRebase', title: 'Pull (Rebase)', category: 'Git', run: onRepo((repo) => pullRepository(repo, true)) },
        { id: 'git.fetch', title: 'Fetch', category: 'Git', run: onRepo((repo) => fetchRepository(repo)) },
        { id: 'git.sync', title: 'Sync', category: 'Git', icon: 'sync', run: onRepo(syncRepository) },
        { id: 'git.publish', title: 'Publish Branch...', category: 'Git', icon: 'cloud-upload', run: onRepo(publishRepository) },
        { id: 'git.pushTags', title: 'Push Tags', category: 'Git', run: onRepo(pushTags) },
        { id: 'git.addRemote', title: 'Add Remote...', category: 'Git', run: onRepo(addRemote) },
        { id: 'git.removeRemote', title: 'Remove Remote', category: 'Git', run: onRepo(removeRemote) },
    ];
}

function branchCommands(): Command[] {
    return [
        { id: 'git.checkout', title: 'Checkout to...', category: 'Git', run: onRepo(checkout) },
        { id: 'git.branch', title: 'Create Branch...', category: 'Git', run: onRepo((repo) => createBranch(repo)) },
        { id: 'git.branchFrom', title: 'Create Branch From...', category: 'Git', run: onRepo((repo) => createBranch(repo, true)) },
        { id: 'git.deleteBranch', title: 'Delete Branch...', category: 'Git', run: onRepo(deleteBranch) },
        { id: 'git.renameBranch', title: 'Rename Branch...', category: 'Git', run: onRepo(renameBranch) },
        { id: 'git.merge', title: 'Merge...', category: 'Git', run: onRepo(mergeBranch) },
        { id: 'git.rebase', title: 'Rebase Branch...', category: 'Git', run: onRepo(rebaseBranch) },
        { id: 'git.cherryPick', title: 'Cherry Pick...', category: 'Git', run: onRepo(cherryPick) },
        { id: 'git.createTag', title: 'Create Tag', category: 'Git', run: onRepo(createTag) },
        { id: 'git.deleteTag', title: 'Delete Tag', category: 'Git', run: onRepo(deleteTag) },
    ];
}

function stashCommands(): Command[] {
    return [
        { id: 'git.stash', title: 'Stash', category: 'Git', run: onRepo((repo) => stash(repo)) },
        { id: 'git.stashIncludeUntracked', title: 'Stash (Include Untracked)', category: 'Git', run: onRepo((repo) => stash(repo, { includeUntracked: true })) },
        { id: 'git.stashStaged', title: 'Stash Staged', category: 'Git', run: onRepo((repo) => stash(repo, { staged: true })) },
        { id: 'git.stashPop', title: 'Pop Stash...', category: 'Git', run: onRepo((repo) => stashAction(repo, 'pop')) },
        { id: 'git.stashPopLatest', title: 'Pop Latest Stash', category: 'Git', run: onRepo((repo) => stashAction(repo, 'pop', true)) },
        { id: 'git.stashApply', title: 'Apply Stash...', category: 'Git', run: onRepo((repo) => stashAction(repo, 'apply')) },
        { id: 'git.stashApplyLatest', title: 'Apply Latest Stash', category: 'Git', run: onRepo((repo) => stashAction(repo, 'apply', true)) },
        { id: 'git.stashDrop', title: 'Drop Stash...', category: 'Git', run: onRepo((repo) => stashAction(repo, 'drop')) },
    ];
}

export function registerScmCommands(): void {
    registerCommands([...commitCommands(), ...changeCommands(), ...remoteCommands(), ...branchCommands(), ...stashCommands()]);
}
