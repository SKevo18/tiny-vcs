import { type Branch, branches, git, gitRaw, parseGitHubRemote, type Remote, remotes } from '@ext/git/src/api';
import { activeRepository, repositories, type Repository, runGit } from '@ext/git/src/repository';
import { errorMessage } from '@/lib/format';
import { confirm, showDialog } from '@/workbench/dialog';
import { notify, withProgress } from '@/workbench/notifications';
import { showQuickPickMany } from '@/workbench/quickinput';
import type { RepoRef } from './api';
import { cachedPullRequests, defaultBranchOf, githubRepoOf, rememberPullRequests } from './branchPrs';
import { type BranchPr, headForBranch, headKey, loadHeadContext, lookupPullRequests, type PrHead } from './prLookup';
import { signedIn, signIn } from './state';

interface MergedBranch {
    branch: Branch;
    head: PrHead;
    pr: BranchPr;
    /** The local branch has commits the pull request did not merge. */
    diverged: boolean;
}

/** Local branches whose pull request is merged, except the current and the default branch. Merged answers stay cached because they never change. */
async function findMergedBranches(ref: RepoRef): Promise<MergedBranch[]> {
    const [remoteList, branchList, defaultBranch] = await Promise.all([remotes(ref.root), branches(ref.root), defaultBranchOf(ref)]);
    const context = await loadHeadContext(ref, remoteList);
    const candidates = branchList
        .filter((b) => !b.remote && !b.current && b.name !== defaultBranch)
        .flatMap((branch) => {
            const head = headForBranch(context, branch);
            return head ? [{ branch, head }] : [];
        });
    const cached = cachedPullRequests(ref.root);
    const unknown = candidates.filter((c) => {
        const pr = cached.get(headKey(c.head));
        return pr?.state !== 'merged' || pr.headSha !== c.branch.hash;
    }).map((c) => c.head);
    const fetched = await lookupPullRequests(ref, unknown, true);
    rememberPullRequests(ref.root, fetched);
    return candidates.flatMap(({ branch, head }) => {
        const pr = fetched.has(headKey(head)) ? fetched.get(headKey(head)) : cached.get(headKey(head));
        return pr?.state === 'merged' ? [{ branch, head, pr, diverged: pr.headSha !== branch.hash }] : [];
    });
}

async function pickBranches(found: MergedBranch[]): Promise<MergedBranch[] | undefined> {
    const items = found.map((entry) => ({
        label: entry.branch.name,
        description: `#${entry.pr.number} ${entry.pr.title}`,
        detail: entry.diverged ? 'Has commits that the pull request did not merge' : undefined,
        icon: 'git-merge',
        picked: true,
        entry,
    }));
    const picked = await showQuickPickMany({ title: 'Delete Branches of Merged Pull Requests', placeholder: 'Pick the local branches to delete', items, matchOnDescription: true });
    return picked?.map((item) => item.entry);
}

/** Deletes each branch on its own so one that is checked out in another worktree does not stop the rest. */
async function deleteLocal(repo: Repository, picked: MergedBranch[]): Promise<MergedBranch[]> {
    const deleted: MergedBranch[] = [];
    const failures: string[] = [];
    await runGit(repo, 'Deleting merged branches', async () => {
        for (const entry of picked) {
            const result = await gitRaw(repo.root, ['branch', '-D', entry.branch.name]);
            if (result.code === 0) deleted.push(entry);
            else failures.push(`${entry.branch.name}: ${result.stderr.trim()}`);
        }
    });
    if (failures.length > 0) notify.error(`Some branches were not deleted. ${failures.join(' ')}`, { source: repo.name });
    if (deleted.length > 0) notify.info(`Deleted ${deleted.length} branch${deleted.length === 1 ? '' : 'es'} of merged pull requests.`);
    return deleted;
}

/** Resolves the PR head to a remote, even when it was checked out under a name like `pr/42`. */
function remoteBranchOf(ref: RepoRef, entry: MergedBranch, remotes: readonly Remote[]): { remote: string; name: string } | undefined {
    const owner = entry.pr.headOwner?.toLowerCase();
    if (!owner) return undefined;
    const matching = remotes.filter((r) => parseGitHubRemote(r.fetchUrl || r.pushUrl)?.owner.toLowerCase() === owner);
    const ranked = matching.toSorted((a, b) => Number(b.name === ref.remote) - Number(a.name === ref.remote));
    const remote = ranked.find((r) => entry.branch.upstream === `${r.name}/${entry.pr.headName}`) ?? ranked[0];
    return remote ? { remote: remote.name, name: entry.pr.headName } : undefined;
}

/** Names that still exist on a remote, asked with `ls-remote` and read from remote-tracking refs when that fails. */
async function existingOnRemote(root: string, remote: Remote, names: string[]): Promise<string[]> {
    const listed = await gitRaw(root, ['ls-remote', '--heads', remote.pushUrl || remote.fetchUrl, ...names.map((n) => `refs/heads/${n}`)]);
    if (listed.code === 0) {
        const present = new Set(listed.stdout.split('\n').map((line) => line.split('\t')[1]?.slice('refs/heads/'.length)));
        return names.filter((n) => present.has(n));
    }
    const tracked = await Promise.all(names.map((n) => gitRaw(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote.name}/${n}`])));
    return names.filter((_, i) => tracked[i].code === 0);
}

async function offerRemoteDeletion(repo: Repository, ref: RepoRef, deleted: MergedBranch[]): Promise<void> {
    const [remoteList, defaultBranch] = await Promise.all([remotes(repo.root), defaultBranchOf(ref)]);
    const eligible = deleted.filter((e) => e.pr.headOwner?.toLowerCase() !== ref.owner.toLowerCase() || e.pr.headName !== defaultBranch);
    const targets = Map.groupBy(
        eligible.flatMap((entry) => remoteBranchOf(ref, entry, remoteList) ?? []),
        (target) => target.remote,
    );
    const existing = await Promise.all(
        [...targets].map(async ([remote, list]) => {
            const definition = remoteList.find((r) => r.name === remote);
            return { remote, names: definition ? await existingOnRemote(repo.root, definition, [...new Set(list.map((t) => t.name))]) : [] };
        }),
    );
    const present = existing.filter((e) => e.names.length > 0);
    const count = present.reduce((sum, e) => sum + e.names.length, 0);
    if (count === 0) return;
    const listing = present.flatMap((e) => e.names.map((n) => `${e.remote}/${n}`)).join('\n');
    const choice = await showDialog({
        message: `Also delete ${count} remote branch${count === 1 ? '' : 'es'}?`,
        detail: `These branches still exist on the remote:\n${listing}`,
        severity: 'warning',
        buttons: ['Delete Remote Branches'],
        cancel: 'Keep Them',
    });
    if (choice.button !== 'Delete Remote Branches') return;
    await runGit(repo, 'Deleting remote branches', async () => {
        for (const { remote, names } of present) await git(repo.root, ['push', remote, '--delete', ...names]);
    });
}

/** `github.deleteMergedPrBranches`. Finds local branches whose pull request is merged and deletes the picked ones. */
export async function deleteMergedPrBranches(root?: string): Promise<void> {
    const repo = typeof root === 'string' ? repositories().find((r) => r.root === root) : activeRepository();
    if (!repo) return void notify.warn('Open a folder with a git repository to delete merged branches.');
    if (!signedIn() && !(await signIn(false)).authenticated) return void notify.warn('Sign in to GitHub to find merged pull requests.');
    const ref = await githubRepoOf(repo.root);
    if (!ref) return void notify.warn(`No remote of ${repo.name} points at github.com.`);
    let found: MergedBranch[];
    try {
        found = await withProgress('Looking for merged pull requests', () => findMergedBranches(ref));
    } catch (err) {
        return void notify.error(errorMessage(err), { source: 'GitHub' });
    }
    if (found.length === 0) return void notify.info('No local branch has a merged pull request.');
    const picked = await pickBranches(found);
    if (!picked?.length) return;
    const diverged = picked.filter((entry) => entry.diverged).map((entry) => entry.branch.name);
    if (diverged.length > 0 && !(await confirm('Delete branches with commits outside their pull request?', diverged.join('\n'), 'Delete Branches'))) return;
    const deleted = await deleteLocal(repo, picked);
    if (deleted.length > 0) await offerRemoteDeletion(repo, ref, deleted);
}
