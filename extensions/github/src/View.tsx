import { type Component, type JSX, Match, Show, Switch } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { activeRepository } from '@ext/git/src/repository';
import { executeCommand } from '@/lib/commands';
import { Button, Codicon, EmptyState, ProgressBar, ViewSection } from '@/workbench/ui';
import { registerSidebarView, registerView } from '@/workbench/views';
import type { RepoRef } from './api';
import { branch } from './branch';
import { AccountRow, ActionsSection, IssuesSection, PullRequestsSection } from './lists';
import { MessageRow, PullRow, Row, StatusGlyph } from './rows';
import { REVIEW_DECISION_ICON } from './status';
import { githubRepo, repoContext, session, signedIn, signIn, signingIn } from './state';

function SignedOut() {
    return (
        <EmptyState>
            <p>You are not signed in to GitHub.</p>
            <p>
                Run <code>gh auth login</code> in a terminal, or set <code>github.token</code> in your settings to a personal access token. Tiny VSC also reads <code>GH_TOKEN</code> and <code>GITHUB_TOKEN</code>.
            </p>
            <Show when={session()?.error}>
                <p class="gh-error-text">GitHub rejected the token. Sign in again.</p>
            </Show>
            <Button icon="refresh" disabled={signingIn()} onClick={() => void signIn(true)}>
                Retry
            </Button>
            <p />
            <Button secondary icon="settings-gear" onClick={() => void executeCommand('workbench.action.openSettings')}>
                Open Settings
            </Button>
        </EmptyState>
    );
}

function BranchPullRequest(props: { repo: RepoRef }) {
    const data = () => branch.pullRequest.data();
    return (
        <Show when={data()} keyed>
            {(current) => (
                <>
                    <PullRow repo={props.repo} pr={current.pr} depth={0} />
                    <Row
                        depth={1}
                        icon={<Codicon name="git-branch" />}
                        label={
                            <>
                                {current.pr.base.ref} <Codicon name="arrow-left" class="gh-inline-icon" /> {current.pr.head.label}
                            </>
                        }
                        title="Base and head branches"
                    />
                    <Show when={current.checks.overall} fallback={<Row depth={1} icon={<Codicon name="circle-outline" />} label="No checks" />}>
                        {(overall) => (
                            <Row
                                depth={1}
                                icon={<StatusGlyph status={overall()} />}
                                label={overall().label}
                                title={current.checks.items.map((c) => `${c.icon.label}: ${c.name}`).join('\n')}
                                onClick={() => executeCommand('github.openPullRequest', props.repo.owner, props.repo.repo, current.pr.number)}
                            />
                        )}
                    </Show>
                    <Show when={current.review}>
                        {(review) => <Row depth={1} icon={<StatusGlyph status={REVIEW_DECISION_ICON[review()]} />} label={REVIEW_DECISION_ICON[review()].label} />}
                    </Show>
                </>
            )}
        </Show>
    );
}

function BranchSection(props: { repo: RepoRef }) {
    const loader = branch.pullRequest;
    return (
        <ViewSection title="This Branch" actions={[{ icon: 'refresh', title: 'Refresh', run: () => void loader.reload() }]}>
            <div class="gh-list">
                <Switch>
                    <Match when={!branch.info()}>
                        <MessageRow depth={0} text="Check out a branch to see its pull request." />
                    </Match>
                    <Match when={loader.error()}>{(error) => <MessageRow depth={0} text={error()} error />}</Match>
                    <Match when={loader.data() === undefined}>
                        <MessageRow depth={0} text="Loading..." />
                    </Match>
                    <Match when={loader.data() === null}>
                        <div class="gh-branch-empty">
                            <p>
                                No pull request for <code>{branch.info()?.branch}</code>.
                            </p>
                            <Button icon="git-pull-request-create" onClick={() => void executeCommand('github.createPullRequest')}>
                                Create Pull Request
                            </Button>
                        </div>
                    </Match>
                    <Match when={loader.data()}>
                        <BranchPullRequest repo={props.repo} />
                    </Match>
                </Switch>
            </div>
        </ViewSection>
    );
}

function contextError(): string | undefined {
    const value = repoContext.data();
    return repoContext.error() ?? (value && 'error' in value ? value.error : undefined);
}

/** The repository the GitHub sections show, once the user is signed in and the folder has a GitHub remote. */
function readyRepo(): RepoRef | undefined {
    return session() && signedIn() && activeRepository() && !contextError() ? githubRepo() : undefined;
}

/** Sign-in state and the account above the sections of the GitHub view. */
function GitHubViewHeader() {
    return (
        <>
            <ProgressBar active={signingIn() || repoContext.loading() || branch.pullRequest.loading()} />
            <Switch>
                <Match when={!session()}>
                    <EmptyState>Checking GitHub sign-in...</EmptyState>
                </Match>
                <Match when={!signedIn()}>
                    <SignedOut />
                </Match>
                <Match when={!activeRepository()}>
                    <EmptyState>
                        <p>Open a folder that contains a git repository with a GitHub remote.</p>
                    </EmptyState>
                </Match>
                <Match when={contextError()}>
                    {(error) => (
                        <EmptyState>
                            <p>{error()}</p>
                        </EmptyState>
                    )}
                </Match>
                <Match when={githubRepo()}>
                    <div class="gh-account">
                        <AccountRow />
                    </div>
                </Match>
            </Switch>
        </>
    );
}

/** A GitHub section of the current repository, shown once it is known. */
function repositorySection(section: Component<{ repo: RepoRef }>): () => JSX.Element {
    return () => (
        <Show when={readyRepo()} keyed>
            {(repo) => <Dynamic component={section} repo={repo} />}
        </Show>
    );
}

const SECTIONS: { id: string; title: string; icon: string; section: Component<{ repo: RepoRef }> }[] = [
    { id: 'github.branch', title: 'This Branch', icon: 'git-pull-request', section: BranchSection },
    { id: 'github.pullRequests', title: 'Pull Requests', icon: 'git-pull-request', section: PullRequestsSection },
    { id: 'github.issues', title: 'Issues', icon: 'issues', section: IssuesSection },
    { id: 'github.actions', title: 'Actions', icon: 'github-action', section: ActionsSection },
];

/** Registers the GitHub view container and each of its sections as a view of its own. */
export function registerGitHubView(): void {
    registerSidebarView({ id: 'github', title: 'GitHub', icon: 'github', order: 4, component: GitHubViewHeader, hasViews: true, command: 'workbench.view.github' });
    for (const [index, { id, title, icon, section }] of SECTIONS.entries()) registerView({ id, title, icon, order: index, container: 'github', component: repositorySection(section) });
}
