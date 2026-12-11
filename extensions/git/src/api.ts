import { call } from '@/lib/rpc';

/** One finished git invocation, for the Git output channel. */
export interface GitCommandEvent {
    repo: string;
    args: string[];
    code: number;
    durationMs: number;
    stderr: string;
}

const commandListeners = new Set<(event: GitCommandEvent) => void>();

/** Calls `listener` after every git command the frontend runs. Returns the unsubscribe function. */
export function onGitCommand(listener: (event: GitCommandEvent) => void): () => void {
    commandListeners.add(listener);
    return () => commandListeners.delete(listener);
}

function emitCommand(event: GitCommandEvent): void {
    for (const listener of commandListeners) listener(event);
}

/** Runs a git RPC and reports it to the command listeners, failures included. */
async function traced<T>(method: string, repo: string, args: string[], params: object, codeOf: (result: T) => { code: number; stderr: string } = () => ({ code: 0, stderr: '' })): Promise<T> {
    const start = performance.now();
    try {
        const result = await call<T>(method, params);
        emitCommand({ repo, args, durationMs: performance.now() - start, ...codeOf(result) });
        return result;
    } catch (err) {
        emitCommand({ repo, args, code: -1, durationMs: performance.now() - start, stderr: err instanceof Error ? err.message : String(err) });
        throw err;
    }
}

export class GitError extends Error {
    readonly args: string[];
    readonly stderr: string;
    readonly exitCode: number;

    constructor(args: string[], exitCode: number, stderr: string) {
        super(stderr.trim() || `git ${args.join(' ')} failed with exit code ${exitCode}`);
        this.name = 'GitError';
        this.args = args;
        this.exitCode = exitCode;
        this.stderr = stderr;
    }
}

export interface ExecResult {
    code: number;
    stdout: string;
    stderr: string;
}

export interface ExecOptions {
    stdin?: string;
    env?: Record<string, string>;
}

/** Runs git and returns the raw result without failing on a non-zero exit. */
export function gitRaw(repo: string, args: string[], options: ExecOptions = {}): Promise<ExecResult> {
    return traced<ExecResult>('git.exec', repo, args, { repo, args, stdin: options.stdin, env: options.env ?? {} }, (r) => r);
}

/** Runs git and returns stdout. Throws {@link GitError} on a non-zero exit. */
export async function git(repo: string, args: string[], options: ExecOptions = {}): Promise<string> {
    const result = await gitRaw(repo, args, options);
    if (result.code !== 0) throw new GitError(args, result.code, result.stderr || result.stdout);
    return result.stdout;
}

export interface BranchStatus {
    head?: string;
    oid?: string;
    upstream?: string;
    ahead: number;
    behind: number;
    detached: boolean;
}

/** `index` and `worktree` are git's XY letters: `.` unchanged, M, A, D, R, C, T, U, `?` untracked, `!` ignored. */
export interface StatusFile {
    path: string;
    origPath?: string;
    index: string;
    worktree: string;
    conflict: boolean;
    untracked: boolean;
    ignored: boolean;
    submodule: boolean;
}

export type RepoState = 'rebasing' | 'merging' | 'cherryPicking' | 'reverting' | 'bisecting';

export interface RepoStatus {
    branch: BranchStatus;
    files: StatusFile[];
    truncated: boolean;
    stashCount: number;
    state: RepoState | null;
    gitDir: string;
}

export interface RefName {
    kind: 'head' | 'branch' | 'remote' | 'tag' | 'stash';
    name: string;
    current?: boolean;
}

export interface Commit {
    hash: string;
    parents: string[];
    author: string;
    email: string;
    /** Author time, unix seconds. */
    time: number;
    committer: string;
    commitTime: number;
    refs: RefName[];
    subject: string;
}

export interface LogOptions {
    revs?: string[];
    /** Every branch and tag, plus HEAD. */
    all?: boolean;
    stash?: boolean;
    skip?: number;
    limit?: number;
    path?: string;
    follow?: boolean;
    author?: string;
    grep?: string;
    firstParent?: boolean;
}

export interface BlameCommit {
    hash: string;
    author: string;
    email: string;
    time: number;
    summary: string;
    uncommitted: boolean;
}

export interface Blame {
    commits: BlameCommit[];
    /** `lines[i]` indexes `commits` for line i + 1. */
    lines: number[];
}

export interface AuthorStats {
    name: string;
    email: string;
    commits: number;
    additions: number;
    deletions: number;
    files: number;
    activeDays: number;
    first: number;
    last: number;
    /** Contribution index. Weighted shares of commits, changed lines, active days and touched files, summing to 100. */
    index: number;
    /** Commits per week aligned with {@link RepoStats.weeks}, filled for the top 12 authors. */
    weekly: number[];
}

export interface RepoStats {
    totals: { commits: number; additions: number; deletions: number; authors: number; filesTouched: number; firstTime: number; lastTime: number };
    /** `[YYYY-MM-DD, commits]` for every day with commits. */
    days: [string, number][];
    weeks: { start: string; commits: number; additions: number; deletions: number; authors: number }[];
    /** `punchcard[weekday][hour]`, Monday first. */
    punchcard: number[][];
    authors: AuthorStats[];
    hotspots: { path: string; commits: number; additions: number; deletions: number; authors: number }[];
    truncated: boolean;
}

export interface LanguageStats {
    ext: string;
    files: number;
    lines: number;
    bytes: number;
}

export const status = (repo: string, ignored = false) => traced<RepoStatus>('git.status', repo, ['status'], { repo, ignored });
export const log = (repo: string, options: LogOptions = {}) => traced<Commit[]>('git.log', repo, ['log', ...(options.revs ?? [])], { repo, ...options });
export const show = (repo: string, rev: string, path: string) => traced<{ exists: boolean; binary: boolean; content: string }>('git.show', repo, ['show', `${rev}:${path}`], { repo, rev, path });
export const blame = (repo: string, path: string, content?: string) => traced<Blame>('git.blame', repo, ['blame', path], { repo, path, content });
export const stats = (repo: string, options: { rev?: string; since?: string; maxCommits?: number } = {}) => call<RepoStats>('git.stats', { repo, ...options });
export const languages = (repo: string) => call<LanguageStats[]>('git.languages', { repo });
export const findRepositories = (root: string, depth = 3) => call<string[]>('git.repos', { root, depth });

export interface Branch {
    name: string;
    /** Full ref name, like refs/heads/main or refs/remotes/origin/main. */
    ref: string;
    remote: boolean;
    hash: string;
    upstream?: string;
    ahead: number;
    behind: number;
    gone: boolean;
    current: boolean;
    time: number;
    subject: string;
    author: string;
}

const SEP = '\x1f';

export async function branches(repo: string): Promise<Branch[]> {
    const format = ['%(refname)', '%(refname:short)', '%(objectname)', '%(upstream:short)', '%(upstream:track,nobracket)', '%(HEAD)', '%(committerdate:unix)', '%(contents:subject)', '%(authorname)'].join(SEP);
    const out = await git(repo, ['for-each-ref', `--format=${format}`, '--sort=-committerdate', 'refs/heads', 'refs/remotes']);
    return out
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const [ref, name, hash, upstream, track, head, time, subject, author] = line.split(SEP);
            return {
                ref,
                name,
                remote: ref.startsWith('refs/remotes/'),
                hash,
                upstream: upstream || undefined,
                ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
                behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
                gone: track === 'gone',
                current: head === '*',
                time: Number(time),
                subject,
                author,
            };
        })
        .filter((b) => !b.ref.endsWith('/HEAD'));
}

export interface Tag {
    name: string;
    hash: string;
    time: number;
    subject: string;
    annotated: boolean;
}

export async function tags(repo: string): Promise<Tag[]> {
    const format = ['%(refname:short)', '%(objectname)', '%(*objectname)', '%(creatordate:unix)', '%(contents:subject)', '%(objecttype)'].join(SEP);
    const out = await git(repo, ['for-each-ref', `--format=${format}`, '--sort=-creatordate', 'refs/tags']);
    return out
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const [name, hash, peeled, time, subject, type] = line.split(SEP);
            return { name, hash: peeled || hash, time: Number(time), subject, annotated: type === 'tag' };
        });
}

export interface Stash {
    index: number;
    ref: string;
    hash: string;
    time: number;
    message: string;
}

export async function stashes(repo: string): Promise<Stash[]> {
    const out = await git(repo, ['stash', 'list', `--format=%gd${SEP}%H${SEP}%ct${SEP}%gs`]);
    return out
        .split('\n')
        .filter(Boolean)
        .map((line, index) => {
            const [ref, hash, time, message] = line.split(SEP);
            return { index, ref, hash, time: Number(time), message };
        });
}

export interface Remote {
    name: string;
    fetchUrl: string;
    pushUrl: string;
}

export async function remotes(repo: string): Promise<Remote[]> {
    const out = await git(repo, ['remote', '-v']);
    const byName = new Map<string, Remote>();
    for (const line of out.split('\n').filter(Boolean)) {
        const [name, url, kind] = line.split(/\s+/);
        const remote = byName.get(name) ?? { name, fetchUrl: '', pushUrl: '' };
        if (kind === '(fetch)') remote.fetchUrl = url;
        else remote.pushUrl = url;
        byName.set(name, remote);
    }
    return [...byName.values()];
}

export async function configGet(repo: string, key: string): Promise<string | undefined> {
    const result = await gitRaw(repo, ['config', '--get', key]);
    return result.code === 0 ? result.stdout.trim() : undefined;
}

export function configSet(repo: string, key: string, value: string): Promise<string> {
    return git(repo, ['config', key, value]);
}

export async function hasHead(repo: string): Promise<boolean> {
    return (await gitRaw(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
}

export function stage(repo: string, paths: string[]): Promise<string> {
    return git(repo, ['add', '-A', '--', ...paths]);
}

export async function unstage(repo: string, paths: string[]): Promise<string> {
    if (await hasHead(repo)) return git(repo, ['restore', '--staged', '--', ...paths]);
    return git(repo, ['rm', '--cached', '-r', '--quiet', '--', ...paths]);
}

/** Restores tracked files from the index. Untracked files must be deleted by the caller. */
export function discard(repo: string, paths: string[]): Promise<string> {
    return git(repo, ['restore', '--worktree', '--', ...paths]);
}

export interface CommitOptions {
    amend?: boolean;
    signoff?: boolean;
    all?: boolean;
    noVerify?: boolean;
    allowEmpty?: boolean;
}

export function commit(repo: string, message: string, options: CommitOptions = {}): Promise<string> {
    const args = ['commit', '--file=-', '--cleanup=strip'];
    if (options.amend) args.push('--amend');
    if (options.signoff) args.push('--signoff');
    if (options.all) args.push('--all');
    if (options.noVerify) args.push('--no-verify');
    if (options.allowEmpty) args.push('--allow-empty');
    return git(repo, args, { stdin: message });
}

/** Applies a patch to the index or worktree, used for staging single hunks or lines. */
export function applyPatch(repo: string, patch: string, options: { cached?: boolean; reverse?: boolean } = {}): Promise<string> {
    const args = ['apply', '--whitespace=nowarn', '--recount', '--unidiff-zero'];
    if (options.cached) args.push('--cached');
    if (options.reverse) args.push('--reverse');
    args.push('-');
    return git(repo, args, { stdin: patch });
}

export interface ChangedFile {
    status: string;
    path: string;
    origPath?: string;
    additions: number;
    deletions: number;
    binary: boolean;
}

export interface CommitDetails {
    hash: string;
    parents: string[];
    author: string;
    email: string;
    time: number;
    committer: string;
    committerEmail: string;
    commitTime: number;
    message: string;
    files: ChangedFile[];
}

/** Full message and changed files of a commit, compared to its first parent. */
export async function commitDetails(repo: string, hash: string): Promise<CommitDetails> {
    const header = await git(repo, ['show', '-s', `--format=%H${SEP}%P${SEP}%aN${SEP}%aE${SEP}%at${SEP}%cN${SEP}%cE${SEP}%ct${SEP}%B`, hash]);
    const [h, parents, author, email, time, committer, committerEmail, commitTime, ...message] = header.split(SEP);
    const parentList = parents.split(' ').filter(Boolean);
    const base = parentList[0] ?? '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
    const [nameStatus, numstat] = await Promise.all([
        git(repo, ['diff', '--name-status', '-z', '-M', base, h]),
        git(repo, ['diff', '--numstat', '-z', '-M', base, h]),
    ]);
    return {
        hash: h,
        parents: parentList,
        author,
        email,
        time: Number(time),
        committer,
        committerEmail,
        commitTime: Number(commitTime),
        message: message.join(SEP).trim(),
        files: mergeDiffStats(nameStatus, numstat),
    };
}

/** Combines `--name-status -z` and `--numstat -z` output of the same diff. */
export function mergeDiffStats(nameStatus: string, numstat: string): ChangedFile[] {
    const files: ChangedFile[] = [];
    const fields = nameStatus.split('\0').filter((f, i, all) => f !== '' || i < all.length - 1);
    for (let i = 0; i < fields.length; ) {
        const status = fields[i++];
        if (!status) continue;
        if (status.startsWith('R') || status.startsWith('C')) {
            files.push({ status: status[0], origPath: fields[i], path: fields[i + 1], additions: 0, deletions: 0, binary: false });
            i += 2;
        } else {
            files.push({ status: status[0], path: fields[i], additions: 0, deletions: 0, binary: false });
            i += 1;
        }
    }
    const stats = numstat.split('\0');
    let fileIndex = 0;
    for (let i = 0; i < stats.length && fileIndex < files.length; i += 1) {
        const entry = stats[i];
        if (!entry) continue;
        const [adds, dels, path] = entry.split('\t');
        if (path === '') i += 2;
        const file = files[fileIndex++];
        file.binary = adds === '-';
        file.additions = Number(adds) || 0;
        file.deletions = Number(dels) || 0;
    }
    return files;
}

/** Parses `owner/repo` from a GitHub remote URL (https or ssh). */
export function parseGitHubRemote(url: string): { owner: string; repo: string } | undefined {
    const match = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(url.trim());
    return match ? { owner: match[1], repo: match[2] } : undefined;
}
