import type { ScmApi } from '@ext/scm/src/api';
import { branches, git, gitRaw, hasHead } from '@ext/git/src/api';
import { repositories, type Repository, runGit } from '@ext/git/src/repository';
import { errorMessage } from '@/lib/format';
import { setting } from '@/lib/settings';
import { confirm } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { showInputBox } from '@/workbench/quickinput';
import type { RepoRef } from './api';
import { defaultBranchOf, githubRepoOf } from './branchPrs';
import { openCreatePullRequestPage } from './pages';
import { refreshAll } from './state';

const INVALID_BRANCH = /(^[./-])|\.\.|[\s~^:?*[\\]|@\{|\.lock$|\/$|\.$|\/\.|^@$/;
const MAX_SLUG = 48;

/** A branch name from a commit subject, like `Fix login on Safari!` to `fix-login-on-safari`. */
export function slugify(subject: string): string {
    const slug = subject
        .normalize('NFKD')
        .replaceAll(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, '-')
        .replaceAll(/^-+|-+$/g, '');
    if (slug.length <= MAX_SLUG) return slug;
    const cut = slug.slice(0, MAX_SLUG);
    const lastDash = cut.lastIndexOf('-');
    return lastDash > MAX_SLUG / 2 ? cut.slice(0, lastDash) : cut;
}

/** Why a new branch name cannot be used, or undefined when it can. */
export function branchNameProblem(name: string, existing: ReadonlySet<string>): string | undefined {
    if (!name) return 'Please provide a branch name';
    const invalidPart = name.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock'));
    if (INVALID_BRANCH.test(name) || /[\u0000-\u001f\u007f]/.test(name) || invalidPart) return `'${name}' is not a valid branch name`;
    const conflict = [...existing].find((branch) => branch === name || branch.startsWith(`${name}/`) || name.startsWith(`${branch}/`));
    return conflict ? `The name '${name}' conflicts with the existing branch '${conflict}'` : undefined;
}

/** Splits a commit message into the subject and the body after the first blank line. */
export function splitMessage(message: string): { subject: string; body: string } {
    const [subject = '', ...rest] = message.trim().split('\n');
    return { subject: subject.trim(), body: rest.join('\n').trim() };
}

async function askBranchName(subject: string, root: string): Promise<string | undefined> {
    const existing = new Set((await branches(root)).filter((b) => !b.remote).map((b) => b.name));
    const value = `${setting<string>('git.branchPrefix')}${slugify(subject)}`;
    const name = await showInputBox({
        title: 'Commit & Create Pull Request',
        prompt: 'Name of the new branch for this commit',
        placeholder: 'Branch name',
        value,
        valueSelection: [0, value.length],
        validate: (v) => branchNameProblem(v.trim().replaceAll(/\s+/g, '-'), existing),
    });
    return name?.trim().replaceAll(/\s+/g, '-') || undefined;
}

/** Goes back to where the flow started and drops the branch it created, used when nothing was committed. */
async function restoreStart(repo: Repository, start: string, created: string, indexTree: string): Promise<void> {
    await runGit(repo, `Switching back to ${start}`, async () => {
        await git(repo.root, ['read-tree', indexTree]);
        await git(repo.root, ['checkout', start]);
        await git(repo.root, ['branch', '-D', created]);
    });
}

/** Pushes the new branch with an upstream, asking first when `githubPullRequests.pushBranch` is `prompt`. */
async function publish(repo: Repository, ref: RepoRef, branch: string): Promise<void> {
    if (setting<string>('githubPullRequests.pushBranch') === 'prompt' && !(await confirm(`Push branch ${branch} to ${ref.remote}?`, undefined, 'Push'))) return;
    await runGit(repo, 'Publishing branch', () => git(repo.root, ['push', '-u', ref.remote, branch]));
}

/** The branch the pull request goes into, the starting branch when GitHub has it and the default branch otherwise. */
async function baseBranch(ref: RepoRef, start: string | undefined): Promise<string | undefined> {
    if (start && (await gitRaw(ref.root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${ref.remote}/${start}`])).code === 0) return start;
    try {
        return await defaultBranchOf(ref);
    } catch (err) {
        // The Create Pull Request page asks GitHub for the default branch itself and reports the error there.
        console.debug('default branch lookup failed', err);
        return undefined;
    }
}

/** The starting point to return to, the branch name or the commit of a detached HEAD. */
async function startPoint(repo: Repository): Promise<{ branch?: string; checkout: string }> {
    await repo.refreshNow();
    const head = repo.status()?.branch;
    if (head?.head && !head.detached) return { branch: head.head, checkout: head.head };
    return { checkout: (await git(repo.root, ['rev-parse', 'HEAD'])).trim() };
}

/**
 * Creates a branch from HEAD, commits to it, publishes it and opens the Create Pull Request page,
 * like the GitHub Pull Requests extension. When nothing gets committed the repository is left as it was.
 */
export async function commitAndCreatePullRequest(scm: ScmApi, root: string, input: string): Promise<void> {
    const repo = repositories().find((r) => r.root === root);
    const ref = await githubRepoOf(root);
    if (!repo || !ref) return void notify.warn('This repository has no GitHub remote.');
    await repo.refreshNow();
    if (repo.status()?.state) return void notify.warn('Finish the current Git operation before creating a pull request.');
    if (!(await hasHead(root))) return void notify.warn('Make a first commit before creating a pull request.');
    const message =
        input.trim() || (await showInputBox({ title: 'Commit & Create Pull Request', prompt: 'Commit message', validate: (v) => (v.trim() ? undefined : 'Please provide a commit message') }));
    if (!message?.trim()) return;
    const name = await askBranchName(splitMessage(message).subject, root);
    if (!name) return;
    const start = await startPoint(repo);
    const indexTree = (await git(root, ['write-tree'])).trim();
    if ((await runGit(repo, `Creating branch ${name}`, () => git(root, ['checkout', '-b', name]))) === undefined) return;
    let committed = false;
    try {
        committed = await scm.commit(root, message);
    } catch (err) {
        notify.error(`Commit failed: ${errorMessage(err)}`);
    } finally {
        if (!committed) await restoreStart(repo, start.checkout, name, indexTree);
    }
    if (!committed) return;
    const { subject, body } = splitMessage(await git(root, ['log', '-1', '--format=%B']));
    await publish(repo, ref, name);
    refreshAll();
    await openCreatePullRequestPage(root, { branch: name, base: await baseBranch(ref, start.branch), title: subject, body: body || undefined });
}
