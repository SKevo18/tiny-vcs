import { batch, createRoot, createSignal } from 'solid-js';
import { createStore, produce, reconcile } from 'solid-js/store';
import { appendOutput, showOutput } from '../output';

export type TestState = 'queued' | 'running' | 'passed' | 'failed' | 'skipped' | 'errored';

export interface Position0 {
    line: number;
    character: number;
}

export interface TestRange {
    start: Position0;
    end: Position0;
}

export interface TestItemInfo {
    id: string;
    parent: string | null;
    label: string;
    description?: string;
    sortText?: string;
    uri?: string;
    range?: TestRange;
    error?: string;
    busy: boolean;
    canResolveChildren: boolean;
}

export interface TestMessageInfo {
    message: string;
    expected?: string;
    actual?: string;
    uri?: string;
    range?: TestRange;
}

export interface TestResult {
    state: TestState;
    duration?: number;
    messages?: TestMessageInfo[];
}

export interface RunProfile {
    id: number;
    label: string;
    kind: number;
    isDefault: boolean;
    hasConfigure: boolean;
}

export const PROFILE_RUN = 1;
export const PROFILE_DEBUG = 2;
export const PROFILE_COVERAGE = 3;

/** What the Testing view calls on the extension that owns a controller. */
export interface ControllerHandlers {
    resolve(itemId: string | null): Promise<void>;
    refresh(): Promise<void>;
    run(profileId: number, include: string[] | null, exclude: string[]): Promise<void>;
    cancel(): void;
    configure(profileId: number): void;
}

export interface ControllerState {
    key: string;
    label: string;
    items: Record<string, TestItemInfo>;
    /** Child ids per parent id, with `''` for the roots. */
    children: Record<string, string[]>;
    profiles: RunProfile[];
    canRefresh: boolean;
    results: Record<string, TestResult>;
}

export const OUTPUT_CHANNEL = 'Test Results';

const handlers = new Map<string, ControllerHandlers>();
const resolved = new Set<string>();

const model = createRoot(() => {
    const [state, setState] = createStore<{ controllers: Record<string, ControllerState> }>({ controllers: {} });
    const [running, setRunning] = createSignal(0);
    return { state, setState, running, setRunning };
});

export const testState = model.state;
/** How many test runs are in progress. Reactive. */
export const runningCount = model.running;

export function addController(key: string, label: string, controllerHandlers: ControllerHandlers): void {
    handlers.set(key, controllerHandlers);
    model.setState('controllers', key, { key, label, items: {}, children: {}, profiles: [], canRefresh: false, results: {} });
}

export function removeController(key: string): void {
    handlers.delete(key);
    for (const id of [...resolved]) if (id.startsWith(`${key}\0`)) resolved.delete(id);
    model.setState('controllers', produce((controllers) => void delete controllers[key]));
}

export function updateController(key: string, patch: Partial<Pick<ControllerState, 'label' | 'profiles' | 'canRefresh'>>): void {
    if (model.state.controllers[key]) model.setState('controllers', key, patch);
}

export function setTree(key: string, list: TestItemInfo[]): void {
    if (!model.state.controllers[key]) return;
    const items: Record<string, TestItemInfo> = {};
    const children: Record<string, string[]> = {};
    for (const item of list) {
        items[item.id] = item;
        (children[item.parent ?? ''] ??= []).push(item.id);
    }
    const order = (a: string, b: string) => (items[a].sortText ?? items[a].label).localeCompare(items[b].sortText ?? items[b].label);
    for (const ids of Object.values(children)) ids.sort(order);
    batch(() => {
        model.setState('controllers', key, 'items', reconcile(items));
        model.setState('controllers', key, 'children', reconcile(children));
    });
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

export function appendTestOutput(text: string): void {
    appendOutput(OUTPUT_CHANNEL, text.replaceAll(ANSI, '').replaceAll('\r\n', '\n'));
}

function describeFailure(item: TestItemInfo | undefined, result: TestResult): string {
    const lines = [`${result.state === 'errored' ? 'Errored' : 'Failed'}: ${item?.label ?? 'test'}`];
    for (const message of result.messages ?? []) {
        lines.push(`  ${message.message.replaceAll('\n', '\n  ')}`);
        if (message.expected !== undefined) lines.push(`  Expected: ${message.expected}`, `  Actual:   ${message.actual ?? ''}`);
    }
    return `${lines.join('\n')}\n`;
}

export function setResult(key: string, itemId: string, result: TestResult): void {
    const controller = model.state.controllers[key];
    if (!controller) return;
    model.setState('controllers', key, 'results', itemId, reconcile(result));
    if (result.state !== 'failed' && result.state !== 'errored') return;
    appendTestOutput(describeFailure(controller.items[itemId], result));
    showOutput(OUTPUT_CHANNEL);
}

export function clearResults(key: string, itemIds: string[] | null): void {
    if (!model.state.controllers[key]) return;
    if (itemIds === null) model.setState('controllers', key, 'results', reconcile({}));
    else model.setState('controllers', key, 'results', produce((results) => itemIds.forEach((id) => delete results[id])));
}

export function runStarted(name: string | null): void {
    model.setRunning((n) => n + 1);
    appendTestOutput(`\n${name ? `Running ${name}` : 'Running tests'} at ${new Date().toLocaleTimeString()}\n`);
}

export function runEnded(): void {
    model.setRunning((n) => Math.max(0, n - 1));
}

/** Resolves an item's children, or a controller's roots for `null`, once. Refresh resolves again. */
export async function resolveOnce(key: string, itemId: string | null): Promise<void> {
    const marker = `${key}\0${itemId ?? ''}`;
    if (resolved.has(marker)) return;
    resolved.add(marker);
    await handlers.get(key)?.resolve(itemId);
}

export async function refresh(): Promise<void> {
    await Promise.all(
        Object.values(model.state.controllers).map(async (controller) => {
            for (const id of [...resolved]) if (id.startsWith(`${controller.key}\0`)) resolved.delete(id);
            const owner = handlers.get(controller.key);
            if (controller.canRefresh) await owner?.refresh();
            else await resolveOnce(controller.key, null);
        }),
    );
}

function profileFor(controller: ControllerState, kind: number): RunProfile | undefined {
    const ofKind = controller.profiles.filter((p) => p.kind === kind);
    return ofKind.find((p) => p.isDefault) ?? ofKind[0];
}

export function hasProfile(kind: number, key?: string): boolean {
    return Object.values(model.state.controllers).some((c) => (!key || c.key === key) && profileFor(c, kind) !== undefined);
}

/** Runs `itemId`, or every test of the controller, or of all controllers without a key, with the default profile of `kind`. */
export async function runTests(kind: number, key?: string, itemId?: string): Promise<void> {
    const targets = Object.values(model.state.controllers).filter((c) => !key || c.key === key);
    await Promise.all(
        targets.map(async (controller) => {
            const profile = profileFor(controller, kind);
            if (profile) await handlers.get(controller.key)?.run(profile.id, itemId ? [itemId] : null, []);
        }),
    );
}

export function cancelRuns(): void {
    for (const owner of handlers.values()) owner.cancel();
}
