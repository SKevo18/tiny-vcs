import { type Branch, branches, GitError, git, gitRaw, remotes, type Tag, tags } from '@ext/git/src/api';
import { openGitLog, type Repository, repositories, reportGitError, runGit } from '@ext/git/src/repository';
import { errorMessage, fromNow } from '@/lib/format';
import { setting } from '@/lib/settings';
import { showDialog } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { type QuickPickItem, showInputBox, showQuickPick } from '@/workbench/quickinput';

interface RefItem extends QuickPickItem {
    ref?: string;
    kind?: 'branch' | 'remote' | 'tag';
    action?: 'create' | 'createFrom' | 'detached' | 'log';
}

interface RefOptions {
    local?: boolean;
    remote?: boolean;
    tags?: boolean;
    skipCurrent?: boolean;
}

/** Names the repository when several are open. Pickers and messages use it to say which one they act on. */
export function inRepository(repo: Repository): string {
    return repositories().length > 1 ? ` in '${repo.name}'` : '';
}

function branchItem(branch: Branch): RefItem {
    return {
        label: branch.name,
        icon: branch.remote ? 'cloud' : 'git-branch',
        description: `${branch.hash.slice(0, 8)}, ${fromNow(branch.time)}`,
        ref: branch.name,
        kind: branch.remote ? 'remote' : 'branch',
    };
}

function tagItem(tag: Tag): RefItem {
    return { label: tag.name, icon: 'tag', description: `${tag.hash.slice(0, 8)}, ${fromNow(tag.time)}`, ref: tag.name, kind: 'tag' };
}

function withSeparator<T extends QuickPickItem>(items: T[], separator: string): T[] {
    return items.map((item, i) => (i === 0 ? { ...item, separator } : item));
}

/** Branches of both kinds plus tags as picker items, each kind under its own separator. */
async function refItems(repo: Repository, options: RefOptions = {}): Promise<RefItem[]> {
    const [branchList, tagList] = await Promise.all([branches(repo.root), options.tags === false ? Promise.resolve([]) : tags(repo.root)]);
    const local = options.local === false ? [] : branchList.filter((b) => !b.remote && !(options.skipCurrent && b.current)).map(branchItem);
    const remote = options.remote === false ? [] : branchList.filter((b) => b.remote).map(branchItem);
    return [...withSeparator(local, 'branches'), ...withSeparator(remote, 'remote branches'), ...withSeparator(tagList.map(tagItem), 'tags')];
}

/** {@link refItems}, or one error item that opens the Git log when loading failed. */
async function loadRefItems(repo: Repository, options: RefOptions = {}): Promise<RefItem[]> {
    try {
        return await refItems(repo, options);
    } catch (err) {
        return [{ label: `Could not load the branches of '${repo.name}'`, detail: errorMessage(err), icon: 'error', action: 'log', alwaysShow: true }];
    }
}

async function pickRef(repo: Repository, placeholder: string, options: RefOptions = {}): Promise<RefItem | undefined> {
    const items = await loadRefItems(repo, options);
    const picked = await showQuickPick({ placeholder: `${placeholder}${inRepository(repo)}`, items, matchOnDescription: true });
    if (picked?.action !== 'log') return picked;
    openGitLog();
    return undefined;
}

const INVALID_BRANCH = /(^[./-])|\.\.|[\s~^:?*[\\]|@\{|\.lock$|\/$|\.$|\/\.|^@$/;

/** Asks for a new branch name, prefilled with `git.branchPrefix`. */
export async function promptBranchName(placeholder = 'Branch name', value = setting<string>('git.branchPrefix')): Promise<string | undefined> {
    const name = await showInputBox({
        title: placeholder,
        prompt: 'Please provide a new branch name',
        placeholder,
        value,
        valueSelection: [value.length, value.length],
        validate: (v) => {
            const cleaned = v.trim().replaceAll(/\s+/g, '-');
            if (!cleaned) return 'Please provide a branch name';
            return INVALID_BRANCH.test(cleaned) ? `'${cleaned}' is not a valid branch name` : undefined;
        },
    });
    return name?.trim().replaceAll(/\s+/g, '-') || undefined;
}

/** Runs a checkout. When local changes block it, offers to stash them first. */
async function runCheckout(repo: Repository, args: string[], label: string): Promise<void> {
    const outcome = await runGit(repo, `Checking out ${label}`, async () => {
        const result = await gitRaw(repo.root, args);
        if (result.code === 0) return 'ok';
        if (/would be overwritten|commit your changes or stash them/.test(result.stderr)) return 'dirty';
        throw new GitError(args, result.code, result.stderr);
    });
    if (outcome !== 'dirty') return;
    const stash = 'Stash & Checkout';
    const migrate = 'Migrate Changes';
    const choice = await showDialog({
        message: `Your local changes in '${repo.name}' would be overwritten by checking out '${label}'.`,
        detail: 'Stash them first, or carry them over to the new checkout?',
        severity: 'warning',
        buttons: [stash, migrate],
        cancel: 'Cancel',
    });
    if (!choice.button) return;
    await runGit(repo, `Checking out ${label}`, async () => {
        await git(repo.root, ['stash', 'push', '--include-untracked', '-m', `WIP before checking out ${label}`]);
        await git(repo.root, args);
        if (choice.button === migrate) await git(repo.root, ['stash', 'pop']);
    });
}

async function checkoutItem(repo: Repository, item: RefItem): Promise<void> {
    const ref = item.ref;
    if (!ref) return;
    if (item.kind === 'branch') return runCheckout(repo, ['checkout', ref], ref);
    if (item.kind === 'tag') return runCheckout(repo, ['checkout', '--detach', ref], ref);
    const localName = ref.slice(ref.indexOf('/') + 1);
    let local: boolean;
    try {
        local = (await branches(repo.root)).some((b) => !b.remote && b.name === localName);
    } catch (err) {
        reportGitError(repo.name, `Checking out ${ref}`, err);
        return;
    }
    await runCheckout(repo, local ? ['checkout', localName] : ['checkout', '--track', ref], local ? localName : ref);
}

/** VS Code's Checkout to picker. The create entries come first, then branches, remote branches and tags. */
export async function checkout(repo: Repository): Promise<void> {
    const actions: RefItem[] = [
        { label: 'Create new branch...', icon: 'plus', action: 'create', alwaysShow: true },
        { label: 'Create new branch from...', icon: 'plus', action: 'createFrom', alwaysShow: true },
        { label: 'Checkout detached...', icon: 'debug-disconnect', action: 'detached', alwaysShow: true },
    ];
    const picked = await showQuickPick<RefItem>({ placeholder: `Select a branch or tag to checkout${inRepository(repo)}`, items: [...actions, ...(await loadRefItems(repo))], matchOnDescription: true });
    if (!picked) return;
    if (picked.action === 'log') return openGitLog();
    if (picked.action === 'create') return createBranch(repo);
    if (picked.action === 'createFrom') return createBranch(repo, true);
    if (picked.action === 'detached') return checkoutDetached(repo);
    await checkoutItem(repo, picked);
}

async function checkoutDetached(repo: Repository): Promise<void> {
    const picked = await pickRef(repo, 'Select a branch or tag to checkout in detached mode');
    if (picked?.ref) await runCheckout(repo, ['checkout', '--detach', picked.ref], picked.ref);
}

export async function createBranch(repo: Repository, pickStart = false): Promise<void> {
    let from: string | undefined;
    if (pickStart) {
        const picked = await pickRef(repo, 'Select a ref to create the new branch from');
        if (!picked?.ref) return;
        from = picked.ref;
    }
    const name = await promptBranchName();
    if (!name) return;
    await runCheckout(repo, ['checkout', '-b', name, ...(from ? [from] : [])], name);
}

export async function deleteBranch(repo: Repository): Promise<void> {
    const picked = await pickRef(repo, 'Select a branch to delete', { remote: false, tags: false, skipCurrent: true });
    if (!picked?.ref) return;
    const name = picked.ref;
    const outcome = await runGit(repo, 'Deleting Branch', async () => {
        const result = await gitRaw(repo.root, ['branch', '-d', name]);
        if (result.code === 0) return 'ok';
        if (/not fully merged/.test(result.stderr)) return 'unmerged';
        throw new GitError(['branch', '-d', name], result.code, result.stderr);
    });
    if (outcome !== 'unmerged') return;
    const result = await showDialog({ message: `The branch '${name}' of '${repo.name}' is not fully merged. Delete anyway?`, severity: 'warning', buttons: ['Delete Branch'], cancel: 'Cancel' });
    if (result.button) await runGit(repo, 'Deleting Branch', () => git(repo.root, ['branch', '-D', name]));
}

export async function renameBranch(repo: Repository): Promise<void> {
    const current = repo.status()?.branch.head;
    if (!current) {
        notify.warn(`There is no branch checked out in '${repo.name}' to rename.`);
        return;
    }
    const name = await promptBranchName('Rename Branch', current);
    if (name && name !== current) await runGit(repo, 'Renaming Branch', () => git(repo.root, ['branch', '-m', name]));
}

/** Runs a merge style command. Conflicts leave the repository in a merge state, which is reported as a warning. */
async function runWithConflicts(repo: Repository, title: string, args: string[]): Promise<void> {
    await runGit(repo, title, async () => {
        const result = await gitRaw(repo.root, args, { env: { GIT_EDITOR: 'true' } });
        if (result.code === 0) return;
        if (/CONFLICT|conflict/.test(result.stdout + result.stderr)) {
            notify.warn(`There are merge conflicts in '${repo.name}'. Resolve them in the Source Control view, then commit or continue.`);
            return;
        }
        throw new GitError(args, result.code, result.stderr || result.stdout);
    });
}

export async function mergeBranch(repo: Repository): Promise<void> {
    const picked = await pickRef(repo, 'Select a branch or tag to merge from', { skipCurrent: true });
    if (picked?.ref) await runWithConflicts(repo, 'Merging', ['merge', picked.ref]);
}

export async function rebaseBranch(repo: Repository): Promise<void> {
    const head = repo.status()?.branch.head ?? 'HEAD';
    const picked = await pickRef(repo, `Select a branch to rebase '${head}' onto`, { skipCurrent: true });
    if (picked?.ref) await runWithConflicts(repo, 'Rebasing', ['rebase', picked.ref]);
}

export async function cherryPick(repo: Repository): Promise<void> {
    const hash = await showInputBox({ title: 'Cherry Pick', placeholder: 'Commit Hash', prompt: 'Please provide the commit hash', validate: (v) => (/^[\w./~^@{}-]+$/.test(v.trim()) ? undefined : 'Please provide a commit hash') });
    if (hash?.trim()) await runWithConflicts(repo, 'Cherry Picking', ['cherry-pick', hash.trim()]);
}

export async function createTag(repo: Repository): Promise<void> {
    const name = await showInputBox({ title: 'Create Tag', placeholder: 'Tag name', prompt: 'Please provide a tag name', validate: (v) => (v.trim() && !/\s/.test(v.trim()) ? undefined : 'Please provide a tag name without spaces') });
    if (!name?.trim()) return;
    const message = await showInputBox({ title: 'Create Tag', placeholder: 'Message', prompt: 'Please provide a message to annotate the tag, or leave it empty for a lightweight tag' });
    if (message === undefined) return;
    const args = message.trim() ? ['tag', '-a', name.trim(), '-m', message.trim()] : ['tag', name.trim()];
    await runGit(repo, 'Creating Tag', () => git(repo.root, args));
}

/** Runs a read of repository data. Failures are reported like failed operations and resolve undefined. */
async function load<T>(repo: Repository, title: string, task: () => Promise<T>): Promise<T | undefined> {
    try {
        return await task();
    } catch (err) {
        reportGitError(repo.name, title, err);
        return undefined;
    }
}

export async function deleteTag(repo: Repository): Promise<void> {
    const list = await load(repo, 'Loading tags', () => tags(repo.root));
    if (!list) return;
    if (!list.length) {
        notify.info(`The repository '${repo.name}' has no tags.`);
        return;
    }
    const picked = await showQuickPick({ placeholder: `Select a tag to delete${inRepository(repo)}`, items: list.map(tagItem), matchOnDescription: true });
    if (picked?.ref) await runGit(repo, 'Deleting Tag', () => git(repo.root, ['tag', '-d', picked.ref ?? '']));
}

export async function pushTags(repo: Repository): Promise<void> {
    const list = await load(repo, 'Loading remotes', () => remotes(repo.root));
    if (!list) return;
    const remote = repo.status()?.branch.upstream?.split('/')[0] ?? list[0]?.name;
    if (!remote) {
        notify.warn(`The repository '${repo.name}' has no remotes configured to push to.`);
        return;
    }
    await runGit(repo, 'Pushing Tags', () => git(repo.root, ['push', remote, '--tags']));
}

export async function addRemote(repo: Repository): Promise<void> {
    const url = await showInputBox({ title: 'Add Remote', placeholder: 'Remote URL', prompt: 'Provide the repository URL', validate: (v) => (v.trim() ? undefined : 'Please provide a URL') });
    if (!url?.trim()) return;
    const list = await load(repo, 'Loading remotes', () => remotes(repo.root));
    if (!list) return;
    const existing = new Set(list.map((r) => r.name));
    const name = await showInputBox({
        title: 'Add Remote',
        placeholder: 'Remote name',
        prompt: 'Provide a remote name',
        value: existing.has('origin') ? '' : 'origin',
        validate: (v) => {
            if (!v.trim() || /\s/.test(v.trim())) return 'Please provide a remote name without spaces';
            return existing.has(v.trim()) ? `Remote '${v.trim()}' already exists` : undefined;
        },
    });
    if (name?.trim()) await runGit(repo, 'Adding Remote', () => git(repo.root, ['remote', 'add', name.trim(), url.trim()]));
}

export async function removeRemote(repo: Repository): Promise<void> {
    const list = await load(repo, 'Loading remotes', () => remotes(repo.root));
    if (!list) return;
    if (!list.length) {
        notify.info(`The repository '${repo.name}' has no remotes.`);
        return;
    }
    const picked = await showQuickPick({ placeholder: `Pick a remote to remove${inRepository(repo)}`, items: list.map((r) => ({ label: r.name, description: r.fetchUrl, icon: 'cloud' })) });
    if (picked) await runGit(repo, 'Removing Remote', () => git(repo.root, ['remote', 'remove', picked.label]));
}
