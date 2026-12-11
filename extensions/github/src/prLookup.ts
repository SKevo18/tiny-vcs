import { type Branch, gitRaw, parseGitHubRemote, type Remote } from '@ext/git/src/api';
import { api, GitHubError, paginate, type PullRequest, type RepoRef, repoPath } from './api';
import { type PrState, prState } from './status';

/** The pull request shown for a branch. */
export interface BranchPr {
    number: number;
    title: string;
    state: PrState;
    url: string;
    /** Commit the head branch pointed at when GitHub last saw it. */
    headSha: string;
    headName: string;
    headOwner: string | null;
    base: string;
}

/** A branch the way GitHub sees it, by the owner of the repository it lives in and its name there. */
export interface PrHead {
    owner: string;
    name: string;
    /** Pull request a local branch was checked out from, read from `branch.<name>.github-pr-owner-number`. */
    number?: number;
}

/** What it takes to map local branches to GitHub heads, read once per load. */
export interface HeadContext {
    ref: RepoRef;
    /** Owner of every remote that points at github.com, by remote name. */
    owners: ReadonlyMap<string, string>;
    /** Pull request numbers of branches checked out from a pull request of `ref`. */
    linked: ReadonlyMap<string, number>;
}

export const headKey = (head: PrHead) => (head.number ? `#${head.number}` : `${head.owner.toLowerCase()}:${head.name}`);

const LINK_PATTERN = /^branch\.(.+)\.github-pr-owner-number (.+)#(.+)#(\d+)$/;

/** Parses `git config --get-regexp` output of pull request links, keeping links into `ref`. */
export function parseLinkedBranches(output: string, ref: { owner: string; repo: string }): Map<string, number> {
    const linked = new Map<string, number>();
    for (const line of output.split('\n')) {
        const match = LINK_PATTERN.exec(line.trim());
        if (match && match[2].toLowerCase() === ref.owner.toLowerCase() && match[3].toLowerCase() === ref.repo.toLowerCase()) linked.set(match[1], Number(match[4]));
    }
    return linked;
}

export async function loadHeadContext(ref: RepoRef, remoteList: Remote[]): Promise<HeadContext> {
    const owners = new Map<string, string>();
    for (const remote of remoteList) {
        const owner = parseGitHubRemote(remote.fetchUrl || remote.pushUrl)?.owner;
        if (owner) owners.set(remote.name, owner);
    }
    const config = await gitRaw(ref.root, ['config', '--get-regexp', String.raw`^branch\..*\.github-pr-owner-number$`]);
    return { ref, owners, linked: config.code === 0 ? parseLinkedBranches(config.stdout, ref) : new Map() };
}

/** Splits `origin/feature` into the remote and the branch, using the known remote names because both may contain slashes. */
function splitRemoteRef(context: HeadContext, upstream: string): { remote: string; name: string } | undefined {
    const remote = [...context.owners.keys()].filter((r) => upstream.startsWith(`${r}/`)).toSorted((a, b) => b.length - a.length)[0];
    return remote ? { remote, name: upstream.slice(remote.length + 1) } : undefined;
}

/**
 * The GitHub head of a branch row. Local branches follow their upstream into forks and fall back to
 * the same name in `ref`. Branches that track a remote outside GitHub have no head.
 */
export function headFor(context: HeadContext, branch: { name: string; remote?: string; upstream?: string }): PrHead | undefined {
    if (branch.remote) {
        const owner = context.owners.get(branch.remote);
        const name = branch.name.startsWith(`${branch.remote}/`) ? branch.name.slice(branch.remote.length + 1) : branch.name;
        return owner ? { owner, name } : undefined;
    }
    const linked = context.linked.get(branch.name);
    if (linked) return { owner: context.ref.owner, name: branch.name, number: linked };
    if (!branch.upstream) return { owner: context.ref.owner, name: branch.name };
    const split = splitRemoteRef(context, branch.upstream);
    return split ? { owner: context.owners.get(split.remote) ?? context.ref.owner, name: split.name } : undefined;
}

/** Head of a row from `branches()`, whose remote branches carry the remote in their name. */
export function headForBranch(context: HeadContext, branch: Branch): PrHead | undefined {
    if (!branch.remote) return headFor(context, { name: branch.name, upstream: branch.upstream });
    const split = splitRemoteRef(context, branch.name);
    return split ? headFor(context, { name: split.name, remote: split.remote }) : undefined;
}

/** The pull request to show for a head, open ones before the most recently updated other one. */
export function preferredPullRequest<T extends { state: PrState }>(list: readonly T[]): T | undefined {
    return list.find((pr) => pr.state === 'open' || pr.state === 'draft') ?? list[0];
}

interface GqlPr {
    number: number;
    title: string;
    state: 'OPEN' | 'CLOSED' | 'MERGED';
    isDraft: boolean;
    url: string;
    headRefOid: string;
    headRefName: string;
    baseRefName: string;
    headRepositoryOwner: { login: string } | null;
}

type GqlField = GqlPr | { nodes: GqlPr[] } | null;

interface GqlResponse {
    data?: { repository: Record<string, GqlField> | null } | null;
    errors?: { message: string }[];
}

const GQL_FIELDS = 'number title state isDraft url headRefOid headRefName baseRefName headRepositoryOwner { login }';
const GQL_BATCH = 40;

function fromGraphQL(pr: GqlPr): BranchPr {
    const state: PrState = pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : pr.isDraft ? 'draft' : 'open';
    return { number: pr.number, title: pr.title, state, url: pr.url, headSha: pr.headRefOid, headName: pr.headRefName, headOwner: pr.headRepositoryOwner?.login ?? null, base: pr.baseRefName };
}

function fromRest(pr: PullRequest): BranchPr {
    return { number: pr.number, title: pr.title, state: prState(pr), url: pr.html_url, headSha: pr.head.sha, headName: pr.head.ref, headOwner: pr.head.repo?.owner.login ?? pr.head.label.split(':')[0] ?? null, base: pr.base.ref };
}

/** Builds one GraphQL query that asks for the pull requests of every head through aliases. */
export function buildHeadsQuery(ref: { owner: string; repo: string }, heads: readonly PrHead[]): { query: string; variables: Record<string, string> } {
    const variables: Record<string, string> = { owner: ref.owner, name: ref.repo };
    const declarations = ['$owner: String!', '$name: String!'];
    const fields = heads.map((head, i) => {
        if (head.number) return `h${i}: pullRequest(number: ${head.number}) { ${GQL_FIELDS} }`;
        declarations.push(`$v${i}: String!`);
        variables[`v${i}`] = head.name;
        return `h${i}: pullRequests(headRefName: $v${i}, first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { ${GQL_FIELDS} } }`;
    });
    return { query: `query(${declarations.join(', ')}) { repository(owner: $owner, name: $name) { ${fields.join(' ')} } }`, variables };
}

async function queryGraphQL(ref: RepoRef, heads: readonly PrHead[]): Promise<Map<string, BranchPr | null>> {
    const response = await api<GqlResponse>('/graphql', { method: 'POST', body: buildHeadsQuery(ref, heads) });
    const repository = response.data?.repository;
    if (!repository || response.errors?.length) throw new GitHubError(400, response.errors?.map((e) => e.message).join('. ') || 'GitHub GraphQL returned no repository.');
    const results = new Map<string, BranchPr | null>();
    for (const [i, head] of heads.entries()) {
        const field = repository[`h${i}`] ?? null;
        if (!field || !('nodes' in field)) {
            results.set(headKey(head), field ? fromGraphQL(field) : null);
            continue;
        }
        const owner = head.owner.toLowerCase();
        const matching = field.nodes.filter((pr) => pr.headRepositoryOwner?.login.toLowerCase() === owner).map(fromGraphQL);
        const pr = preferredPullRequest(matching);
        results.set(headKey(head), !pr && field.nodes.length === 20 ? await queryRestHead(ref, head) : (pr ?? null));
    }
    return results;
}

const restHeadKey = (pr: PullRequest) => `${(pr.head.repo?.owner.login ?? pr.head.label.split(':')[0]).toLowerCase()}:${pr.head.ref}`;

/** Matches one repository list against local heads, keeping owners distinct when forks reuse a branch name. */
export function matchPullRequests(heads: readonly PrHead[], pulls: readonly PullRequest[]): Map<string, BranchPr | null> {
    const byHead = Map.groupBy(pulls, restHeadKey);
    const byNumber = new Map(pulls.map((pr) => [pr.number, pr]));
    const results = new Map<string, BranchPr | null>();
    for (const head of heads) {
        const found = head.number ? byNumber.get(head.number) : undefined;
        const list = found ? [found] : (byHead.get(headKey(head)) ?? []);
        results.set(headKey(head), preferredPullRequest(list.map(fromRest)) ?? null);
    }
    return results;
}

async function queryRestHead(ref: RepoRef, head: PrHead): Promise<BranchPr | null> {
    try {
        if (head.number) return fromRest(await api<PullRequest>(`${repoPath(ref)}/pulls/${head.number}`));
        const query = `head=${encodeURIComponent(`${head.owner}:${head.name}`)}&state=all&per_page=20`;
        return preferredPullRequest((await api<PullRequest[]>(`${repoPath(ref)}/pulls?${query}`)).map(fromRest)) ?? null;
    } catch (err) {
        if (err instanceof GitHubError && err.status === 404) return null;
        throw err;
    }
}

/**
 * Looks the heads up in the 300 most recently updated pull requests. With `thorough`, heads that are
 * not among them get a query of their own, which finds old merged pull requests too.
 */
async function queryRest(ref: RepoRef, heads: readonly PrHead[], thorough: boolean): Promise<Map<string, BranchPr | null>> {
    const pulls = await paginate<PullRequest>(`${repoPath(ref)}/pulls?state=all&sort=updated&direction=desc&per_page=100`, 300);
    const results = matchPullRequests(heads, pulls);
    const missing = heads.filter((head) => !results.get(headKey(head)) && (thorough || head.number));
    for (let i = 0; i < missing.length; i += 8) {
        const chunk = missing.slice(i, i + 8);
        const found = await Promise.all(chunk.map((head) => queryRestHead(ref, head)));
        for (const [j, head] of chunk.entries()) results.set(headKey(head), found[j]);
    }
    return results;
}

let graphqlUnavailable = false;

/** Pull requests of many heads in few requests, through GraphQL when the token allows it and REST otherwise. */
export async function lookupPullRequests(ref: RepoRef, heads: readonly PrHead[], thorough = false): Promise<Map<string, BranchPr | null>> {
    const unique = [...new Map(heads.map((h) => [headKey(h), h])).values()];
    if (unique.length === 0) return new Map();
    if (!graphqlUnavailable) {
        try {
            const results = new Map<string, BranchPr | null>();
            for (let i = 0; i < unique.length; i += GQL_BATCH) for (const [key, pr] of await queryGraphQL(ref, unique.slice(i, i + GQL_BATCH))) results.set(key, pr);
            return results;
        } catch (err) {
            if (!(err instanceof GitHubError) || err.status === 429) throw err;
            graphqlUnavailable = err.status === 401 || err.status === 403;
        }
    }
    return queryRest(ref, unique, thorough);
}

const protectionCache = new Map<string, { until: number; value: Promise<ReadonlySet<string>> }>();

/** Names of protected branches, shared by clones of the same repository for two minutes. */
export function loadProtectedBranches(ref: RepoRef): Promise<ReadonlySet<string>> {
    const key = `${ref.owner}/${ref.repo}`.toLowerCase();
    const existing = protectionCache.get(key);
    if (existing && Date.now() < existing.until) return existing.value;
    const value = fetchProtectedBranches(ref);
    protectionCache.set(key, { until: Date.now() + 2 * 60 * 1000, value });
    void value.catch(() => protectionCache.delete(key));
    return value;
}

async function fetchProtectedBranches(ref: RepoRef): Promise<ReadonlySet<string>> {
    try {
        const list = await paginate<{ name: string }>(`${repoPath(ref)}/branches?protected=true&per_page=100`, Number.POSITIVE_INFINITY);
        return new Set(list.map((b) => b.name));
    } catch (err) {
        if (err instanceof GitHubError && (err.status === 403 || err.status === 404)) return new Set();
        throw err;
    }
}
