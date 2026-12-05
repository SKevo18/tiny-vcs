import type { RepoStatus } from '@ext/git/src/api';
import type { GitExtensionApi } from '@ext/git/src/index';
import type { Repository } from '@ext/git/src/repository';
import type { ScmApi } from '@ext/scm/src/api';
import * as monaco from 'monaco-editor';
import { createEffect, createRoot, on } from 'solid-js';
import type { DiffSide } from '../../../editor/editors';
import { languageForPath } from '../../../editor/languages';
import { virtualInput } from '../../../editor/virtualDocuments';
import { debounce } from '../../../lib/emitter';
import { call } from '../../../lib/rpc';
import { workspaceRoot } from '../../../workspace';
import { extensionState, getExtensionExports, whenExtensionActive } from '../../registry';
import { type GitRefDto, type GitRepoDto, type GitStateDto, parseRefs } from '../runtime/git-api';
import type { HostConnection } from './connection';

interface Extras {
    status: RepoStatus | undefined;
    refs: GitRefDto[];
    remotes: GitRepoDto['remotes'];
    submodules: GitRepoDto['submodules'];
}

const subscribers = new Set<HostConnection>();
const extras = new Map<string, Extras>();
let watching = false;

/** Read-only git calls for the state snapshot. They go to the core directly, so they stay out of the Git output. */
async function quiet(repo: string, args: string[]): Promise<string> {
    const result = await call<{ code: number; stdout: string }>('git.exec', { repo, args, env: {} });
    return result.code === 0 ? result.stdout : '';
}

const REF_FORMAT = ['%(refname)', '%(objectname)', '%(*objectname)', '%(upstream:short)'].join('\x1f');

function parseRemotes(output: string): GitRepoDto['remotes'] {
    const byName = new Map<string, GitRepoDto['remotes'][number]>();
    for (const line of output.split('\n')) {
        const [name, url, kind] = line.split(/\s+/);
        if (!name || !url) continue;
        const remote = byName.get(name) ?? { name };
        if (kind === '(push)') remote.pushUrl = url;
        else remote.fetchUrl = url;
        byName.set(name, remote);
    }
    return [...byName.values()];
}

function parseSubmodules(output: string): GitRepoDto['submodules'] {
    const byName = new Map<string, { name: string; path: string; url: string }>();
    for (const line of output.split('\n')) {
        const match = /^submodule\.(.+)\.(path|url) (.*)$/.exec(line);
        if (!match) continue;
        const entry = byName.get(match[1]) ?? { name: match[1], path: '', url: '' };
        entry[match[2] as 'path' | 'url'] = match[3];
        byName.set(match[1], entry);
    }
    return [...byName.values()];
}

/** The refs and remotes of a repository with its submodules, read again only when the repository's status changed. */
async function extrasOf(repo: Repository): Promise<Extras> {
    const status = repo.status();
    const cached = extras.get(repo.root);
    if (cached && cached.status === status) return cached;
    const [refs, remotes, submodules] = await Promise.all([
        quiet(repo.root, ['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags']),
        quiet(repo.root, ['remote', '-v']),
        quiet(repo.root, ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.(path|url)$']),
    ]);
    const next = { status, refs: parseRefs(refs), remotes: parseRemotes(remotes), submodules: parseSubmodules(submodules) };
    extras.set(repo.root, next);
    return next;
}

async function repoDto(repo: Repository): Promise<GitRepoDto> {
    const { status, refs, remotes, submodules } = await extrasOf(repo);
    const branch = status?.branch;
    return {
        root: repo.root,
        head: branch && { name: branch.head, commit: branch.oid, upstream: branch.upstream, ahead: branch.ahead, behind: branch.behind, detached: branch.detached },
        files: (status?.files ?? []).map(({ path, origPath, index, worktree, conflict, untracked, ignored }) => ({ path, origPath, index, worktree, conflict, untracked, ignored })),
        refs,
        remotes,
        submodules,
        input: getExtensionExports<ScmApi>('tiny-vsc.scm')?.commitMessage(repo.root) ?? '',
    };
}

async function snapshot(): Promise<GitStateDto> {
    const git = getExtensionExports<GitExtensionApi>('tiny-vsc.git');
    if (!git?.enabled()) return { enabled: false, repositories: [] };
    return { enabled: true, repositories: await Promise.all(git.repositories().map(repoDto)) };
}

const broadcast = debounce(() => {
    void snapshot().then((state) => {
        for (const connection of subscribers) connection.rpc.notify('$gitState', state);
    });
}, 100);

/** Sends repository and status changes, and commit message edits, to the hosts that use the `vscode.git` API. */
function watch(git: GitExtensionApi): void {
    if (watching) return;
    watching = true;
    createRoot(() => {
        createEffect(
            on(
                () => [git.enabled(), ...git.repositories().map((r) => r.status())],
                () => broadcast(),
                { defer: true },
            ),
        );
        createEffect(() => {
            const scm = getExtensionExports<ScmApi>('tiny-vsc.scm');
            for (const repo of git.repositories()) {
                const message = scm?.commitMessage(repo.root) ?? '';
                for (const connection of subscribers) connection.rpc.notify('$gitInput', repo.root, message);
            }
        });
    });
}

function gitActive(): Promise<GitExtensionApi | undefined> {
    const state = extensionState('tiny-vsc.git');
    if (state !== 'active' && state !== 'enabled') return Promise.resolve(undefined);
    const { promise, resolve } = Promise.withResolvers<GitExtensionApi | undefined>();
    whenExtensionActive<GitExtensionApi>('tiny-vsc.git', resolve);
    return promise;
}

/** Waits a little for the first repository discovery, so extensions reading `repositories` right after activation see them. */
async function discovered(git: GitExtensionApi): Promise<void> {
    if (!workspaceRoot() || git.repositories().length > 0) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    const timer = setTimeout(resolve, 3000);
    createRoot((dispose) => {
        createEffect(() => {
            if (git.repositories().length === 0) return;
            clearTimeout(timer);
            resolve();
            queueMicrotask(dispose);
        });
    });
    return promise;
}

function openRepository(git: GitExtensionApi, root: string): Repository {
    const repo = git.repositories().find((r) => r.root === root);
    if (!repo) throw new Error(`'${root}' is not an open git repository.`);
    return repo;
}

async function subscribe(connection: HostConnection): Promise<GitStateDto> {
    const git = await gitActive();
    if (!git) return { enabled: false, repositories: [] };
    subscribers.add(connection);
    connection.onDispose(() => subscribers.delete(connection));
    watch(git);
    await discovered(git);
    return snapshot();
}

function requireGit(): GitExtensionApi {
    const git = getExtensionExports<GitExtensionApi>('tiny-vsc.git');
    if (!git) throw new Error("Tiny VSC's built-in Git extension is disabled.");
    return git;
}

export function installGitApi(connection: HostConnection): void {
    connection.rpc.handle('$gitSubscribe', () => subscribe(connection));
    connection.rpc.handle('$gitExec', async (root: string, args: string[], options: { stdin?: string; refresh?: boolean } = {}) => {
        const git = requireGit();
        const repo = openRepository(git, root);
        const result = await git.exec(root, args, { stdin: options.stdin });
        if (options.refresh) await repo.refreshNow();
        return result;
    });
    connection.rpc.handle('$gitRefresh', (root: string) => openRepository(requireGit(), root).refreshNow());
    connection.rpc.handle('$gitShowBytes', (root: string, ref: string, path: string) => {
        openRepository(requireGit(), root);
        return call<string | null>('git.showBytes', { repo: root, rev: ref === '~' ? '' : ref, path });
    });
    connection.rpc.handle('$gitSetInput', (root: string, value: string) => getExtensionExports<ScmApi>('tiny-vsc.scm')?.setCommitMessage(root, value));
    connection.rpc.handle('$gitInit', async (root: string) => {
        const git = requireGit();
        await call('git.exec', { repo: root, args: ['init'], env: {} });
        await git.openRepository(root);
    });
    connection.rpc.handle('$gitOpenRepository', (root: string) => requireGit().openRepository(root));
}

/** The file and ref of a `git:` URI, in the `{path, ref}` query form of VS Code's git extension. */
function parseGitUri(uri: monaco.Uri): { path: string; ref: string } {
    try {
        const query = JSON.parse(uri.query) as { path?: string; ref?: string };
        return { path: query.path ?? uri.fsPath, ref: query.ref ?? '' };
    } catch {
        // A git URI without a JSON query names the file itself, at the index like VS Code's.
        return { path: uri.fsPath, ref: '' };
    }
}

/** The repository, revision and repository-relative path behind a `git:` URI. `~` and an empty ref mean the index. */
function gitTarget(uri: monaco.Uri): { repo: string; rev: string; path: string } {
    const { path, ref } = parseGitUri(uri);
    const repo = getExtensionExports<GitExtensionApi>('tiny-vsc.git')
        ?.repositories()
        .filter((r) => path.startsWith(`${r.root}/`))
        .toSorted((a, b) => b.root.length - a.root.length)[0];
    if (!repo) throw new Error(`${path} is not in an open git repository.`);
    return { repo: repo.root, rev: ref === '~' ? '' : ref, path: path.slice(repo.root.length + 1) };
}

/** The bytes of a `git:` URI, base64-encoded, for `workspace.fs.readFile`. */
export async function gitFileBase64(uri: string): Promise<string> {
    const target = gitTarget(monaco.Uri.parse(uri));
    const bytes = await call<string | null>('git.showBytes', target);
    if (bytes === null) throw new Error(`${target.path} does not exist at '${target.rev || 'the index'}'.`);
    return bytes;
}

/** A read-only model for a `git:` URI, so `workspace.openTextDocument` and editors can show a file at a revision. */
export async function gitDocumentModel(uri: monaco.Uri): Promise<monaco.editor.ITextModel> {
    const target = gitTarget(uri);
    const shown = await call<{ exists: boolean; content: string }>('git.show', target);
    return monaco.editor.getModel(uri) ?? monaco.editor.createModel(shown.content, languageForPath(target.path), uri);
}

function isUriJson(value: unknown): value is { scheme: string; authority?: string; path: string; query?: string; fragment?: string } {
    return typeof value === 'object' && value !== null && 'scheme' in value && 'path' in value;
}

/** A side of `vscode.diff`. File URIs arrive as paths, other URIs as Uri JSON. Schemes without a git or file meaning open through their content provider. */
export function diffSide(arg: unknown): DiffSide {
    if (typeof arg === 'string') return { type: 'file', path: arg };
    if (!isUriJson(arg)) throw new Error('vscode.diff takes two Uris.');
    const uri = monaco.Uri.from({ scheme: arg.scheme, authority: arg.authority, path: arg.path, query: arg.query, fragment: arg.fragment });
    if (uri.scheme === 'git') return { type: 'git', ...gitTarget(uri) };
    if (uri.scheme === 'file') return { type: 'file', path: uri.fsPath };
    if (uri.scheme === 'untitled') return { type: 'file', path: `untitled:${uri.path}` };
    return { type: 'virtual', uri: uri.toString(), name: virtualInput(uri).name };
}

/** The file a diff side shows, for the tab title. */
export function diffSidePath(side: DiffSide): string {
    if (side.type === 'git') return `${side.repo}/${side.path}`;
    if (side.type === 'virtual') return side.name;
    return 'path' in side ? side.path : '';
}
