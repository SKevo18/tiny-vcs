import { editorState } from '@/editor/editors';
import type { PageProps } from '@/editor/pages';
import { isViewVisible } from '@/workbench/layout';

/** True while the GitHub view or one of its sections is on screen, wherever the user moved them. */
export const githubViewVisible = () => ['github', 'github.branch', 'github.pullRequests', 'github.issues', 'github.actions'].some((id) => isViewVisible(id));

export function pageVisible(props: PageProps): boolean {
    return editorState.groups.some((group) => group.id === props.groupId && group.activeId === props.inputId);
}

export function branchBadgesVisible(): boolean {
    return isViewVisible('git.branches') || isViewVisible('git.graph') || editorState.groups.some((group) => group.inputs.some((input) => input.id === group.activeId && input.kind === 'page' && input.page === 'git-graph'));
}

export function githubVisible(): boolean {
    return githubViewVisible() || branchBadgesVisible() || editorState.groups.some((group) => group.inputs.some((input) => input.id === group.activeId && input.kind === 'page' && input.page.startsWith('github-')));
}
