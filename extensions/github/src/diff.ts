import { gitRaw } from '@ext/git/src/api';
import { type DiffSide, diffInput, openEditor } from '@/editor/editors';
import { basename, join } from '@/lib/paths';
import { withProgress } from '@/workbench/notifications';
import { api, type PullFile, type PullRequest, type RepoRef, repoPath } from './api';
import { localRepo, type PrTarget } from './actions';

const mergeBases = new Map<string, Promise<string>>();
const fetched = new Map<string, Promise<boolean>>();

/** Commit the pull request's file list compares against, which is the merge base of base and head. */
function mergeBase(target: PrTarget, pr: PullRequest): Promise<string> {
    const key = `${pr.base.sha}...${pr.head.sha}`;
    const cached = mergeBases.get(key);
    if (cached) return cached;
    const pending = api<{ merge_base_commit: { sha: string } }>(`${repoPath(target)}/compare/${pr.base.sha}...${pr.head.sha}?per_page=1`).then((c) => c.merge_base_commit.sha);
    pending.catch(() => mergeBases.delete(key));
    mergeBases.set(key, pending);
    return pending;
}

async function hasCommits(root: string, shas: string[]): Promise<boolean> {
    const results = await Promise.all(shas.map((sha) => gitRaw(root, ['cat-file', '-e', `${sha}^{commit}`])));
    return results.every((r) => r.code === 0);
}

/** Makes both commits available locally by fetching the pull request head. Resolves false when that fails. */
function ensureLocalCommits(local: RepoRef, number: number, shas: string[]): Promise<boolean> {
    const key = `${local.root}\n${shas.join(',')}`;
    const cached = fetched.get(key);
    if (cached) return cached;
    const pending = (async () => {
        if (await hasCommits(local.root, shas)) return true;
        await gitRaw(local.root, ['fetch', '--no-tags', local.remote, `pull/${number}/head`]);
        if (await hasCommits(local.root, shas)) return true;
        await gitRaw(local.root, ['fetch', '--no-tags', local.remote, ...shas]);
        return hasCommits(local.root, shas);
    })();
    fetched.set(key, pending);
    return pending;
}

async function remoteText(target: PrTarget, path: string, sha: string): Promise<DiffSide> {
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const body = await api<unknown>(`${repoPath(target)}/contents/${encoded}?ref=${sha}`, { accept: 'application/vnd.github.raw+json' });
    return { type: 'text', content: typeof body === 'string' ? body : JSON.stringify(body, null, 2), name: path };
}

async function sides(target: PrTarget, pr: PullRequest, file: PullFile): Promise<{ original: DiffSide; modified: DiffSide; root?: string }> {
    const base = await mergeBase(target, pr);
    const originalPath = file.previous_filename ?? file.filename;
    const added = file.status === 'added';
    const removed = file.status === 'removed';
    const local = localRepo(target);
    if (local && (await ensureLocalCommits(local, pr.number, [base, pr.head.sha]))) {
        return {
            original: added ? { type: 'empty', name: file.filename } : { type: 'git', repo: local.root, rev: base, path: originalPath },
            modified: removed ? { type: 'empty', name: file.filename } : { type: 'git', repo: local.root, rev: pr.head.sha, path: file.filename },
            root: local.root,
        };
    }
    const [original, modified] = await Promise.all([
        added ? ({ type: 'empty', name: file.filename } as const) : remoteText(target, originalPath, base),
        removed ? ({ type: 'empty', name: file.filename } as const) : remoteText(target, file.filename, pr.head.sha),
    ]);
    return { original, modified };
}

/** Opens the change of one file in a pull request as a diff of the merge base and the head. */
export async function openPullFileDiff(target: PrTarget, pr: PullRequest, file: PullFile, preview = true): Promise<void> {
    const resolved = await withProgress(`Loading ${basename(file.filename)}`, () => sides(target, pr, file));
    const title = `${basename(file.filename)} (#${pr.number})`;
    const description = file.previous_filename ? `${file.filename} (renamed from ${file.previous_filename})` : file.filename;
    const extra = resolved.root ? { description, repo: resolved.root, path: join(resolved.root, ...file.filename.split('/')) } : { description };
    await openEditor(diffInput(title, resolved.original, resolved.modified, extra), { preview });
}

/** Fetches the pull request head into the local clone ahead of time so diffs open quickly. */
export async function prefetchPullRequest(target: PrTarget, pr: PullRequest): Promise<void> {
    const local = localRepo(target);
    if (!local) return;
    const base = await mergeBase(target, pr);
    await ensureLocalCommits(local, pr.number, [base, pr.head.sha]);
}
