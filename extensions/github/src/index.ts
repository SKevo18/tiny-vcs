import './github.css';
import { createEffect, createRoot, on as onChange } from 'solid-js';
import { registerPage } from '@/editor/pages';
import { activeRepository } from '@ext/git/src/repository';
import { debounce } from '@/lib/emitter';
import { on } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { notify } from '@/workbench/notifications';
import { registerStatusItem } from '@/workbench/statusbar';
import { executeCommand } from '@/lib/commands';
import { type GitHubAuthApi, githubAuthApi } from './auth';
import { currentPullRequest } from './branch';
import { currentBranchPullRequest, watchBranchPullRequests } from './branchPrs';
import { registerGitHubCommands } from './commands';
import { registerIntegrations } from './integrations';
import { CreatePullRequestPage } from './CreatePr';
import { restoreExpandedCategories } from './lists';
import { PullRequestPage } from './PrPage';
import { RunPage } from './RunPage';
import { iconText } from './status';
import { refreshAll, refreshBranch, session, signedIn, signIn } from './state';
import { registerGitHubView } from './View';
import { githubVisible } from './visibility';

const AUTO_REFRESH_MS = 2 * 60 * 1000;

function registerStatusItems(): void {
    registerStatusItem({
        id: 'github.pullRequest',
        alignment: 'left',
        priority: 90,
        text: () => {
            const pr = currentPullRequest()?.pr ?? currentBranchPullRequest()?.pr;
            return pr ? `$(git-pull-request) #${pr.number}` : '';
        },
        tooltip: () => {
            const pr = currentPullRequest()?.pr ?? currentBranchPullRequest()?.pr;
            return pr ? `Pull request #${pr.number}: ${pr.title}` : undefined;
        },
        command: 'github.openCurrentPullRequest',
    });
    registerStatusItem({
        id: 'github.checks',
        alignment: 'left',
        priority: 89,
        text: () => {
            const overall = currentPullRequest()?.checks.overall;
            return overall ? iconText(overall) : '';
        },
        tooltip: () => currentPullRequest()?.checks.overall?.label,
        kind: () => (currentPullRequest()?.checks.overall?.tone === 'failure' ? 'error' : undefined),
        command: 'github.openCurrentPullRequest',
    });
}

/** Offers a pull request right after a branch gets its first upstream, unless `githubPullRequests.createOnPublishBranch` is `never`. */
function watchPublishedBranches(): void {
    createRoot(() => {
        const upstream = () => {
            const branch = activeRepository()?.status()?.branch;
            return branch?.head ? `${branch.head}\n${branch.upstream ?? ''}` : undefined;
        };
        createEffect(
            onChange(upstream, (current, previous) => {
                if (!current || !previous || setting<string>('githubPullRequests.createOnPublishBranch') === 'never' || !signedIn()) return;
                const [head, now] = current.split('\n');
                const [before, then] = previous.split('\n');
                if (head !== before || then !== '' || now === '') return;
                notify.info(`Branch ${head} was published. Create a pull request for it?`, {
                    actions: [{ label: 'Create Pull Request', primary: true, run: () => executeCommand('github.createPullRequest') }],
                });
            }),
        );
    });
}

function startAutoRefresh(): void {
    setInterval(() => signedIn() && refreshAll(), AUTO_REFRESH_MS);
    const onGitChange = debounce(() => signedIn() && refreshBranch(), 3000);
    on<{ root: string }>('git.changed', () => onGitChange());
}

function watchVisibleSignIn(): void {
    createRoot(() => createEffect(() => {
        if (githubVisible() && !session()) void signIn(false);
    }));
}

export function activate(): GitHubAuthApi {
    registerGitHubView();
    registerPage('github-pr', PullRequestPage);
    registerPage('github-create-pr', CreatePullRequestPage);
    registerPage('github-run', RunPage);
    registerGitHubCommands();
    registerStatusItems();
    watchPublishedBranches();
    startAutoRefresh();
    watchBranchPullRequests();
    registerIntegrations();
    void restoreExpandedCategories();
    watchVisibleSignIn();
    return githubAuthApi;
}
