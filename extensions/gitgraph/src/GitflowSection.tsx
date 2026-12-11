import { createMemo, For, Show } from 'solid-js';
import { branches } from '@ext/git/src/api';
import { executeCommand } from '@/lib/commands';
import { Button, EmptyState, ViewSection } from '@/workbench/ui';
import { checkoutBranch } from './actions';
import { type FlowConfig, gitflowFinish, gitflowInit, gitflowStart, readFlowConfig, saveGitflowSettings } from './gitflow';
import { FLOW_KINDS, type FlowKind } from './gitflowNames';
import { GitRow, type SectionContext, useGitData } from './GitRow';

const GROUP_TITLES: Record<FlowKind, string> = { feature: 'Features', bugfix: 'Bugfixes', release: 'Releases', hotfix: 'Hotfixes', support: 'Support' };
const GROUP_ICONS: Record<FlowKind, string> = { feature: 'sparkle', bugfix: 'bug', release: 'rocket', hotfix: 'flame', support: 'tools' };

interface FlowState {
    config: FlowConfig;
    branches: { name: string; current: boolean }[];
}

async function loadFlow(root: string): Promise<FlowState> {
    const [config, list] = await Promise.all([readFlowConfig(root), branches(root)]);
    return { config, branches: list.filter((b) => !b.remote).map((b) => ({ name: b.name, current: b.current })) };
}

function FlowGroup(props: { root: string; kind: FlowKind; state: FlowState }) {
    const prefix = () => props.state.config.prefixes[props.kind];
    const items = createMemo(() => props.state.branches.filter((b) => b.name.startsWith(prefix())));
    return (
        <>
            <GitRow
                icon={GROUP_ICONS[props.kind]}
                label={GROUP_TITLES[props.kind]}
                description={items().length ? String(items().length) : undefined}
                title={`${GROUP_TITLES[props.kind]}, branches starting with ${prefix()}`}
                actions={[{ icon: 'add', title: `Start ${props.kind[0].toUpperCase()}${props.kind.slice(1)}...`, run: () => void gitflowStart(props.root, props.kind) }]}
                onDblClick={() => void gitflowStart(props.root, props.kind)}
            />
            <For each={items()}>
                {(branch) => (
                    <GitRow
                        icon={branch.current ? 'check' : 'git-branch'}
                        depth={1}
                        strong={branch.current}
                        label={branch.name.slice(prefix().length)}
                        title={branch.name}
                        onDblClick={() => !branch.current && void checkoutBranch(props.root, branch.name)}
                        actions={[
                            { icon: 'check', title: 'Checkout', hidden: () => branch.current, run: () => void checkoutBranch(props.root, branch.name) },
                            { icon: 'pass', title: 'Finish', hidden: () => props.kind === 'support', run: () => void gitflowFinish(props.root, props.kind, branch.name) },
                        ]}
                    />
                )}
            </For>
        </>
    );
}

function DetectedNotice(props: { root: string }) {
    return (
        <div class="gitflow-detected">
            <span>GitFlow branches found without git-flow settings. Saving them stores the branch names and prefixes in the repository config.</span>
            <Button secondary onClick={() => void saveGitflowSettings(props.root)}>
                Save GitFlow settings
            </Button>
        </div>
    );
}

function NotInitialized(props: { root: string }) {
    return (
        <EmptyState>
            <p>Git flow is not initialized. Initializing creates the development branch and stores the branch names and prefixes in the repository config.</p>
            <Button onClick={() => void gitflowInit(props.root)}>Initialize Git Flow</Button>
        </EmptyState>
    );
}

export function GitflowSection(props: { ctx: SectionContext }) {
    const data = useGitData(props.ctx, loadFlow);
    const root = props.ctx.root;
    const detected = () => data.latest?.config.detected ?? false;
    return (
        <ViewSection
            title="Gitflow"
            badge={detected() ? 'detected' : undefined}
            actions={[
                { icon: 'save', title: 'Save GitFlow settings', hidden: () => !detected(), run: () => void saveGitflowSettings(root) },
                { icon: 'gear', title: 'Initialize Git Flow...', run: () => void executeCommand('gitflow.init') },
            ]}
        >
            <div class="list git-list">
                <Show when={data.latest}>
                    {(state) => (
                        <Show when={state().config.initialized || state().config.detected} fallback={<NotInitialized root={root} />}>
                            <Show when={state().config.detected}>
                                <DetectedNotice root={root} />
                            </Show>
                            <GitRow icon="git-branch" label={state().config.master} description="production" title={`Production branch ${state().config.master}`} onClick={() => void executeCommand('git.showCommit', root, state().config.master)} />
                            <GitRow icon="git-branch" label={state().config.develop} description="development" title={`Development branch ${state().config.develop}`} onClick={() => void executeCommand('git.showCommit', root, state().config.develop)} />
                            <For each={FLOW_KINDS}>{(kind) => <FlowGroup root={root} kind={kind} state={state()} />}</For>
                        </Show>
                    )}
                </Show>
            </div>
        </ViewSection>
    );
}
