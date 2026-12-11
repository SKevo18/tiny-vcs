import type * as monaco from 'monaco-editor';
import { createEffect, createRoot, createSignal, on } from 'solid-js';
import { git, gitRaw, remotes } from '@ext/git/src/api';
import { commitUrl, fileUrl, parseRemote, type RemoteRef, type RemoteWeb } from '@ext/git/src/remoteUrl';
import { activeRepository, type Repository, repositories, repositoryFor } from '@ext/git/src/repository';
import { registerEditorContribution } from '@/editor/contributions';
import { allDocuments } from '@/editor/documents';
import { editorTarget, LINE_NUMBER_MENU, registerEditorCopyAs } from '@/editor/editorMenus';
import type { LineRange } from '@/editor/lineRange';
import { copyToClipboard } from '@/lib/clipboard';
import { type Command, registerCommands } from '@/lib/commands';
import { type Disposer, DisposerBag } from '@/lib/emitter';
import { type MenuEntry, registerMenuItems, registerResourceContext } from '@/lib/menus';
import { basename, relative } from '@/lib/paths';
import { notify } from '@/workbench/notifications';
import { blameFor, commitAt } from './blame';
import { gitStateChanged, shortSha } from './shared';

/** Context keys of the Copy As items, for files in a repository and in one with a remote that has web pages. */
const IN_REPO = 'gitlens.inRepo';
const HAS_REMOTE = 'gitlens.hasRemote';

interface CopyTarget {
    path: string;
    repo: Repository;
    /** Path relative to the repository root, empty for the root itself. */
    rel: string;
    folder: boolean;
    /** The editor text and range when an editor ran the command. */
    editor?: { model: monaco.editor.ITextModel; range: LineRange };
}

interface RemoteTarget {
    name: string;
    web: RemoteWeb;
}

/** A ref to link to, with what the user should know about the link, like a commit that is not pushed yet. */
interface LinkRef {
    ref: RemoteRef;
    notes: string[];
}

function inRepository(path: string, folder: boolean, editor?: CopyTarget['editor']): CopyTarget | undefined {
    const repo = repositoryFor(path);
    const rel = repo ? relative(repo.root, path) : undefined;
    return repo && rel !== undefined ? { path, repo, rel, folder: folder || rel === '', editor } : undefined;
}

/** The file or folder a command acts on. A path comes from the explorer or a tab, anything else names an editor. */
function copyTarget(arg: unknown, folder: unknown): CopyTarget | undefined {
    const target = typeof arg === 'string' ? inRepository(arg, folder === true) : undefined;
    if (target || typeof arg === 'string') return target;
    const editor = editorTarget(arg);
    return editor?.path ? inRepository(editor.path, false, { model: editor.model, range: editor.range }) : undefined;
}

function needTarget(arg: unknown, folder: unknown): CopyTarget | undefined {
    const target = copyTarget(arg, folder);
    if (!target) notify.info(typeof arg === 'string' ? `${basename(arg)} is not in a Git repository.` : 'Open a file of a Git repository first.');
    return target;
}

/** The remote of the branch's upstream, else `origin`, else the first remote with web pages. */
async function pickRemote(repo: Repository): Promise<RemoteTarget | undefined> {
    const list = await remotes(repo.root);
    const upstream = repo.status()?.branch.upstream;
    const tracking = upstream ? list.filter((r) => upstream.startsWith(`${r.name}/`)).toSorted((a, b) => b.name.length - a.name.length)[0] : undefined;
    for (const remote of [tracking, list.find((r) => r.name === 'origin'), ...list]) {
        const web = remote && parseRemote(remote.fetchUrl || remote.pushUrl);
        if (remote && web) return { name: remote.name, web };
    }
    return undefined;
}

async function needRemote(repo: Repository): Promise<RemoteTarget | undefined> {
    const remote = await pickRemote(repo);
    if (!remote) notify.info(`${repo.name} has no remote with web pages to link to.`);
    return remote;
}

/** False only when git knows `sha` is on no branch of `remote`. */
async function isOnRemote(repo: Repository, remote: string, sha: string): Promise<boolean> {
    const result = await gitRaw(repo.root, ['for-each-ref', '--count=1', '--contains', sha, '--format=%(refname)', `refs/remotes/${remote}`]);
    return result.code !== 0 || result.stdout.trim() !== '';
}

async function commitRef(repo: Repository, remote: RemoteTarget, sha: string): Promise<LinkRef> {
    const pushed = await isOnRemote(repo, remote.name, sha);
    return { ref: { kind: 'commit', name: sha }, notes: pushed ? [] : [`Commit ${shortSha(sha)} isn't on ${remote.name} yet, so the link opens after you push.`] };
}

async function headSha(repo: Repository): Promise<string | undefined> {
    const known = repo.status()?.branch.oid;
    if (known) return known;
    const result = await gitRaw(repo.root, ['rev-parse', 'HEAD']);
    if (result.code === 0) return result.stdout.trim();
    notify.info(`${repo.name} has no commits yet.`);
    return undefined;
}

/** The branch's name on `remote`. A branch without an upstream there, or a detached HEAD, gets a note or the commit. */
async function branchRef(repo: Repository, remote: RemoteTarget): Promise<LinkRef | undefined> {
    const branch = repo.status()?.branch;
    if (!branch?.head || branch.detached) {
        const sha = await headSha(repo);
        if (!sha) return undefined;
        const link = await commitRef(repo, remote, sha);
        return { ...link, notes: [`HEAD is detached, so the link points at commit ${shortSha(sha)}.`, ...link.notes] };
    }
    const prefix = `${remote.name}/`;
    if (branch.upstream?.startsWith(prefix)) {
        const notes = branch.ahead > 0 ? [`${branch.head} has commits that aren't on ${remote.name} yet, so the page may differ from your copy.`] : [];
        return { ref: { kind: 'branch', name: branch.upstream.slice(prefix.length) }, notes };
    }
    return { ref: { kind: 'branch', name: branch.head }, notes: [`${branch.head} isn't on ${remote.name} yet, so the link opens after you push it.`] };
}

/** Warnings about the file itself, when the branch doesn't have it yet or its lines may differ from the branch. */
function fileNotes(target: CopyTarget): string[] {
    if (target.folder) return [];
    const name = basename(target.rel);
    const file = target.repo.status()?.files.find((f) => f.path === target.rel);
    if (file?.untracked || file?.index === 'A') return [`${name} isn't committed yet, so the link opens after you commit and push it.`];
    const changed = (file && (file.index !== '.' || file.worktree !== '.')) || allDocuments().some((d) => d.path === target.path && d.dirty());
    return target.editor && changed ? [`${name} has changes that aren't committed, so the lines may not match.`] : [];
}

/** True when the commit has the file or folder. A commit never changes, so a link pinned to it never shows a path it lacks. */
async function inCommit(repo: Repository, sha: string, rel: string): Promise<boolean> {
    return rel === '' || (await gitRaw(repo.root, ['cat-file', '-e', `${sha}:${rel}`])).code === 0;
}

async function copyLink(url: string, notes: string[]): Promise<void> {
    await copyToClipboard(url);
    if (notes.length > 0) notify.warn(`Copied the link. ${notes.join(' ')}`);
}

async function copyFileUrl(arg: unknown, folder: unknown, at: 'commit' | 'branch'): Promise<void> {
    const target = needTarget(arg, folder);
    const remote = target && (await needRemote(target.repo));
    if (!target || !remote) return;
    const sha = at === 'commit' ? await headSha(target.repo) : undefined;
    const link = at === 'commit' ? sha && (await commitRef(target.repo, remote, sha)) : await branchRef(target.repo, remote);
    if (!link) return;
    if (link.ref.kind === 'commit' && !(await inCommit(target.repo, link.ref.name, target.rel))) {
        notify.info(`${basename(target.rel)} isn't part of commit ${shortSha(link.ref.name)}, so a link to that commit can't show it. Commit it first.`);
        return;
    }
    const url = fileUrl(remote.web, link.ref, target.rel, { folder: target.folder, range: target.editor?.range });
    await copyLink(url, [...link.notes, ...fileNotes(target)]);
}

/** The commit of the line an editor command names, else the last commit of the file or folder. */
async function targetCommit(target: CopyTarget): Promise<string | undefined> {
    const name = basename(target.rel) || target.repo.name;
    if (target.editor) {
        const line = target.editor.range.startLine;
        const commit = commitAt(await blameFor(target.editor.model, { path: target.path, repo: target.repo, rel: target.rel }), line);
        if (commit && !commit.uncommitted) return commit.hash;
        notify.info(commit ? `Line ${line} has changes that aren't committed yet.` : `${name} isn't committed yet.`);
        return undefined;
    }
    const result = await gitRaw(target.repo.root, ['log', '-1', '--format=%H', ...(target.rel ? ['--', target.rel] : [])]);
    const sha = result.code === 0 ? result.stdout.trim() : '';
    if (!sha) notify.info(`${name} isn't committed yet.`);
    return sha || undefined;
}

async function copyCommit(arg: unknown, folder: unknown, what: 'sha' | 'message' | 'url'): Promise<void> {
    const target = needTarget(arg, folder);
    const sha = target && (await targetCommit(target));
    if (!target || !sha) return;
    if (what === 'sha') return copyToClipboard(sha);
    if (what === 'message') return copyToClipboard((await git(target.repo.root, ['show', '-s', '--format=%B', sha])).trim());
    const remote = await needRemote(target.repo);
    if (remote) await copyLink(commitUrl(remote.web, sha), (await commitRef(target.repo, remote, sha)).notes);
}

async function copyRepositoryUrl(arg: unknown, folder: unknown): Promise<void> {
    const repo = copyTarget(arg, folder)?.repo ?? activeRepository();
    if (!repo) return void notify.info('Open a file of a Git repository first.');
    const remote = await needRemote(repo);
    if (remote) await copyToClipboard(remote.web.web);
}

interface CopyAsItem {
    command: string;
    title: string;
    group: string;
    order: number;
    when: string;
    /** Commands about the whole file, which the line numbers menu leaves out. */
    fileOnly?: boolean;
    run: (arg?: unknown, folder?: unknown) => Promise<void>;
}

const ITEMS: CopyAsItem[] = [
    { command: 'gitlens.copyRemoteFileUrlToClipboard', title: 'Copy Remote File URL', group: '1_remote', order: 1, when: HAS_REMOTE, run: (a, f) => copyFileUrl(a, f, 'commit') },
    { command: 'gitlens.copyRemoteFileUrlAtBranch', title: 'Copy Remote File URL at Branch', group: '1_remote', order: 2, when: HAS_REMOTE, run: (a, f) => copyFileUrl(a, f, 'branch') },
    { command: 'gitlens.copyRemoteRepositoryUrl', title: 'Copy Remote Repository URL', group: '1_remote', order: 3, when: HAS_REMOTE, fileOnly: true, run: copyRepositoryUrl },
    { command: 'gitlens.copyRemoteCommitUrl', title: 'Copy Remote Commit URL', group: '2_commit', order: 1, when: HAS_REMOTE, run: (a, f) => copyCommit(a, f, 'url') },
    { command: 'gitlens.copyShaToClipboard', title: 'Copy Commit SHA', group: '2_commit', order: 2, when: IN_REPO, run: (a, f) => copyCommit(a, f, 'sha') },
    { command: 'gitlens.copyMessageToClipboard', title: 'Copy Commit Message', group: '2_commit', order: 3, when: IN_REPO, run: (a, f) => copyCommit(a, f, 'message') },
];

const [webRemotes, setWebRemotes] = createSignal<ReadonlyMap<string, boolean>>(new Map());
let refreshing = false;

/** Which repositories have a remote with web pages, for the `when` clauses. */
async function refreshRemotes(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    try {
        const entries = await Promise.all(repositories().map(async (repo) => [repo.root, (await pickRemote(repo).catch(() => undefined)) !== undefined] as const));
        setWebRemotes(new Map(entries));
    } finally {
        refreshing = false;
    }
}

function repositoryKeys(path: string | undefined): Record<string, boolean> {
    const repo = repositoryFor(path);
    return { [IN_REPO]: repo !== undefined, [HAS_REMOTE]: repo !== undefined && webRemotes().get(repo.root) === true };
}

/** Sets the context keys of the editor's Copy As items for the file the editor shows. */
function editorKeys(editor: monaco.editor.ICodeEditor): Disposer {
    if (!('createContextKey' in editor)) return () => undefined;
    const standalone = editor as monaco.editor.IStandaloneCodeEditor;
    const keys = { [IN_REPO]: standalone.createContextKey<boolean>(IN_REPO, false), [HAS_REMOTE]: standalone.createContextKey<boolean>(HAS_REMOTE, false) };
    return createRoot((dispose) => {
        const [model, setModel] = createSignal(editor.getModel());
        const listener = editor.onDidChangeModel(() => setModel(editor.getModel()));
        createEffect(() => {
            const current = model();
            const values = repositoryKeys(allDocuments().find((d) => d.model === current)?.path);
            keys[IN_REPO].set(values[IN_REPO]);
            keys[HAS_REMOTE].set(values[HAS_REMOTE]);
        });
        return () => {
            listener.dispose();
            dispose();
        };
    });
}

/** Copy As in the explorer, tab and editor menus, and the same commands in the line numbers menu. */
export function registerCopyAs(): Disposer {
    const bag = new DisposerBag();
    const commands: Command[] = ITEMS.map((item) => ({ id: item.command, title: item.title, category: 'GitLens', run: item.run }));
    bag.add(registerCommands(commands));
    const entries = (items: CopyAsItem[]): MenuEntry[] => items.map((item) => ({ command: item.command, group: `${item.group}@${item.order}`, when: item.when }));
    bag.add(registerMenuItems('explorer/context/copy', entries(ITEMS)));
    bag.add(registerMenuItems('editor/title/context/copy', entries(ITEMS)));
    bag.add(registerMenuItems(LINE_NUMBER_MENU, entries(ITEMS.filter((item) => !item.fileOnly))));
    for (const item of ITEMS) bag.add(registerEditorCopyAs(item));
    bag.add(registerResourceContext((path) => repositoryKeys(path)));
    bag.add(registerEditorContribution(editorKeys));
    bag.add(createRoot((dispose) => {
        createEffect(on(repositories, () => void refreshRemotes()));
        return dispose;
    }));
    bag.add(gitStateChanged.on(() => void refreshRemotes()));
    return bag.dispose;
}
