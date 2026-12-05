import { openEditor, pageInput } from '@/editor/editors';

export function openPullRequestPage(owner: string, repo: string, number: number): Promise<void> {
    return openEditor(pageInput('github-pr', `Pull Request #${number}`, { owner, repo, number }, 'git-pull-request', `${owner}/${repo}#${number}`), { preview: false });
}

export function openRunPage(owner: string, repo: string, id: number): Promise<void> {
    return openEditor(pageInput('github-run', `Workflow Run ${id}`, { owner, repo, id }, 'github-action', `${owner}/${repo}/${id}`));
}

/** Prefills of the Create Pull Request page. `branch` defaults to the checked out branch. */
export interface CreatePullRequestOptions {
    branch?: string;
    base?: string;
    title?: string;
    body?: string;
}

export function openCreatePullRequestPage(root: string, options: CreatePullRequestOptions = {}): Promise<void> {
    const key = options.branch ? `${root}#${options.branch}` : root;
    return openEditor(pageInput('github-create-pr', 'Create Pull Request', { root, ...options }, 'git-pull-request-create', key), { preview: false });
}
