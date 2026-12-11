import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { openFile } from '../../editor/editors';
import { basename, pathFromUri } from '../../lib/paths';
import { Codicon, EmptyState, ProgressBar, Toolbar, type ToolbarAction } from '../../workbench/ui';
import { type ControllerState, hasProfile, PROFILE_DEBUG, PROFILE_RUN, resolveOnce, runningCount, runTests, type TestMessageInfo, type TestRange, type TestState, testState } from './model';
import { coverageFiles } from './coverage';

const PRIORITY: Record<TestState, number> = { skipped: 1, passed: 2, queued: 3, running: 4, failed: 5, errored: 6 };

const ICONS: Record<TestState, { icon: string; color: string }> = {
    passed: { icon: 'pass', color: 'var(--vscode-testing-iconPassed, #73c991)' },
    failed: { icon: 'error', color: 'var(--vscode-testing-iconFailed, #f14c4c)' },
    errored: { icon: 'error', color: 'var(--vscode-testing-iconErrored, #f14c4c)' },
    skipped: { icon: 'circle-slash', color: 'var(--vscode-testing-iconSkipped, #848484)' },
    queued: { icon: 'history', color: 'var(--vscode-testing-iconQueued, #cca700)' },
    running: { icon: 'loading', color: 'var(--vscode-testing-iconQueued, #cca700)' },
};

interface Row {
    key: string;
    id: string | null;
    depth: number;
    message?: TestMessageInfo;
}

const nodeKey = (key: string, id: string | null) => `${key}\0${id ?? ''}`;

function formatDuration(ms: number): string {
    return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function open(uri: string | undefined, range: TestRange | undefined): void {
    if (!uri?.startsWith('file:')) return;
    const selection = range ? { line: range.start.line + 1, column: range.start.character + 1 } : undefined;
    void openFile(pathFromUri(uri), { selection, preserveFocus: false });
}

/** The state each item shows, which is its own result or the most important one below it. The key `''` holds the controller's state. */
function aggregateStates(controller: ControllerState): Map<string, TestState> {
    const states = new Map<string, TestState>();
    const visit = (id: string): TestState | undefined => {
        let best = controller.results[id]?.state;
        for (const child of controller.children[id] ?? []) {
            const state = visit(child);
            if (state && (!best || PRIORITY[state] > PRIORITY[best])) best = state;
        }
        if (best) states.set(id, best);
        return best;
    };
    visit('');
    return states;
}

function StateIcon(props: { state: TestState | undefined }) {
    return (
        <Show when={props.state} fallback={<Codicon name="circle-outline" class="testing-state" style={{ color: 'var(--vscode-descriptionForeground)' }} />}>
            {(state) => <Codicon name={ICONS[state()].icon} spin={state() === 'running'} class="testing-state" style={{ color: ICONS[state()].color }} />}
        </Show>
    );
}

function createTestTree() {
    const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
    const [selected, setSelected] = createSignal<string>();
    const controllers = () => Object.values(testState.controllers);
    const states = createMemo(() => new Map(controllers().map((c) => [c.key, aggregateStates(c)])));
    const isOpen = (key: string, id: string | null) => (id === null ? !expanded().has(nodeKey(key, null)) : expanded().has(nodeKey(key, id)));
    const hasChildren = (controller: ControllerState, id: string) => {
        const item = controller.items[id];
        return item.canResolveChildren || (controller.children[id]?.length ?? 0) > 0 || (controller.results[id]?.messages?.length ?? 0) > 0;
    };
    const toggle = (controller: ControllerState, id: string | null) => {
        const marker = nodeKey(controller.key, id);
        const opening = !isOpen(controller.key, id);
        setExpanded((set) => {
            const next = new Set(set);
            if (next.has(marker)) next.delete(marker);
            else next.add(marker);
            return next;
        });
        if (opening && id !== null && controller.items[id]?.canResolveChildren) void resolveOnce(controller.key, id);
    };
    const rows = createMemo(() => {
        const out: Row[] = [];
        const showRoots = controllers().length > 1;
        for (const controller of controllers()) {
            const walk = (ids: string[] | undefined, depth: number) => {
                for (const id of ids ?? []) {
                    out.push({ key: controller.key, id, depth });
                    if (!isOpen(controller.key, id)) continue;
                    for (const message of controller.results[id]?.messages ?? []) out.push({ key: controller.key, id, depth: depth + 1, message });
                    walk(controller.children[id], depth + 1);
                }
            };
            if (showRoots) out.push({ key: controller.key, id: null, depth: 0 });
            if (!showRoots || isOpen(controller.key, null)) walk(controller.children[''], showRoots ? 1 : 0);
        }
        return out;
    });
    return { rows, states, isOpen, hasChildren, toggle, selected, setSelected, collapseAll: () => setExpanded(new Set<string>()) };
}

type TestTree = ReturnType<typeof createTestTree>;

function itemActions(controller: ControllerState, id: string | null): ToolbarAction[] {
    const item = id === null ? undefined : controller.items[id];
    const actions: ToolbarAction[] = [{ icon: 'run', title: 'Run Test', run: () => void runTests(PROFILE_RUN, controller.key, id ?? undefined) }];
    if (hasProfile(PROFILE_DEBUG, controller.key)) actions.push({ icon: 'debug-alt', title: 'Debug Test', run: () => void runTests(PROFILE_DEBUG, controller.key, id ?? undefined) });
    if (item?.uri) actions.push({ icon: 'go-to-file', title: 'Go to Test', run: () => open(item.uri, item.range) });
    return actions;
}

function MessageRow(props: { row: Row; message: TestMessageInfo }) {
    const first = () => props.message.message.split('\n')[0];
    const tooltip = () => [props.message.message, props.message.expected !== undefined ? `Expected: ${props.message.expected}\nActual: ${props.message.actual ?? ''}` : ''].filter(Boolean).join('\n\n');
    return (
        <div class="tree-row testing-message" style={{ 'padding-left': `${props.row.depth * 8 + 24}px` }} title={tooltip()} onClick={() => open(props.message.uri, props.message.range)}>
            <span class="tree-label">{first()}</span>
        </div>
    );
}

function ItemRow(props: { row: Row; controller: ControllerState; tree: TestTree }) {
    const id = () => props.row.id;
    const item = () => (id() === null ? undefined : props.controller.items[id() as string]);
    const result = () => (id() === null ? undefined : props.controller.results[id() as string]);
    const state = () => props.tree.states().get(props.controller.key)?.get(id() ?? '');
    const expandable = () => id() === null || props.tree.hasChildren(props.controller, id() as string);
    const marker = () => nodeKey(props.row.key, id());
    const click = () => {
        props.tree.setSelected(marker());
        if (expandable()) props.tree.toggle(props.controller, id());
        else open(item()?.uri, item()?.range);
    };
    return (
        <div
            class="tree-row testing-row"
            classList={{ selected: props.tree.selected() === marker() }}
            style={{ 'padding-left': `${props.row.depth * 8 + 4}px` }}
            title={item()?.error ?? item()?.label ?? props.controller.label}
            onClick={click}
            onDblClick={() => open(item()?.uri, item()?.range)}
        >
            <span class="twistie">
                <Show when={expandable()}>
                    <Codicon name={props.tree.isOpen(props.row.key, id()) ? 'chevron-down' : 'chevron-right'} />
                </Show>
            </span>
            <Show when={item()?.busy} fallback={<StateIcon state={state()} />}>
                <Codicon name="loading" spin class="testing-state" />
            </Show>
            <span class="tree-label">
                {item()?.label ?? props.controller.label}
                <Show when={item()?.description}>
                    <span class="testing-description">{item()?.description}</span>
                </Show>
                <Show when={item()?.error}>
                    <span class="testing-description testing-error">{item()?.error}</span>
                </Show>
            </span>
            <Show when={result()?.duration !== undefined}>
                <span class="testing-duration">{formatDuration(result()?.duration ?? 0)}</span>
            </Show>
            <Toolbar class="testing-inline" actions={itemActions(props.controller, id())} />
        </div>
    );
}

/** Statement coverage per file of the last coverage run. Clicking a file opens it with the gutter markers. */
function CoverageList() {
    const percent = (covered: number, total: number) => (total ? `${Math.round((covered / total) * 1000) / 10}%` : '-');
    return (
        <Show when={coverageFiles().length}>
            <div class="testing-coverage">
                <div class="testing-coverage-title">Coverage</div>
                <For each={coverageFiles()}>
                    {(file) => (
                        <div class="tree-row testing-coverage-row" title={`${file.path}: ${file.covered} of ${file.total} statements covered`} onClick={() => open(file.uri, undefined)}>
                            <Codicon name="file" class="testing-state" />
                            <span class="tree-label">{basename(file.path)}</span>
                            <span class="testing-coverage-bar">
                                <span style={{ width: `${file.total ? (file.covered / file.total) * 100 : 0}%` }} />
                            </span>
                            <span class="testing-duration">{percent(file.covered, file.total)}</span>
                        </div>
                    )}
                </For>
            </div>
        </Show>
    );
}

/** The Testing side bar. It shows each controller's tests, resolved as they are expanded, with their last results. */
export function TestingView() {
    const tree = createTestTree();
    createEffect(() => {
        for (const key of Object.keys(testState.controllers)) void resolveOnce(key, null);
    });
    return (
        <div class="testing-view">
            <ProgressBar active={runningCount() > 0} />
            <div class="file-tree testing-tree" role="tree" tabIndex={0}>
                <For each={tree.rows()}>
                    {(row) => (
                        <Show when={testState.controllers[row.key]}>
                            {(controller) => (
                                <Show when={row.message} fallback={<Show when={row.id === null || controller().items[row.id]}><ItemRow row={row} controller={controller()} tree={tree} /></Show>}>
                                    {(message) => <MessageRow row={row} message={message()} />}
                                </Show>
                            )}
                        </Show>
                    )}
                </For>
                <Show when={tree.rows().length === 0}>
                    <EmptyState>No tests have been found in this workspace yet.</EmptyState>
                </Show>
            </div>
            <CoverageList />
        </div>
    );
}
