import { configGet, git, type Remote, remotes } from '@ext/git/src/api';
import { type Repository, reportGitError, runGit } from '@ext/git/src/repository';
import { setting, updateSetting } from '@/lib/settings';
import { showDialog } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { showQuickPick } from '@/workbench/quickinput';
import { addRemote } from './branches';

function currentBranch(repo: Repository): string | undefined {
    const status = repo.status();
    if (!status) {
        notify.warn(`The status of '${repo.name}' is still loading. Please try again in a moment.`);
        return undefined;
    }
    if (status.branch.detached || !status.branch.head) {
        notify.warn(`Please check out a branch in '${repo.name}' to push or pull. HEAD is detached.`);
        return undefined;
    }
    return status.branch.head;
}

/** Remote and refspec of the upstream, so pushes work whatever `push.default` says. */
async function pushTarget(repo: Repository, branch: string): Promise<string[]> {
    const [remote, merge] = await Promise.all([configGet(repo.root, `branch.${branch}.remote`), configGet(repo.root, `branch.${branch}.merge`)]);
    return remote && merge ? [remote, `refs/heads/${branch}:${merge}`] : [];
}

/** Pushes the current branch to its upstream, or publishes it when it has none. */
export async function pushRepository(repo: Repository, options: { force?: boolean } = {}): Promise<void> {
    const branch = currentBranch(repo);
    if (!branch) return;
    if (!repo.status()?.branch.upstream) {
        await publishRepository(repo);
        return;
    }
    if (options.force && setting<boolean>('git.confirmForcePush')) {
        const dontAsk = "OK, Don't Ask Again";
        const result = await showDialog({
            message: 'You are about to force push your changes, this can be destructive and could inadvertently overwrite changes made by others.',
            detail: 'Are you sure to continue?',
            severity: 'warning',
            buttons: ['OK', dontAsk],
            cancel: 'Cancel',
        });
        if (!result.button) return;
        if (result.button === dontAsk) await updateSetting('git.confirmForcePush', false);
    }
    const target = await pushTarget(repo, branch);
    await runGit(repo, options.force ? 'Force Pushing' : 'Pushing', () => git(repo.root, ['push', ...(options.force ? ['--force-with-lease'] : []), ...target]));
}

export async function pullRepository(repo: Repository, rebase = false): Promise<void> {
    if (!currentBranch(repo)) return;
    if (!repo.status()?.branch.upstream) {
        notify.warn(`The branch '${repo.status()?.branch.head}' of '${repo.name}' has no remote branch to pull from.`, { actions: [{ label: 'Publish Branch', run: () => publishRepository(repo) }] });
        return;
    }
    await runGit(repo, 'Pulling', () => git(repo.root, ['pull', rebase ? '--rebase' : '--no-rebase', ...(setting<boolean>('git.replaceTagsWhenPull') ? ['--tags', '--force'] : [])]));
}

/** Pulls and then pushes, like the sync button in the status bar. */
export async function syncRepository(repo: Repository): Promise<void> {
    const branch = repo.status()?.branch;
    const head = currentBranch(repo);
    if (!head) return;
    if (!branch?.upstream) {
        await publishRepository(repo);
        return;
    }
    if (setting<boolean>('git.confirmSync')) {
        const dontShow = "OK, Don't Show Again";
        const result = await showDialog({
            message: `This action will pull and push commits from and to '${branch.upstream}'.`,
            severity: 'warning',
            buttons: ['OK', dontShow],
            cancel: 'Cancel',
        });
        if (!result.button) return;
        if (result.button === dontShow) await updateSetting('git.confirmSync', false);
    }
    const rebase = setting<boolean>('git.rebaseWhenSync');
    const target = await pushTarget(repo, head);
    await runGit(repo, 'Syncing', async () => {
        await git(repo.root, ['pull', rebase ? '--rebase' : '--no-rebase']);
        await git(repo.root, ['push', ...target]);
    });
}

/** Pushes the current branch and sets its upstream. Asks for the remote when there are several. */
export async function publishRepository(repo: Repository): Promise<void> {
    const branch = currentBranch(repo);
    if (!branch) return;
    let list: Remote[];
    try {
        list = await remotes(repo.root);
    } catch (err) {
        reportGitError(repo.name, 'Publishing', err);
        return;
    }
    if (!list.length) {
        notify.warn(`The repository '${repo.name}' has no remotes configured to publish the branch '${branch}' to.`, { actions: [{ label: 'Add Remote', primary: true, run: () => addRemote(repo) }] });
        return;
    }
    let remote = list[0].name;
    if (list.length > 1) {
        const picked = await showQuickPick({
            placeholder: `Pick a remote to publish the branch '${branch}' to:`,
            items: list.map((r) => ({ label: r.name, description: r.pushUrl || r.fetchUrl, icon: 'cloud' })),
        });
        if (!picked) return;
        remote = picked.label;
    }
    await runGit(repo, 'Publishing', () => git(repo.root, ['push', '-u', remote, branch]));
}
