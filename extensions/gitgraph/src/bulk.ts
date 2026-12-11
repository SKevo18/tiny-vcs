import { branches, git, gitRaw, remotes, stashes, tags } from '@ext/git/src/api';
import { isBranchProtected } from '@ext/git/src/protection';
import { reportGitError } from '@ext/git/src/repository';
import { pluralize } from '@/lib/format';
import { basename } from '@/lib/paths';
import { confirm } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { runIn } from './git';
import { readFlowConfig } from './gitflow';

const LISTED = 12;

/** Names for a confirmation, the first dozen and a count of the rest. */
export function listNames(names: readonly string[]): string {
    const shown = names.slice(0, LISTED).join(', ');
    return names.length > LISTED ? `${shown} and ${names.length - LISTED} more` : shown;
}

/** Loads data for a bulk action. Failures are reported and resolve undefined. */
async function load<T>(root: string, title: string, task: () => Promise<T>): Promise<T | undefined> {
    try {
        return await task();
    } catch (err) {
        reportGitError(basename(root), title, err);
        return undefined;
    }
}

/** Runs `git <args> <name>...` in chunks, so long lists stay under the command line limit. */
async function inChunks(root: string, args: string[], names: string[]): Promise<void> {
    for (let i = 0; i < names.length; i += 100) await git(root, [...args, ...names.slice(i, i + 100)]);
}

export async function dropAllStashes(root: string): Promise<void> {
    const list = await load(root, 'Loading stashes', () => stashes(root));
    if (!list) return;
    if (!list.length) return void notify.info(`'${basename(root)}' has no stashes.`);
    if (!(await confirm(`Drop all ${pluralize(list.length, 'stash', 'stashes')} of '${basename(root)}'?`, 'The stashed changes are lost.', 'Drop All'))) return;
    await runIn(root, 'Dropping all stashes', () => git(root, ['stash', 'clear']));
}

export async function removeAllRemotes(root: string): Promise<void> {
    const list = await load(root, 'Loading remotes', () => remotes(root));
    if (!list) return;
    if (!list.length) return void notify.info(`'${basename(root)}' has no remotes.`);
    const names = list.map((r) => r.name);
    if (!(await confirm(`Remove all ${pluralize(names.length, 'remote')} of '${basename(root)}'?`, `${listNames(names)}. Their remote-tracking branches are deleted too.`, 'Remove All'))) return;
    await runIn(root, 'Removing all remotes', async () => {
        for (const name of names) await git(root, ['remote', 'remove', name]);
    });
}

export async function deleteAllLocalTags(root: string): Promise<void> {
    const list = await load(root, 'Loading tags', () => tags(root));
    if (!list) return;
    if (!list.length) return void notify.info(`'${basename(root)}' has no tags.`);
    const names = list.map((t) => t.name);
    if (!(await confirm(`Delete all ${pluralize(names.length, 'local tag')} of '${basename(root)}'?`, `${listNames(names)}. Tags on remotes stay.`, 'Delete All'))) return;
    await runIn(root, 'Deleting all local tags', () => inChunks(root, ['tag', '-d'], names));
}

/** Local branches merged into HEAD, except the current one, protected ones and the GitFlow main and development branches. */
async function mergedBranches(root: string): Promise<string[]> {
    const [merged, flow] = await Promise.all([git(root, ['branch', '--merged', 'HEAD', '--format=%(HEAD)%(refname:short)']), readFlowConfig(root)]);
    const keep = new Set([flow.master, flow.develop, 'main', 'master']);
    return merged
        .split('\n')
        .filter((line) => line && !line.startsWith('*'))
        .map((line) => line.slice(1))
        .filter((name) => !keep.has(name) && !isBranchProtected(root, name));
}

export async function deleteMergedBranches(root: string): Promise<void> {
    const names = await load(root, 'Finding merged branches', () => mergedBranches(root));
    if (!names) return;
    if (!names.length) return void notify.info(`'${basename(root)}' has no other branches merged into the current one.`);
    if (!(await confirm(`Delete ${pluralize(names.length, 'branch', 'branches')} of '${basename(root)}' merged into the current branch?`, listNames(names), 'Delete'))) return;
    await runIn(root, 'Deleting merged branches', () => inChunks(root, ['branch', '-d'], names));
}

/** Fetches with `--prune`, then deletes local branches whose upstream is gone after asking. */
export async function pruneGoneBranches(root: string): Promise<void> {
    const fetched = await runIn(root, 'Fetching with prune', async () => {
        const result = await gitRaw(root, ['fetch', '--all', '--prune']);
        if (result.code !== 0) notify.warn(`Fetching '${basename(root)}' failed, so the list of gone branches may be stale. ${result.stderr.trim()}`);
        return true;
    });
    if (!fetched) return;
    const list = await load(root, 'Loading branches', () => branches(root));
    if (!list) return;
    const gone = list.filter((b) => !b.remote && b.gone && !b.current).map((b) => b.name);
    if (!gone.length) return void notify.info(`'${basename(root)}' has no local branches whose upstream is gone.`);
    const detail = `${listNames(gone)}. Their remote branches were deleted. Unmerged commits stay reachable through the reflog only.`;
    if (!(await confirm(`Delete ${pluralize(gone.length, 'branch', 'branches')} of '${basename(root)}' whose upstream is gone?`, detail, 'Delete'))) return;
    await runIn(root, 'Deleting gone branches', () => inChunks(root, ['branch', '-D'], gone));
}
