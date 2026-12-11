import { dirtyDocuments, saveDocument } from '@/editor/documents';
import { commit, git, gitRaw, type RepoState } from '@ext/git/src/api';
import { isBranchProtected } from '@ext/git/src/protection';
import { type Repository, runGit } from '@ext/git/src/repository';
import { isInside, join } from '@/lib/paths';
import { call } from '@/lib/rpc';
import { setting, updateSetting } from '@/lib/settings';
import { showDialog } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { showInputBox } from '@/workbench/quickinput';
import { promptBranchName } from './branches';
import { commitMessage, groupResources, setCommitMessage } from './model';
import { pushRepository, syncRepository } from './sync';

export type CommitMode = 'default' | 'staged' | 'all' | 'amend';

async function lastCommitMessage(repo: Repository): Promise<string> {
    return (await git(repo.root, ['log', '-1', '--format=%B'])).trim();
}

/** Decides what goes into the commit. Returns undefined when the commit should not happen. */
async function resolveScope(repo: Repository, mode: CommitMode): Promise<{ all: false | 'tracked' | 'all' } | undefined> {
    const staged = groupResources(repo, 'index').length > 0;
    const changes = groupResources(repo, 'workingTree').length + groupResources(repo, 'untracked').length;
    const smartChanges = setting<string>('git.smartCommitChanges') === 'tracked' ? 'tracked' : 'all';
    const merging = repo.status()?.state === 'merging';
    if (mode === 'amend') return { all: !staged && changes && setting<boolean>('git.enableSmartCommit') ? smartChanges : false };
    if (mode === 'staged') {
        if (staged || merging) return { all: false };
        notify.info('There are no staged changes to commit.');
        return undefined;
    }
    if (mode === 'all' || !staged) {
        if (!changes && !staged) {
            if (merging) return { all: false };
            notify.info('There are no changes to commit.');
            return undefined;
        }
        if (mode === 'all') return { all: smartChanges };
        if (!setting<boolean>('git.enableSmartCommit')) {
            const result = await showDialog({
                message: 'There are no staged changes to commit.',
                detail: 'Would you like to stage all your changes and commit them directly?',
                severity: 'warning',
                buttons: ['Yes', 'Always'],
                cancel: 'Cancel',
            });
            if (!result.button) return undefined;
            if (result.button === 'Always') await updateSetting('git.enableSmartCommit', true);
        }
        return { all: smartChanges };
    }
    return { all: false };
}

async function resolveMessage(repo: Repository, amend: boolean): Promise<string | undefined> {
    const typed = commitMessage(repo).trim();
    if (typed) return typed;
    if (amend) {
        const last = await lastCommitMessage(repo);
        return (await showInputBox({ title: 'Commit (Amend)', prompt: 'Edit the message of the last commit', value: last, validate: (v) => (v.trim() ? undefined : 'Please provide a commit message') }))?.trim();
    }
    const value = await showInputBox({ placeholder: 'Message', prompt: 'Please provide a commit message' });
    return value?.trim() || undefined;
}

async function saveRepositoryDocuments(repo: Repository): Promise<void> {
    for (const doc of dirtyDocuments().filter((d) => isInside(repo.root, d.path))) await saveDocument(doc.path);
}

/**
 * Asks how to commit on a protected branch, following `git.branchProtectionPrompt`. Resolves the
 * new branch to commit to, an empty string to commit on the current branch, or undefined to cancel.
 */
async function protectedCommitTarget(repo: Repository): Promise<string | undefined> {
    const branch = repo.status()?.branch;
    if (!branch?.head || branch.detached || !isBranchProtected(repo.root, branch.head)) return '';
    const mode = setting<string>('git.branchProtectionPrompt');
    if (mode === 'alwaysCommit') return '';
    if (mode !== 'alwaysCommitToNewBranch') {
        const result = await showDialog({
            message: `You are trying to commit to the protected branch '${branch.head}' of '${repo.name}' and you might not have permission to push your commits to the remote.`,
            detail: 'How would you like to proceed?',
            severity: 'warning',
            buttons: ['Commit', 'Commit to New Branch'],
            cancel: 'Cancel',
        });
        if (!result.button) return undefined;
        if (result.button === 'Commit') return '';
    }
    return promptBranchName('Commit to New Branch');
}

/**
 * Commits like VS Code's Commit button, with smart commit, amend, branch protection and the post
 * commit command. A given `message` is used instead of the commit input, which then keeps its text.
 */
export async function commitRepository(repo: Repository, mode: CommitMode, after?: 'push' | 'sync', message?: string): Promise<boolean> {
    const state = repo.status()?.state;
    if (state && state !== 'merging' && mode !== 'amend') return continueOperation(repo);
    if (groupResources(repo, 'merge').length) {
        notify.warn(`Resolve all merge conflicts in '${repo.name}' and stage the files before committing.`);
        return false;
    }
    await saveRepositoryDocuments(repo);
    const scope = await resolveScope(repo, mode);
    if (!scope) return false;
    const amend = mode === 'amend';
    const text = message?.trim() || (await resolveMessage(repo, amend));
    if (!text) return false;
    const newBranch = amend ? '' : await protectedCommitTarget(repo);
    if (newBranch === undefined) return false;
    const done = await runGit(repo, amend ? 'Amending' : 'Committing', async () => {
        if (newBranch) await git(repo.root, ['checkout', '-q', '-b', newBranch]);
        if (scope.all === 'all') await git(repo.root, ['add', '-A', '--', '.']);
        await commit(repo.root, text, { amend, all: scope.all === 'tracked', signoff: setting<boolean>('git.alwaysSignOff') });
        return true;
    });
    if (!done) return false;
    if (message === undefined) setCommitMessage(repo, '');
    const post = after ?? setting<string>('git.postCommitCommand');
    if (post === 'push') await pushRepository(repo);
    else if (post === 'sync') await syncRepository(repo);
    return true;
}

/** Soft resets the last commit and puts its message back in the input. */
export async function undoCommit(repo: Repository): Promise<void> {
    const message = await lastCommitMessage(repo).catch(() => undefined);
    if (message === undefined) {
        notify.info('There is no commit to undo.');
        return;
    }
    const hasParent = (await gitRaw(repo.root, ['rev-parse', '--verify', '--quiet', 'HEAD~1'])).code === 0;
    const done = await runGit(repo, 'Undoing Commit', async () => {
        await git(repo.root, hasParent ? ['reset', '--soft', 'HEAD~1'] : ['update-ref', '-d', 'HEAD']);
        return true;
    });
    if (done) setCommitMessage(repo, message);
}

const CONTINUE_ARGS: Partial<Record<RepoState, string[]>> = {
    rebasing: ['rebase', '--continue'],
    cherryPicking: ['cherry-pick', '--continue'],
    reverting: ['revert', '--continue'],
};

const ABORT_ARGS: Record<RepoState, string[]> = {
    merging: ['merge', '--abort'],
    rebasing: ['rebase', '--abort'],
    cherryPicking: ['cherry-pick', '--abort'],
    reverting: ['revert', '--abort'],
    bisecting: ['bisect', 'reset'],
};

export const STATE_LABELS: Record<RepoState, string> = {
    merging: 'Merging',
    rebasing: 'Rebasing',
    cherryPicking: 'Cherry Picking',
    reverting: 'Reverting',
    bisecting: 'Bisecting',
};

/** Continues a merge, rebase, cherry pick or revert once conflicts are resolved. */
export async function continueOperation(repo: Repository): Promise<boolean> {
    const state = repo.status()?.state;
    if (!state) return false;
    if (groupResources(repo, 'merge').length) {
        notify.warn('Resolve all merge conflicts and stage the files before continuing.');
        return false;
    }
    if (state === 'merging') return commitRepository(repo, 'staged');
    const args = CONTINUE_ARGS[state];
    if (!args) return false;
    await saveRepositoryDocuments(repo);
    const done = await runGit(repo, `Continuing ${STATE_LABELS[state]}`, async () => {
        await git(repo.root, args, { env: { GIT_EDITOR: 'true' } });
        return true;
    });
    if (done) setCommitMessage(repo, '');
    return done === true;
}

export async function abortOperation(repo: Repository): Promise<void> {
    const state = repo.status()?.state;
    if (!state) return;
    const done = await runGit(repo, `Aborting ${STATE_LABELS[state]}`, async () => {
        await git(repo.root, ABORT_ARGS[state]);
        return true;
    });
    if (done) setCommitMessage(repo, '');
}

/** Puts the prepared merge message into an empty commit input, like VS Code does while merging. */
export async function prefillMergeMessage(repo: Repository): Promise<void> {
    const status = repo.status();
    if (!status || (status.state !== 'merging' && status.state !== 'cherryPicking' && status.state !== 'reverting') || commitMessage(repo)) return;
    const file = join(status.gitDir, 'MERGE_MSG');
    if (!(await call<object | null>('fs.stat', { path: file }))) return;
    const { content } = await call<{ content: string }>('fs.readFile', { path: file });
    const message = content
        .split('\n')
        .filter((line) => !line.startsWith('#'))
        .join('\n')
        .trim();
    if (message && !commitMessage(repo)) setCommitMessage(repo, message);
}
