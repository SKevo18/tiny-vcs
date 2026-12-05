import type { BranchDecoration, BranchRef, GitGraphApi } from '@ext/gitgraph/src/api';
import type { ScmApi } from '@ext/scm/src/api';
import { executeCommand } from '@/lib/commands';
import { whenExtensionActive } from '@/extensions/registry';
import { branchPullRequest, hasGitHubRemote } from './branchPrs';
import { commitAndCreatePullRequest } from './commitPr';
import { openCreatePullRequestPage, openPullRequestPage } from './pages';
import { PR_STATE_ICON, PR_STATE_LABEL } from './status';

/** The pull request badge of a branch row and the padlock of branches protected on GitHub. */
function branchDecoration(branch: BranchRef): BranchDecoration | undefined {
    const info = branchPullRequest(branch);
    if (!info) return undefined;
    const pr = info.isDefault ? undefined : info.pr;
    if (!pr) return info.isProtected ? { isProtected: true, tooltip: 'Protected on GitHub' } : undefined;
    const tooltip = `${PR_STATE_LABEL[pr.state]} pull request #${pr.number}: ${pr.title}`;
    return {
        badge: { text: `#${pr.number}`, icon: PR_STATE_ICON[pr.state], tooltip, command: { id: 'github.openPullRequest', args: [info.ref.owner, info.ref.repo, pr.number] } },
        tooltip: info.isProtected ? `${tooltip}\nProtected on GitHub` : tooltip,
        isProtected: info.isProtected || undefined,
    };
}

function registerGraphContributions(graph: GitGraphApi): void {
    const openPr = (branch: BranchRef) => {
        const info = branchPullRequest(branch);
        return info?.pr && !info.isDefault ? { ref: info.ref, pr: info.pr } : undefined;
    };
    graph.registerBranchDecorationProvider(branchDecoration);
    graph.registerBranchesAction({
        id: 'github.deleteMergedPrBranches',
        title: 'Delete Branches of Merged Pull Requests',
        icon: 'git-pull-request-done',
        run: async (repo) => {
            await executeCommand('github.deleteMergedPrBranches', repo);
        },
    });
    graph.registerBranchesAction({
        id: 'github.loadMorePullRequestBadges',
        title: 'Load More Pull Request Badges',
        icon: 'cloud-download',
        run: async (repo) => {
            await executeCommand('github.loadMorePullRequestBadges', repo);
        },
    });
    graph.registerBranchMenuItem({
        id: 'github.openBranchPullRequest',
        label: 'Open Pull Request',
        when: (branch) => openPr(branch) !== undefined,
        run: async (branch) => {
            const found = openPr(branch);
            if (found) await openPullRequestPage(found.ref.owner, found.ref.repo, found.pr.number);
        },
    });
    graph.registerBranchMenuItem({
        id: 'github.createBranchPullRequest',
        label: 'Create Pull Request',
        when: (branch) => {
            const info = branchPullRequest(branch);
            return !branch.remote && info !== undefined && !info.isDefault && info.pr?.state !== 'open' && info.pr?.state !== 'draft';
        },
        run: (branch) => openCreatePullRequestPage(branch.repo, { branch: branch.name }),
    });
}

/**
 * Plugs into Source Control and Git Graph when they run. Either can be disabled, then its part of
 * GitHub is simply not offered. The registrations live as long as the window.
 */
export function registerIntegrations(): void {
    whenExtensionActive<ScmApi>('tiny-vsc.scm', (scm) => {
        scm.registerCommitAction({
            id: 'github.commitAndCreatePullRequest',
            label: 'Commit & Create Pull Request',
            icon: 'git-pull-request-create',
            when: hasGitHubRemote,
            run: (repo, message) => commitAndCreatePullRequest(scm, repo, message),
        });
    });
    whenExtensionActive<GitGraphApi>('tiny-vsc.gitgraph', registerGraphContributions);
}
