import { type Component, createResource, For, type JSX, onMount, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { executeCommand } from '@/lib/commands';
import { keybindingFor } from '@/lib/keybindings';
import { Button, Codicon, EmptyState, ViewSection } from '@/workbench/ui';
import { registerSidebarView, registerView } from '@/workbench/views';
import { workspace } from '@/workspace';
import { BreakpointsSection } from './BreakpointsSection';
import { CallStackSection } from './CallStackSection';
import { addConfiguration } from './config';
import { availableConfigs, launchFile, reloadLaunchFile, selectConfig, selectedConfig } from './launch';
import { debugVersion, focus, focusedFrame, sessions } from './manager';
import { collapseAllVariables, VariableNode } from './variables';
import { WatchSection } from './WatchSection';
import type { Scope } from './protocol';

const ADD_CONFIGURATION = '__tiny-vsc.addConfiguration';

function ConfigBar() {
    return (
        <div class="debug-config-bar">
            <button type="button" class="debug-start-button" title={`Start Debugging (${keybindingFor('workbench.action.debug.start') ?? 'F5'})`} onClick={() => void executeCommand('workbench.action.debug.start')}>
                <Codicon name="debug-start" />
            </button>
            <select
                class="debug-config-select"
                value={selectedConfig()?.name ?? ''}
                onFocus={() => void reloadLaunchFile()}
                onChange={(e) => {
                    const value = e.currentTarget.value;
                    if (value === ADD_CONFIGURATION) {
                        e.currentTarget.value = selectedConfig()?.name ?? '';
                        void addConfiguration().then(reloadLaunchFile);
                    } else selectConfig(value);
                }}
            >
                <For each={availableConfigs()}>{(config) => <option value={config.name}>{config.name}</option>}</For>
                <option disabled>{'-'.repeat(20)}</option>
                <option value={ADD_CONFIGURATION}>Add Configuration...</option>
            </select>
            <button type="button" class="action-button" title="Open 'launch.json'" onClick={() => void executeCommand('workbench.action.debug.configure')}>
                <Codicon name="gear" />
            </button>
        </div>
    );
}

function Welcome() {
    return (
        <EmptyState>
            <Button onClick={() => void executeCommand('workbench.action.debug.selectandstart')}>Run and Debug</Button>
            <p>
                To customize Run and Debug,{' '}
                <a href="#" class="debug-link" onClick={(e) => {
                    e.preventDefault();
                    void executeCommand('workbench.action.debug.configure');
                }}>
                    create a launch.json file
                </a>
                .
            </p>
        </EmptyState>
    );
}

function VariablesSection() {
    const [scopes] = createResource(
        () => {
            const current = focus();
            const frame = focusedFrame();
            return current && frame && current.session.state() === 'stopped' ? { session: current.session, frameId: frame.id, version: debugVersion() } : undefined;
        },
        async ({ session, frameId }) => ({ session, scopes: (await session.request<{ scopes: Scope[] }>('scopes', { frameId })).scopes }),
    );
    return (
        <ViewSection title="Variables" grow actions={[{ icon: 'collapse-all', title: 'Collapse All', run: collapseAllVariables }]}>
            <div class="debug-tree">
                <Show when={focusedFrame() && scopes()}>
                    {(data) => (
                        <For each={data().scopes}>
                            {(scope, index) => (
                                <VariableNode session={data().session} variable={{ name: scope.name, value: '', variablesReference: scope.variablesReference }} path={`scope:${scope.name}`} depth={0} defaultExpanded={index() === 0 && !scope.expensive} />
                            )}
                        </For>
                    )}
                </Show>
            </div>
        </ViewSection>
    );
}

/** The configuration bar and the welcome message above the sections of Run and Debug. */
function RunViewHeader() {
    onMount(() => void reloadLaunchFile());
    return (
        <Show when={workspace()} fallback={<Welcome />}>
            <ConfigBar />
            <Show when={sessions().length === 0 && !launchFile()?.exists}>
                <Welcome />
            </Show>
        </Show>
    );
}

/** A debug section, shown while a folder is open. */
function workspaceSection(section: Component): () => JSX.Element {
    return () => (
        <Show when={workspace()}>
            <Dynamic component={section} />
        </Show>
    );
}

const SECTIONS: { id: string; title: string; icon: string; section: Component }[] = [
    { id: 'debug.variables', title: 'Variables', icon: 'symbol-variable', section: VariablesSection },
    { id: 'debug.watch', title: 'Watch', icon: 'eye', section: WatchSection },
    { id: 'debug.callStack', title: 'Call Stack', icon: 'debug-stackframe', section: CallStackSection },
    { id: 'debug.breakpoints', title: 'Breakpoints', icon: 'circle-filled', section: BreakpointsSection },
];

/** Registers the Run and Debug container and each of its sections as a view of its own. */
export function registerRunView(): void {
    registerSidebarView({ id: 'debug', title: 'Run and Debug', icon: 'debug-alt', order: 5, command: 'workbench.view.debug', component: RunViewHeader, hasViews: true });
    for (const [index, { id, title, icon, section }] of SECTIONS.entries()) registerView({ id, title, icon, order: index, container: 'debug', component: workspaceSection(section) });
}
