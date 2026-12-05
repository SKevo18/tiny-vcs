import { Disposable, EventEmitter } from './events';
import { reportIgnored, rpc } from './host';
import { Uri } from './uri';
import { toExtensionBytes } from './workspace';

/** One repository as the window sends it. Mirrors Tiny VSC's git status plus the refs the shim needs. */
export interface GitRepoDto {
    root: string;
    head?: { name?: string; commit?: string; upstream?: string; ahead: number; behind: number; detached: boolean };
    files: { path: string; origPath?: string; index: string; worktree: string; conflict: boolean; untracked: boolean; ignored: boolean }[];
    refs: GitRefDto[];
    remotes: { name: string; fetchUrl?: string; pushUrl?: string }[];
    submodules: { name: string; path: string; url: string }[];
    input: string;
}

export interface GitRefDto {
    type: RefType;
    name: string;
    commit?: string;
    remote?: string;
    upstream?: string;
}

export interface GitStateDto {
    enabled: boolean;
    repositories: GitRepoDto[];
}

interface ExecResult {
    code: number;
    stdout: string;
    stderr: string;
}

export enum RefType {
    Head = 0,
    RemoteHead = 1,
    Tag = 2,
}

enum Status {
    INDEX_MODIFIED,
    INDEX_ADDED,
    INDEX_DELETED,
    INDEX_RENAMED,
    INDEX_COPIED,
    MODIFIED,
    DELETED,
    UNTRACKED,
    IGNORED,
    INTENT_TO_ADD,
    INTENT_TO_RENAME,
    TYPE_CHANGED,
    ADDED_BY_US,
    ADDED_BY_THEM,
    DELETED_BY_US,
    DELETED_BY_THEM,
    BOTH_ADDED,
    BOTH_DELETED,
    BOTH_MODIFIED,
}

const ForcePushMode = { Force: 0, ForceWithLease: 1, ForceWithLeaseIfIncludes: 2 } as const;

const INDEX_STATUS: Record<string, Status> = { M: Status.INDEX_MODIFIED, T: Status.INDEX_MODIFIED, A: Status.INDEX_ADDED, D: Status.INDEX_DELETED, R: Status.INDEX_RENAMED, C: Status.INDEX_COPIED };
const WORKTREE_STATUS: Record<string, Status> = { M: Status.MODIFIED, D: Status.DELETED, A: Status.INTENT_TO_ADD, R: Status.INTENT_TO_RENAME, T: Status.TYPE_CHANGED };
const CONFLICT_STATUS: Record<string, Status> = {
    DD: Status.BOTH_DELETED,
    AU: Status.ADDED_BY_US,
    UD: Status.DELETED_BY_THEM,
    UA: Status.ADDED_BY_THEM,
    DU: Status.DELETED_BY_US,
    AA: Status.BOTH_ADDED,
    UU: Status.BOTH_MODIFIED,
};

const SEP = '\x1f';
const RECORD = '\x1e';

export class GitError extends Error {
    readonly gitArgs: string[];
    readonly stderr: string;
    readonly exitCode: number;
    readonly gitErrorCode: string | undefined;

    constructor(args: string[], result: ExecResult) {
        super(result.stderr.trim() || `git ${args.join(' ')} failed with exit code ${result.code}`);
        this.name = 'GitError';
        this.gitArgs = args;
        this.stderr = result.stderr;
        this.exitCode = result.code;
        this.gitErrorCode = undefined;
    }
}

interface Change {
    uri: Uri;
    originalUri: Uri;
    renameUri: Uri | undefined;
    status: Status;
}

interface Branch {
    type: RefType;
    name?: string;
    commit?: string;
    remote?: string;
    upstream?: { remote: string; name: string; commit?: string };
    ahead?: number;
    behind?: number;
}

interface Commit {
    hash: string;
    message: string;
    parents: string[];
    authorDate?: Date;
    authorName?: string;
    authorEmail?: string;
    commitDate?: Date;
}

function fileUri(root: string, relative: string): Uri {
    return Uri.joinPath(Uri.file(root), ...relative.split('/'));
}

function toChange(root: string, file: GitRepoDto['files'][number], status: Status, renamed: boolean): Change {
    const uri = fileUri(root, file.path);
    return { uri, originalUri: renamed && file.origPath ? fileUri(root, file.origPath) : uri, renameUri: renamed ? uri : undefined, status };
}

interface Changes {
    merge: Change[];
    index: Change[];
    workingTree: Change[];
}

function changesOf(dto: GitRepoDto): Changes {
    const merge: Change[] = [];
    const index: Change[] = [];
    const workingTree: Change[] = [];
    for (const file of dto.files) {
        if (file.ignored) continue;
        if (file.conflict) {
            merge.push(toChange(dto.root, file, CONFLICT_STATUS[`${file.index}${file.worktree}`] ?? Status.BOTH_MODIFIED, false));
        } else if (file.untracked) {
            workingTree.push(toChange(dto.root, file, Status.UNTRACKED, false));
        } else {
            const staged = INDEX_STATUS[file.index];
            if (staged !== undefined) index.push(toChange(dto.root, file, staged, staged === Status.INDEX_RENAMED || staged === Status.INDEX_COPIED));
            const changed = WORKTREE_STATUS[file.worktree];
            if (changed !== undefined) workingTree.push(toChange(dto.root, file, changed, false));
        }
    }
    return { merge, index, workingTree };
}

function splitUpstream(upstream: string, remotes: { name: string }[]): { remote: string; name: string } {
    const remote = remotes.map((r) => r.name).find((name) => upstream.startsWith(`${name}/`)) ?? upstream.split('/')[0];
    return { remote, name: upstream.slice(remote.length + 1) };
}

function headOf(dto: GitRepoDto): Branch | undefined {
    const head = dto.head;
    if (!head) return undefined;
    const upstream = head.upstream ? { ...splitUpstream(head.upstream, dto.remotes), commit: dto.refs.find((r) => r.type === RefType.RemoteHead && r.name === head.upstream)?.commit } : undefined;
    return { type: RefType.Head, name: head.detached ? undefined : head.name, commit: head.commit, upstream, ahead: upstream ? head.ahead : undefined, behind: upstream ? head.behind : undefined };
}

function toRef(ref: GitRefDto, remotes: { name: string }[]): Branch {
    if (ref.type === RefType.Head && ref.upstream) return { type: ref.type, name: ref.name, commit: ref.commit, upstream: splitUpstream(ref.upstream, remotes) };
    return { type: ref.type, name: ref.name, commit: ref.commit, remote: ref.remote };
}

/** Parses `git diff --name-status -z` into changes. */
function parseNameStatus(root: string, output: string): Change[] {
    const fields = output.split('\0');
    const changes: Change[] = [];
    for (let i = 0; i < fields.length; ) {
        const code = fields[i++];
        if (!code) continue;
        const letter = code[0];
        if (letter === 'R' || letter === 'C') {
            const original = fileUri(root, fields[i]);
            const uri = fileUri(root, fields[i + 1]);
            i += 2;
            changes.push({ uri, originalUri: original, renameUri: uri, status: letter === 'R' ? Status.INDEX_RENAMED : Status.INDEX_COPIED });
            continue;
        }
        const uri = fileUri(root, fields[i++]);
        changes.push({ uri, originalUri: uri, renameUri: undefined, status: INDEX_STATUS[letter] ?? Status.MODIFIED });
    }
    return changes;
}

const COMMIT_FORMAT = ['%H', '%P', '%aN', '%aE', '%at', '%ct', '%B'].join(SEP);

function parseCommit(record: string): Commit {
    const [hash, parents, authorName, authorEmail, authorTime, commitTime, ...message] = record.replace(/^\n/, '').split(SEP);
    return {
        hash,
        parents: parents ? parents.split(' ') : [],
        authorName,
        authorEmail,
        authorDate: new Date(Number(authorTime) * 1000),
        commitDate: new Date(Number(commitTime) * 1000),
        message: message.join(SEP).trimEnd(),
    };
}

interface LogOptions {
    maxEntries?: number;
    path?: string;
    range?: string;
    reverse?: boolean;
    sortByAuthorDate?: boolean;
    author?: string;
    grep?: string;
    refNames?: string[];
    maxParents?: number;
    skip?: number;
}

function logArgs(options: LogOptions): string[] {
    const args = ['log', `--format=${RECORD}${COMMIT_FORMAT}`, '-z', `-n${options.maxEntries ?? 32}`];
    if (options.skip) args.push(`--skip=${options.skip}`);
    if (options.reverse) args.push('--reverse');
    if (options.sortByAuthorDate) args.push('--author-date-order');
    if (options.author) args.push(`--author=${options.author}`);
    if (options.grep) args.push(`--grep=${options.grep}`);
    if (options.maxParents !== undefined) args.push(`--max-parents=${options.maxParents}`);
    if (options.range) args.push(options.range);
    else if (options.refNames?.length) args.push(...options.refNames);
    if (options.path) args.push('--', options.path);
    return args;
}

/** The window-side inputBox of a repository, the commit message box of Tiny VSC's Source Control view. */
class RepositoryInputBox {
    #value = '';
    readonly #root: string;
    placeholder = '';
    enabled = true;
    visible = true;

    constructor(root: string) {
        this.#root = root;
    }

    get value(): string {
        return this.#value;
    }

    set value(value: string) {
        this.#value = value;
        rpc().notify('$gitSetInput', this.#root, value);
    }

    receive(value: string): void {
        this.#value = value;
    }
}

class RepositoryState {
    dto: GitRepoDto;
    readonly changed = new EventEmitter<void>();
    readonly onDidChange = this.changed.event;
    #changes: Changes;

    constructor(dto: GitRepoDto) {
        this.dto = dto;
        this.#changes = changesOf(dto);
    }

    update(dto: GitRepoDto): void {
        this.dto = dto;
        this.#changes = changesOf(dto);
        this.changed.fire();
    }

    get HEAD(): Branch | undefined {
        return headOf(this.dto);
    }

    get refs(): Branch[] {
        return this.dto.refs.map((r) => toRef(r, this.dto.remotes));
    }

    get remotes() {
        return this.dto.remotes.map((r) => ({ ...r, isReadOnly: false }));
    }

    get submodules() {
        return this.dto.submodules;
    }

    get rebaseCommit(): Commit | undefined {
        return undefined;
    }

    get mergeChanges(): Change[] {
        return this.#changes.merge;
    }

    get indexChanges(): Change[] {
        return this.#changes.index;
    }

    get workingTreeChanges(): Change[] {
        return this.#changes.workingTree;
    }

    get untrackedChanges(): Change[] {
        return [];
    }
}

function exec(root: string, args: string[], options: { stdin?: string; refresh?: boolean } = {}): Promise<ExecResult> {
    return rpc().request<ExecResult>('$gitExec', root, args, options);
}

async function git(root: string, args: string[], options: { stdin?: string; refresh?: boolean } = {}): Promise<string> {
    const result = await exec(root, args, options);
    if (result.code !== 0) throw new GitError(args, result);
    return result.stdout;
}

/** Mutating commands refresh Tiny VSC's status afterwards. Read-only ones must not, or consumers that read on every change would loop. */
const write = (root: string, args: string[], stdin?: string) => git(root, args, { refresh: true, stdin });

class Repository {
    readonly rootUri: Uri;
    readonly inputBox: RepositoryInputBox;
    readonly state: RepositoryState;
    readonly ui = { selected: true, onDidChange: new EventEmitter<void>().event };
    readonly #root: string;

    constructor(dto: GitRepoDto) {
        this.#root = dto.root;
        this.rootUri = Uri.file(dto.root);
        this.inputBox = new RepositoryInputBox(dto.root);
        this.inputBox.receive(dto.input);
        this.state = new RepositoryState(dto);
    }

    #relative(path: string): string {
        const prefix = this.#root.endsWith('/') ? this.#root : `${this.#root}/`;
        return path.startsWith(prefix) ? path.slice(prefix.length) : path;
    }

    #paths(paths: (string | Uri)[]): string[] {
        return paths.map((p) => (typeof p === 'string' ? p : p.fsPath));
    }

    async status(): Promise<void> {
        await rpc().request('$gitRefresh', this.#root);
    }

    async getConfigs(): Promise<{ key: string; value: string }[]> {
        const out = await git(this.#root, ['config', '--list', '-z']);
        return out
            .split('\0')
            .filter(Boolean)
            .map((entry) => {
                const newline = entry.indexOf('\n');
                return newline === -1 ? { key: entry, value: '' } : { key: entry.slice(0, newline), value: entry.slice(newline + 1) };
            });
    }

    async getConfig(key: string): Promise<string> {
        const result = await exec(this.#root, ['config', '--get', key]);
        if (result.code === 1) return '';
        if (result.code !== 0) throw new GitError(['config', '--get', key], result);
        return result.stdout.trim();
    }

    async getGlobalConfig(key: string): Promise<string> {
        const result = await exec(this.#root, ['config', '--global', '--get', key]);
        return result.code === 0 ? result.stdout.trim() : '';
    }

    setConfig(key: string, value: string): Promise<string> {
        return git(this.#root, ['config', '--local', key, value]);
    }

    unsetConfig(key: string): Promise<string> {
        return git(this.#root, ['config', '--local', '--unset', key]);
    }

    async getObjectDetails(treeish: string, path: string): Promise<{ mode: string; object: string; size: number }> {
        const out = await git(this.#root, ['ls-tree', '-l', treeish, '--', this.#relative(path)]);
        const [mode, , object, size] = out.trim().split(/\s+/);
        return { mode, object, size: Number(size) || 0 };
    }

    async detectObjectType(): Promise<{ mimetype: string; encoding?: string }> {
        return { mimetype: 'text/plain' };
    }

    show(ref: string, path: string): Promise<string> {
        return git(this.#root, ['show', `${ref}:${this.#relative(path)}`]);
    }

    async buffer(ref: string, path: string): Promise<Uint8Array> {
        const base64 = await rpc().request<string | null>('$gitShowBytes', this.#root, ref, this.#relative(path));
        if (base64 === null) throw new Error(`${path} does not exist at '${ref}'.`);
        return toExtensionBytes(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    }

    async getCommit(ref: string): Promise<Commit> {
        const out = await git(this.#root, ['show', '-s', `--format=${COMMIT_FORMAT}`, ref]);
        return parseCommit(out);
    }

    async log(options: LogOptions = {}): Promise<Commit[]> {
        const result = await exec(this.#root, logArgs(options));
        if (result.code !== 0) {
            // A repository without commits has no log, like VS Code's empty result.
            if (/does not have any commits|unknown revision/.test(result.stderr)) return [];
            throw new GitError(logArgs(options), result);
        }
        return result.stdout
            .split(RECORD)
            .filter((r) => r.trim())
            .map((r) => parseCommit(r.replace(/\0+$/, '')));
    }

    blame(path: string): Promise<string> {
        return git(this.#root, ['blame', '--', this.#relative(path)]);
    }

    async add(paths: (string | Uri)[]): Promise<void> {
        await write(this.#root, ['add', '-A', '--', ...this.#paths(paths)]);
    }

    async revert(paths: (string | Uri)[]): Promise<void> {
        await write(this.#root, ['checkout', '-q', '--', ...this.#paths(paths)]);
    }

    async clean(paths: (string | Uri)[]): Promise<void> {
        const list = this.#paths(paths);
        await write(this.#root, ['clean', '-f', '-q', '--', ...list]);
        await exec(this.#root, ['checkout', '-q', '--', ...list], { refresh: true });
    }

    async apply(patch: string, reverse?: boolean): Promise<void> {
        await write(this.#root, ['apply', ...(reverse ? ['--reverse'] : []), '-'], patch);
    }

    diff(cached?: boolean): Promise<string> {
        return git(this.#root, ['diff', ...(cached ? ['--cached'] : [])]);
    }

    async #changesOrPatch(args: string[], path: string | undefined): Promise<Change[] | string> {
        if (path) return git(this.#root, [...args, '--', this.#relative(path)]);
        return parseNameStatus(this.#root, await git(this.#root, [...args, '--name-status', '-z']));
    }

    diffWithHEAD(path?: string): Promise<Change[] | string> {
        return this.#changesOrPatch(['diff', 'HEAD'], path);
    }

    diffWith(ref: string, path?: string): Promise<Change[] | string> {
        return this.#changesOrPatch(['diff', ref], path);
    }

    diffIndexWithHEAD(path?: string): Promise<Change[] | string> {
        return this.#changesOrPatch(['diff', '--cached', 'HEAD'], path);
    }

    diffIndexWith(ref: string, path?: string): Promise<Change[] | string> {
        return this.#changesOrPatch(['diff', '--cached', ref], path);
    }

    diffBlobs(object1: string, object2: string): Promise<string> {
        return git(this.#root, ['diff', object1, object2]);
    }

    diffBetween(ref1: string, ref2: string, path?: string): Promise<Change[] | string> {
        return this.#changesOrPatch(['diff', `${ref1}...${ref2}`], path);
    }

    async hashObject(data: string): Promise<string> {
        return (await git(this.#root, ['hash-object', '-w', '--stdin'], { stdin: data })).trim();
    }

    async createBranch(name: string, checkout: boolean, ref?: string): Promise<void> {
        await write(this.#root, checkout ? ['checkout', '-q', '-b', name, ...(ref ? [ref] : [])] : ['branch', name, ...(ref ? [ref] : [])]);
    }

    async deleteBranch(name: string, force?: boolean): Promise<void> {
        await write(this.#root, ['branch', force ? '-D' : '-d', name]);
    }

    async getRefs(query: { pattern?: string; count?: number; contains?: string; sort?: 'alphabetically' | 'committerdate' } = {}): Promise<Branch[]> {
        const format = ['%(refname)', '%(objectname)', '%(*objectname)', '%(upstream:short)'].join(SEP);
        const args = ['for-each-ref', `--format=${format}`];
        if (query.sort === 'committerdate') args.push('--sort=-committerdate');
        if (query.count) args.push(`--count=${query.count}`);
        if (query.contains) args.push(`--contains=${query.contains}`);
        args.push(...(query.pattern ? [query.pattern.startsWith('refs/') ? query.pattern : `refs/${query.pattern}`] : ['refs/heads', 'refs/remotes', 'refs/tags']));
        return parseRefs(await git(this.#root, args)).map((r) => toRef(r, this.state.dto.remotes));
    }

    async getBranches(query: { remote?: boolean; pattern?: string; count?: number; contains?: string; sort?: 'alphabetically' | 'committerdate' } = {}): Promise<Branch[]> {
        const refs = await this.getRefs({ ...query, pattern: query.pattern ?? undefined });
        return refs.filter((r) => r.type === RefType.Head || (query.remote && r.type === RefType.RemoteHead));
    }

    async getBranch(name: string): Promise<Branch> {
        if (name === 'HEAD' && this.state.HEAD) return this.state.HEAD;
        const [local] = await this.getRefs({ pattern: `refs/heads/${name}` });
        const branch = local ?? (await this.getRefs({ pattern: `refs/remotes/${name}` }))[0];
        if (!branch) throw new Error(`No such branch: ${name}`);
        if (branch.upstream) {
            const counts = await exec(this.#root, ['rev-list', '--left-right', '--count', `${name}...${branch.upstream.remote}/${branch.upstream.name}`]);
            const [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number);
            return { ...branch, ahead: ahead || 0, behind: behind || 0 };
        }
        return branch;
    }

    async getBranchBase(ref: string): Promise<Branch | undefined> {
        const base = await this.getConfig(`branch.${ref}.vscode-merge-base`);
        if (base) return this.getBranch(base).catch(() => undefined);
        const branch = await this.getBranch(ref).catch(() => undefined);
        return branch?.upstream ? this.getBranch(`${branch.upstream.remote}/${branch.upstream.name}`).catch(() => undefined) : undefined;
    }

    async setBranchUpstream(name: string, upstream: string): Promise<void> {
        await write(this.#root, ['branch', `--set-upstream-to=${upstream}`, name]);
    }

    async getMergeBase(ref1: string, ref2: string): Promise<string | undefined> {
        const result = await exec(this.#root, ['merge-base', ref1, ref2]);
        return result.code === 0 ? result.stdout.trim() : undefined;
    }

    async tag(name: string, upstream: string): Promise<void> {
        await write(this.#root, ['tag', name, upstream]);
    }

    async deleteTag(name: string): Promise<void> {
        await write(this.#root, ['tag', '-d', name]);
    }

    async checkout(treeish: string): Promise<void> {
        await write(this.#root, ['checkout', '-q', treeish]);
    }

    async addRemote(name: string, url: string): Promise<void> {
        await write(this.#root, ['remote', 'add', name, url]);
    }

    async removeRemote(name: string): Promise<void> {
        await write(this.#root, ['remote', 'remove', name]);
    }

    async renameRemote(name: string, newName: string): Promise<void> {
        await write(this.#root, ['remote', 'rename', name, newName]);
    }

    async fetch(arg?: string | { remote?: string; ref?: string; all?: boolean; prune?: boolean; depth?: number }, ref?: string, depth?: number): Promise<void> {
        const options = typeof arg === 'object' ? arg : { remote: arg, ref, depth };
        const args = ['fetch'];
        if (options.all) args.push('--all');
        if (options.prune) args.push('--prune');
        if (options.depth) args.push(`--depth=${options.depth}`);
        if (options.remote && !options.all) args.push(options.remote, ...(options.ref ? [options.ref] : []));
        await write(this.#root, args);
    }

    async pull(unshallow?: boolean): Promise<void> {
        await write(this.#root, ['pull', ...(unshallow ? ['--unshallow'] : [])]);
    }

    async push(remoteName?: string, branchName?: string, setUpstream?: boolean, force?: number): Promise<void> {
        const args = ['push'];
        if (setUpstream) args.push('-u');
        if (force === ForcePushMode.Force) args.push('--force');
        else if (force === ForcePushMode.ForceWithLease) args.push('--force-with-lease');
        else if (force === ForcePushMode.ForceWithLeaseIfIncludes) args.push('--force-with-lease', '--force-if-includes');
        if (remoteName) args.push(remoteName, ...(branchName ? [branchName] : []));
        await write(this.#root, args);
    }

    async commit(message: string, options: { all?: boolean | 'tracked'; amend?: boolean; signoff?: boolean; empty?: boolean; noVerify?: boolean } = {}): Promise<void> {
        const args = ['commit', '--file=-', '--cleanup=strip'];
        if (options.all) args.push('--all');
        if (options.amend) args.push('--amend');
        if (options.signoff) args.push('--signoff');
        if (options.empty) args.push('--allow-empty');
        if (options.noVerify) args.push('--no-verify');
        await write(this.#root, args, message);
    }

    async merge(ref: string): Promise<void> {
        await write(this.#root, ['merge', ref]);
    }

    async mergeAbort(): Promise<void> {
        await write(this.#root, ['merge', '--abort']);
    }

    async createStash(message?: string, includeUntracked?: boolean): Promise<void> {
        await write(this.#root, ['stash', 'push', ...(includeUntracked ? ['-u'] : []), ...(message ? ['-m', message] : [])]);
    }

    async applyStash(index?: number): Promise<void> {
        await write(this.#root, ['stash', 'apply', ...(index === undefined ? [] : [`stash@{${index}}`])]);
    }

    async popStash(index?: number): Promise<void> {
        await write(this.#root, ['stash', 'pop', ...(index === undefined ? [] : [`stash@{${index}}`])]);
    }

    async dropStash(index?: number): Promise<void> {
        await write(this.#root, ['stash', 'drop', ...(index === undefined ? [] : [`stash@{${index}}`])]);
    }
}

/** Parses `for-each-ref` output in the format of {@link Repository.getRefs}. The window uses the same format. */
export function parseRefs(output: string): GitRefDto[] {
    const refs: GitRefDto[] = [];
    for (const line of output.split('\n')) {
        if (!line) continue;
        const [ref, object, peeled, upstream] = line.split(SEP);
        if (ref.startsWith('refs/heads/')) refs.push({ type: RefType.Head, name: ref.slice(11), commit: object, upstream: upstream || undefined });
        else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) {
            const name = ref.slice(13);
            refs.push({ type: RefType.RemoteHead, name, commit: object, remote: name.split('/')[0] });
        } else if (ref.startsWith('refs/tags/')) refs.push({ type: RefType.Tag, name: ref.slice(10), commit: peeled || object });
    }
    return refs;
}

/** The repositories of Tiny VSC's git extension, shared by every extension in this host. */
class GitModel {
    readonly repositories = new Map<string, Repository>();
    readonly opened = new EventEmitter<Repository>();
    readonly closed = new EventEmitter<Repository>();
    readonly stateChanged = new EventEmitter<'uninitialized' | 'initialized'>();
    readonly enablementChanged = new EventEmitter<boolean>();
    state: 'uninitialized' | 'initialized' = 'uninitialized';
    enabled = true;
    readonly ready: Promise<void>;
    readonly #sent = new Map<string, string>();

    constructor() {
        rpc().handle('$gitState', (state: GitStateDto) => this.apply(state));
        rpc().handle('$gitInput', (root: string, value: string) => this.repositories.get(root)?.inputBox.receive(value));
        this.ready = rpc()
            .request<GitStateDto>('$gitSubscribe')
            .then((state) => this.apply(state));
    }

    apply(state: GitStateDto): void {
        if (state.enabled !== this.enabled) {
            this.enabled = state.enabled;
            this.enablementChanged.fire(state.enabled);
        }
        const seen = new Set<string>();
        for (const dto of state.repositories) {
            seen.add(dto.root);
            const json = JSON.stringify({ ...dto, input: '' });
            const existing = this.repositories.get(dto.root);
            if (!existing) {
                const repository = new Repository(dto);
                this.repositories.set(dto.root, repository);
                this.#sent.set(dto.root, json);
                this.opened.fire(repository);
            } else if (this.#sent.get(dto.root) !== json) {
                this.#sent.set(dto.root, json);
                existing.inputBox.receive(dto.input);
                existing.state.update(dto);
            }
        }
        for (const [root, repository] of this.repositories) {
            if (seen.has(root)) continue;
            this.repositories.delete(root);
            this.#sent.delete(root);
            this.closed.fire(repository);
        }
        if (this.state === 'uninitialized') {
            this.state = 'initialized';
            this.stateChanged.fire('initialized');
        }
    }

    repositoryFor(path: string): Repository | undefined {
        return [...this.repositories.values()]
            .filter((r) => path === r.rootUri.fsPath || path.startsWith(`${r.rootUri.fsPath}/`))
            .toSorted((a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length)[0];
    }
}

let model: GitModel | undefined;

function gitModel(): GitModel {
    model ??= new GitModel();
    return model;
}

export function whenGitReady(): Promise<void> {
    return gitModel().ready;
}

function toGitUri(uri: Uri, ref: string): Uri {
    return uri.with({ scheme: 'git', path: uri.path, query: JSON.stringify({ path: uri.fsPath, ref }) });
}

function ignoredRegistrations(extensionId: string, names: string[]): Record<string, () => Disposable> {
    return Object.fromEntries(
        names.map((name) => [
            name,
            () => {
                reportIgnored(extensionId, `git.${name}`);
                return new Disposable(() => undefined);
            },
        ]),
    );
}

function createGitApi(extensionId: string) {
    const git = gitModel();
    return {
        get state() {
            return git.state;
        },
        onDidChangeState: git.stateChanged.event,
        onDidPublish: new EventEmitter<unknown>().event,
        git: { path: 'git' },
        get repositories() {
            return [...git.repositories.values()];
        },
        onDidOpenRepository: git.opened.event,
        onDidCloseRepository: git.closed.event,
        toGitUri,
        getRepository: (uri: Uri) => git.repositoryFor(uri.fsPath) ?? null,
        getRepositoryRoot: async (uri: Uri) => git.repositoryFor(uri.fsPath)?.rootUri ?? null,
        init: async (root: Uri) => {
            await rpc().request('$gitInit', root.fsPath);
            return git.repositories.get(root.fsPath) ?? null;
        },
        openRepository: async (root: Uri) => {
            const opened = await rpc().request<string | null>('$gitOpenRepository', root.fsPath);
            return opened ? (git.repositories.get(opened) ?? null) : null;
        },
        ...ignoredRegistrations(extensionId, [
            'registerRemoteSourcePublisher',
            'registerRemoteSourceProvider',
            'registerCredentialsProvider',
            'registerPostCommitCommandsProvider',
            'registerPushErrorHandler',
            'registerBranchProtectionProvider',
            'registerSourceControlHistoryItemDetailsProvider',
        ]),
    };
}

/** The exports of `vscode.git` one extension sees, backed by Tiny VSC's git extension. */
export function gitExtensionExports(extensionId: string) {
    const git = gitModel();
    return {
        get enabled() {
            return git.enabled;
        },
        onDidChangeEnablement: git.enablementChanged.event,
        getAPI: (version: number) => {
            if (version !== 1) throw new Error(`No API version ${version} found.`);
            return createGitApi(extensionId);
        },
    };
}
