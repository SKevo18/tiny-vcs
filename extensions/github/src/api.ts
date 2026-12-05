import { parseGitHubRemote, remotes } from '@ext/git/src/api';
import type { Repository } from '@ext/git/src/repository';
import { formatDate } from '@/lib/format';
import { call } from '@/lib/rpc';
import { setting } from '@/lib/settings';

interface ApiResponse<T> {
    status: number;
    link: string | null;
    body: T;
}

export class GitHubError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.name = 'GitHubError';
        this.status = status;
    }
}

export interface RequestOptions {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    accept?: string;
}

function bodyMessage(body: unknown): string | undefined {
    if (typeof body === 'string') return body.trim().slice(0, 300) || undefined;
    if (body && typeof body === 'object' && 'message' in body) {
        const errors = 'errors' in body && Array.isArray(body.errors) ? body.errors.map((e: { message?: string }) => e.message).filter(Boolean) : [];
        return [String(body.message), ...errors].join('. ');
    }
    return undefined;
}

async function rateLimitMessage(): Promise<string> {
    try {
        const limits = await call<ApiResponse<{ rate: { reset: number } }>>('github.api', { method: 'GET', path: '/rate_limit' });
        return `GitHub API rate limit exceeded. It resets at ${formatDate(limits.body.rate.reset)}.`;
    } catch {
        return 'GitHub API rate limit exceeded. Try again later.';
    }
}

async function toError(response: ApiResponse<unknown>, path: string): Promise<GitHubError> {
    const message = bodyMessage(response.body) ?? `HTTP ${response.status}`;
    if ((response.status === 403 || response.status === 429) && /rate limit/i.test(message)) {
        return new GitHubError(response.status, await rateLimitMessage());
    }
    if (response.status === 404) return new GitHubError(404, `Not found on GitHub (${path.split('?')[0]}). The repository may be private or the token lacks access.`);
    if (response.status === 401) return new GitHubError(401, 'GitHub rejected the token. Sign in again with `gh auth login` or update github.token.');
    return new GitHubError(response.status, `GitHub: ${message}`);
}

/** Sends a REST request and returns the raw response. Throws {@link GitHubError} for non-2xx statuses. */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    const auth = await authenticate(setting<string>('github.token'), false);
    if (!auth.authenticated) throw new GitHubError(401, 'Sign in to GitHub with `gh auth login` or set github.token.');
    const response = await call<ApiResponse<T>>('github.api', { method: options.method ?? 'GET', path, body: options.body, accept: options.accept });
    if (response.status < 200 || response.status >= 300) throw await toError(response, path);
    return response;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return (await request<T>(path, options)).body;
}

/** URL of the `rel="next"` page in a Link header. */
export function nextLink(link: string | null): string | undefined {
    return link ? /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] : undefined;
}

export interface Page<T> {
    items: T[];
    next?: string;
}

/** Fetches one page of a list endpoint. `select` unwraps search results and similar envelopes. */
export async function page<T>(path: string, select: (body: unknown) => T[] = (body) => body as T[]): Promise<Page<T>> {
    const response = await request<unknown>(path);
    return { items: select(response.body), next: nextLink(response.link) };
}

/** Follows Link headers until `max` items are collected or the list ends. */
export async function paginate<T>(path: string, max = 300, select?: (body: unknown) => T[]): Promise<T[]> {
    const items: T[] = [];
    let next: string | undefined = path;
    while (next && items.length < max) {
        const result: Page<T> = await page<T>(next, select);
        items.push(...result.items);
        next = result.next;
    }
    return items.slice(0, max);
}

/** Selects the array under `key` of an envelope such as `{ total_count, items }`. */
export function listField<T>(key: string): (body: unknown) => T[] {
    return (body) => {
        if (!body || typeof body !== 'object' || !(key in body)) return [];
        const value: unknown = Reflect.get(body, key);
        // GitHub documents the element type of each envelope, the array check guards the shape.
        return Array.isArray(value) ? (value as T[]) : [];
    };
}

export interface AuthState {
    authenticated: boolean;
    login?: string;
    name?: string;
    avatarUrl?: string;
    source?: string;
    error?: unknown;
}

let authentication: Promise<AuthState> | undefined;
let authenticationToken: string | undefined;

/** Reuses sign-in work and its result until the token changes or the user explicitly refreshes it. */
export function authenticate(token: string | undefined, refresh: boolean): Promise<AuthState> {
    const normalized = token || undefined;
    if (!refresh && authentication && authenticationToken === normalized) return authentication;
    authenticationToken = normalized;
    const pending = call<AuthState>('github.auth', { token: normalized, refresh });
    authentication = pending;
    void pending.catch(() => {
        if (authentication === pending) authentication = undefined;
    });
    return pending;
}

export function forgetAuthentication(): void {
    authentication = undefined;
    authenticationToken = undefined;
}

export interface RepoRef {
    owner: string;
    repo: string;
    /** Name of the git remote pointing at this repository. */
    remote: string;
    /** Local repository root. */
    root: string;
}

/** Resolves the GitHub repository of a local repository from its remotes, preferring `origin`. */
export async function resolveGitHubRepo(repo: Repository): Promise<RepoRef | { error: string }> {
    const list = await remotes(repo.root);
    if (list.length === 0) return { error: 'This repository has no remotes. Add a GitHub remote to use pull requests and actions.' };
    const ranked = list.toSorted((a, b) => Number(b.name === 'origin') - Number(a.name === 'origin'));
    for (const remote of ranked) {
        const parsed = parseGitHubRemote(remote.fetchUrl || remote.pushUrl);
        if (parsed) return { ...parsed, remote: remote.name, root: repo.root };
    }
    return { error: `No remote of ${repo.name} points at github.com.` };
}

/** Owner of the repository a git remote points at, used for fork heads. */
export async function remoteOwner(root: string, remoteName: string): Promise<string | undefined> {
    const remote = (await remotes(root)).find((r) => r.name === remoteName);
    return remote ? parseGitHubRemote(remote.fetchUrl || remote.pushUrl)?.owner : undefined;
}

export const repoPath = (ref: { owner: string; repo: string }) => `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;

export interface User {
    login: string;
    avatar_url: string;
    html_url: string;
}

export interface Label {
    name: string;
    color: string;
    description?: string | null;
}

export interface BranchRef {
    ref: string;
    sha: string;
    label: string;
    repo: { full_name: string; clone_url: string; owner: { login: string } } | null;
}

export interface PullRequest {
    number: number;
    title: string;
    body: string | null;
    state: 'open' | 'closed';
    draft?: boolean;
    merged?: boolean;
    merged_at?: string | null;
    mergeable?: boolean | null;
    mergeable_state?: string;
    html_url: string;
    user: User;
    created_at: string;
    updated_at: string;
    labels: Label[];
    head: BranchRef;
    base: BranchRef;
    requested_reviewers?: User[];
    assignees?: User[];
    additions?: number;
    deletions?: number;
    changed_files?: number;
    commits?: number;
}

/** Issue or pull request as returned by the issues and search APIs. */
export interface IssueItem {
    number: number;
    title: string;
    state: string;
    draft?: boolean;
    html_url: string;
    user: User;
    labels: Label[];
    created_at: string;
    updated_at: string;
    comments: number;
    pull_request?: { merged_at?: string | null };
}

export interface Review {
    id: number;
    user: User | null;
    state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
    body: string;
    submitted_at?: string;
    html_url: string;
}

export interface IssueComment {
    id: number;
    user: User | null;
    body: string;
    created_at: string;
    html_url: string;
}

export interface ReviewComment extends IssueComment {
    path: string;
    line?: number | null;
    original_line?: number | null;
    diff_hunk: string;
    pull_request_review_id: number | null;
    in_reply_to_id?: number;
}

export interface CheckRun {
    id: number;
    name: string;
    status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending';
    conclusion: string | null;
    html_url: string | null;
    details_url: string | null;
    started_at: string | null;
    completed_at: string | null;
    app?: { name: string } | null;
}

export interface CommitStatus {
    id: number;
    context: string;
    state: 'success' | 'failure' | 'error' | 'pending';
    description: string | null;
    target_url: string | null;
}

export interface PullFile {
    filename: string;
    previous_filename?: string;
    status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
    additions: number;
    deletions: number;
    changes: number;
    patch?: string;
}

export interface WorkflowRun {
    id: number;
    name: string | null;
    display_title: string;
    run_number: number;
    run_attempt?: number;
    status: string | null;
    conclusion: string | null;
    event: string;
    head_branch: string | null;
    head_sha: string;
    html_url: string;
    created_at: string;
    updated_at: string;
    run_started_at?: string;
    actor?: User | null;
    triggering_actor?: User | null;
    head_commit?: { message: string; author?: { name: string } | null } | null;
    path?: string;
}

export interface JobStep {
    name: string;
    number: number;
    status: string;
    conclusion: string | null;
    started_at?: string | null;
    completed_at?: string | null;
}

export interface Job {
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    started_at: string | null;
    completed_at: string | null;
    html_url: string | null;
    steps?: JobStep[];
}
