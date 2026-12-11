import { git, type Stash, stashes } from '@ext/git/src/api';
import { type Repository, runGit } from '@ext/git/src/repository';
import { fromNow } from '@/lib/format';
import { showDialog } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { type QuickPickItem, showInputBox, showQuickPick } from '@/workbench/quickinput';
import { groupResources } from './model';

export async function stash(repo: Repository, options: { includeUntracked?: boolean; staged?: boolean } = {}): Promise<void> {
    const tracked = [...groupResources(repo, 'index'), ...groupResources(repo, 'workingTree')].filter((r) => !r.untracked);
    const untracked = [...groupResources(repo, 'workingTree'), ...groupResources(repo, 'untracked')].filter((r) => r.untracked);
    let includeUntracked = options.includeUntracked ?? false;
    if (options.staged && !groupResources(repo, 'index').length) {
        notify.info('There are no staged changes to stash.');
        return;
    }
    if (!tracked.length && !(includeUntracked && untracked.length)) {
        if (!untracked.length) {
            notify.info('There are no changes to stash.');
            return;
        }
        const include = 'Include Untracked';
        const result = await showDialog({ message: 'There are no tracked changes to stash.', detail: 'Would you like to stash the untracked files as well?', buttons: [include], cancel: 'Cancel' });
        if (result.button !== include) return;
        includeUntracked = true;
    }
    const message = await showInputBox({ title: options.staged ? 'Stash Staged' : 'Stash', placeholder: 'Stash message', prompt: 'Optionally provide a stash message' });
    if (message === undefined) return;
    const args = ['stash', 'push', ...(includeUntracked ? ['--include-untracked'] : []), ...(options.staged ? ['--staged'] : []), ...(message.trim() ? ['-m', message.trim()] : [])];
    await runGit(repo, 'Stashing', () => git(repo.root, args));
}

interface StashItem extends QuickPickItem {
    stash: Stash;
}

async function pickStash(repo: Repository, placeholder: string): Promise<Stash | undefined> {
    const list = await stashes(repo.root);
    if (!list.length) {
        notify.info('There are no stashes in the repository.');
        return undefined;
    }
    const items: StashItem[] = list.map((s) => ({ label: `#${s.index}: ${s.message}`, description: fromNow(s.time), icon: 'archive', stash: s }));
    return (await showQuickPick({ placeholder, items, matchOnDescription: true }))?.stash;
}

/** Pops, applies or drops a stash picked from a list, or the latest one. */
export async function stashAction(repo: Repository, action: 'pop' | 'apply' | 'drop', latest = false): Promise<void> {
    let target: string;
    if (latest) {
        if (!repo.status()?.stashCount) {
            notify.info('There are no stashes in the repository.');
            return;
        }
        target = 'stash@{0}';
    } else {
        const picked = await pickStash(repo, `Pick a stash to ${action}`);
        if (!picked) return;
        target = picked.ref;
        if (action === 'drop') {
            const result = await showDialog({ message: `Are you sure you want to drop the stash: ${picked.message}?`, severity: 'warning', buttons: ['Yes'], cancel: 'Cancel' });
            if (result.button !== 'Yes') return;
        }
    }
    const title = { pop: 'Popping Stash', apply: 'Applying Stash', drop: 'Dropping Stash' }[action];
    await runGit(repo, title, () => git(repo.root, ['stash', action, target]));
}
