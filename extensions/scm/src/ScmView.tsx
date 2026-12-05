import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { activeRepository, closedRepositories, type Repository, repositories, selectRepository } from '@ext/git/src/repository';
import { executeCommand } from '@/lib/commands';
import { pluralize } from '@/lib/format';
import { keybindingFor } from '@/lib/keybindings';
import { showContextMenu } from '@/workbench/contextmenu';
import { Button, Codicon, EmptyState, IconLabel, Toolbar } from '@/workbench/ui';
import { workspace } from '@/workspace';
import { abortOperation, commitRepository, continueOperation, prefillMergeMessage, STATE_LABELS } from './commit';
import { commitMenuItems, showRepositoryMenu } from './menus';
import { ExternalSourceControls, externalSourceControls } from './external';
import { branchLabel, commitMessage, groupResources, resourceGroups, setCommitMessage, viewMode } from './model';
import { ResourceList } from './ResourceList';
import { buildRows, isCollapsed, toggleCollapsed } from './rows';
import { publishRepository, syncRepository } from './sync';
import { fitTextarea, refitOnResize } from './autosize';

function placeholder(repo: Repository): string {
    const keys = (keybindingFor('git.commit') ?? '').replace('\u21b5', 'Enter');
    const branch = repo.status()?.branch;
    const target = branch?.head && !branch.detached ? ` on "${branch.head}"` : '';
    return keys ? `Message (${keys} to commit${target})` : 'Message';
}

function CommitInput(props: { repo: Repository }) {
    let textarea!: HTMLTextAreaElement;
    onMount(() => onCleanup(refitOnResize(textarea)));
    createEffect(on([() => commitMessage(props.repo), () => placeholder(props.repo)], () => queueMicrotask(() => fitTextarea(textarea))));
    createEffect(on(() => props.repo.status()?.state, () => void prefillMergeMessage(props.repo)));
    return (
        <div class="scm-input" data-context="scmInputFocus">
            <textarea
                ref={textarea}
                class="textarea scm-textarea"
                rows={1}
                spellcheck={false}
                placeholder={placeholder(props.repo)}
                value={commitMessage(props.repo)}
                onFocus={() => selectRepository(props.repo.root)}
                onInput={(e) => {
                    setCommitMessage(props.repo, e.currentTarget.value);
                    fitTextarea(textarea);
                }}
            />
        </div>
    );
}

function StateBanner(props: { repo: Repository }) {
    const state = () => props.repo.status()?.state;
    return (
        <Show when={state()}>
            {(current) => (
                <div class="scm-state">
                    <Codicon name={current() === 'rebasing' ? 'git-pull-request' : 'git-merge'} />
                    <span class="scm-state-label">{STATE_LABELS[current()]}</span>
                    <Show when={current() !== 'bisecting'}>
                        <Button secondary class="scm-state-button" onClick={() => void continueOperation(props.repo)}>
                            Continue
                        </Button>
                    </Show>
                    <Button secondary class="scm-state-button" onClick={() => void abortOperation(props.repo)}>
                        Abort
                    </Button>
                </div>
            )}
        </Show>
    );
}

/** VS Code's action button below the input. Commit when there are changes, otherwise Sync or Publish. */
function ActionButton(props: { repo: Repository }) {
    const hasChanges = () => resourceGroups(props.repo)().some((g) => g.resources.length > 0) || Boolean(props.repo.status()?.state);
    const branch = () => props.repo.status()?.branch;
    const busy = () => Boolean(props.repo.operation());
    const syncLabel = () => {
        const b = branch();
        if (!b || b.detached || !b.head) return undefined;
        if (!b.upstream) return '$(cloud-upload) Publish Branch';
        if (!b.ahead && !b.behind) return undefined;
        return `$(sync) Sync Changes${b.behind ? ` ${b.behind}$(arrow-down)` : ''}${b.ahead ? ` ${b.ahead}$(arrow-up)` : ''}`;
    };
    const commitLabel = () => (props.repo.status()?.state === 'rebasing' ? '$(check) Continue' : '$(check) Commit');
    const openMenu = (event: MouseEvent) => {
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
        showContextMenu(new MouseEvent('contextmenu', { clientX: rect.left, clientY: rect.bottom + 2 }), commitMenuItems(props.repo));
    };
    return (
        <Show
            when={hasChanges() || !syncLabel()}
            fallback={
                <Button class="scm-action-button" disabled={busy()} onClick={() => void (branch()?.upstream ? syncRepository(props.repo) : publishRepository(props.repo))}>
                    <IconLabel text={syncLabel() ?? ''} />
                </Button>
            }
        >
            <div class="scm-split-button">
                <Button class="scm-action-button" disabled={busy() || !hasChanges()} title={`Commit Changes on "${branchLabel(props.repo)}"`} onClick={() => void commitRepository(props.repo, 'default')}>
                    <IconLabel text={commitLabel()} />
                </Button>
                <span class="scm-split-separator" />
                <Button class="scm-action-dropdown" disabled={busy()} title="More Actions..." aria-label="More Actions..." onClick={openMenu}>
                    <Codicon name="chevron-down" />
                </Button>
            </div>
        </Show>
    );
}

function RepositoryHeader(props: { repo: Repository; collapsed: boolean }) {
    const selected = () => activeRepository()?.root === props.repo.root;
    return (
        <div
            class="scm-repo-header list-row"
            classList={{ selected: selected() }}
            onClick={() => {
                selectRepository(props.repo.root);
                toggleCollapsed(`${props.repo.root}\0repo`);
            }}
            onContextMenu={(e) => {
                selectRepository(props.repo.root);
                showRepositoryMenu(e, props.repo);
            }}
        >
            <span class="twistie">
                <Codicon name={props.collapsed ? 'chevron-right' : 'chevron-down'} />
            </span>
            <Codicon name="repo" class="scm-repo-icon" />
            <span class="scm-repo-name">{props.repo.name}</span>
            <span class="scm-description">
                <IconLabel text={`$(${props.repo.status()?.branch.detached ? 'git-commit' : 'git-branch'}) ${branchLabel(props.repo)}`} />
            </span>
            <span class="scm-spacer" />
            <Toolbar
                class="scm-row-actions"
                actions={[
                    { icon: 'check', title: 'Commit', run: () => void commitRepository(props.repo, 'default') },
                    { icon: 'refresh', title: 'Refresh', run: () => void props.repo.refreshNow() },
                    { icon: 'close', title: 'Close Repository', run: () => void executeCommand('git.close', props.repo.root) },
                ]}
            />
            <Show when={groupResources(props.repo, 'workingTree').length + groupResources(props.repo, 'index').length}>{(count) => <span class="badge scm-count">{count()}</span>}</Show>
        </div>
    );
}

function RepositoryView(props: { repo: Repository; multiple: boolean; scroller: () => HTMLElement | undefined; tick: () => number }) {
    const collapsed = () => props.multiple && isCollapsed(`${props.repo.root}\0repo`);
    const rows = createMemo(() => buildRows(props.repo, resourceGroups(props.repo)(), viewMode()));
    return (
        <div class="scm-repository">
            <Show when={props.multiple}>
                <RepositoryHeader repo={props.repo} collapsed={collapsed()} />
            </Show>
            <Show when={!collapsed()}>
                <div class="scm-editor" classList={{ nested: props.multiple }}>
                    <CommitInput repo={props.repo} />
                    <StateBanner repo={props.repo} />
                    <ActionButton repo={props.repo} />
                </div>
                <ResourceList rows={rows()} nested={props.multiple} scroller={props.scroller} tick={props.tick} />
            </Show>
        </div>
    );
}

function ClosedRepositories() {
    return (
        <Show when={closedRepositories().length}>
            {(count) => (
                <div class="scm-closed-repositories">
                    <Codicon name="info" />
                    <span class="scm-closed-label" title={closedRepositories().join('\n')}>
                        {pluralize(count(), 'repository', 'repositories')} closed
                    </span>
                    <Button secondary class="scm-closed-scan" onClick={() => void executeCommand('git.scanRepositories')}>
                        Scan for Repositories
                    </Button>
                </div>
            )}
        </Show>
    );
}

function NoRepository() {
    return (
        <EmptyState>
            <Show
                when={workspace()}
                fallback={
                    <>
                        <p>In order to use Git features, you can open a folder containing a Git repository or clone from a URL.</p>
                        <Button onClick={() => void executeCommand('workbench.action.files.openFolder')}>Open Folder</Button>
                        <Button class="scm-empty-second" onClick={() => void executeCommand('git.clone')}>
                            Clone Repository
                        </Button>
                    </>
                }
            >
                <Show
                    when={closedRepositories().length}
                    fallback={
                        <>
                            <p>The folder currently open doesn't have a Git repository. You can initialize a repository which will enable source control features powered by Git.</p>
                            <Button onClick={() => void executeCommand('git.init')}>Initialize Repository</Button>
                            <p class="scm-empty-or">You can also clone a repository from a URL.</p>
                            <Button onClick={() => void executeCommand('git.clone')}>Clone Repository</Button>
                        </>
                    }
                >
                    <p>Every repository in this folder is closed. Scan for repositories to open them again.</p>
                    <Button onClick={() => void executeCommand('git.scanRepositories')}>Scan for Repositories</Button>
                </Show>
            </Show>
        </EmptyState>
    );
}

export function ScmView() {
    let scroller: HTMLDivElement | undefined;
    const [tick, setTick] = createSignal(0);
    const bump = () => setTick((t) => t + 1);
    onMount(() => {
        const observer = new ResizeObserver(bump);
        if (scroller) {
            observer.observe(scroller);
            if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
        }
        onCleanup(() => observer.disconnect());
    });
    return (
        <div class="scm-view" ref={scroller} onScroll={bump}>
            <div class="scm-content">
                <Show when={repositories().length || externalSourceControls().length} fallback={<NoRepository />}>
                    <For each={repositories()}>
                        {(repo) => (
                            <RepositoryView repo={repo} multiple={repositories().length > 1} scroller={() => scroller} tick={tick} />
                        )}
                    </For>
                    <ExternalSourceControls />
                    <ClosedRepositories />
                </Show>
            </div>
        </div>
    );
}
