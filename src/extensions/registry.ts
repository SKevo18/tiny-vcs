import { createSignal } from 'solid-js';
import type { Disposer } from '../lib/emitter';
import { errorMessage, pluralize } from '../lib/format';
import { recordActivation } from '../lib/perf';
import { loadState, saveState } from '../lib/storage';
import { notify } from '../workbench/notifications';
import { type ExtensionManifest, extensionId } from './manifest';
import { isStandIn } from './host/runtime/builtin-extensions';

/** Handed to `activate`. Disposers in `subscriptions` run when the window unloads. */
export interface ExtensionContext {
    readonly id: string;
    /** Folder of the extension. Built-ins use a repository path like `/extensions/scm`, installed ones an absolute path. */
    readonly path: string;
    readonly subscriptions: Disposer[];
}

/** The module a built-in extension's `main` entry exports. `activate` may return the extension's public API. */
export interface BuiltinExtensionModule {
    activate(context: ExtensionContext): unknown;
    deactivate?(): void;
}

export type ExtensionKind = 'builtin' | 'user';

export interface ExtensionDescription {
    id: string;
    manifest: ExtensionManifest;
    kind: ExtensionKind;
    path: string;
    /** Loads a built-in extension's code. Installed extensions run in an extension host instead. */
    load?: () => Promise<BuiltinExtensionModule>;
}

export type ExtensionState = 'active' | 'enabled' | 'disabled' | 'dependencyDisabled' | 'missingDependency' | 'failed' | 'restartRequired';

/**
 * Applies one `contributes` entry of an enabled extension, like `languages` or `grammars`. The returned
 * disposer takes it back when an installed extension is disabled, updated or uninstalled.
 */
export type ContributionHandler = (extension: ExtensionDescription, value: unknown) => Disposer | undefined | void;

/** Runs installed extensions' code. The extension hosts register one and decide from `activationEvents` when to load the code. */
export interface ExtensionRunner {
    /** Resolves with the extension's exports once it activated, which may be long after startup. */
    run(extension: ExtensionDescription): Promise<unknown>;
    /** Stops an extension's code. Resolves false when it shares a host that only a restart frees. */
    stop(extension: ExtensionDescription): Promise<boolean>;
    /** Stops every extension host. The next `run` starts fresh ones. */
    stopAll(): Promise<void>;
}

/** Finds installed extensions, like the extensions service reading the extensions folder. */
export type ExtensionSource = () => Promise<ExtensionDescription[]>;

const DISABLED_KEY = 'extensions.disabled';

const [extensionList, setExtensionList] = createSignal<ExtensionDescription[]>([]);
const [disabled, setDisabled] = createSignal<ReadonlySet<string>>(new Set());
const [activeIds, setActiveIds] = createSignal<ReadonlySet<string>>(new Set());
const [failures, setFailures] = createSignal<ReadonlyMap<string, string>>(new Map());
const [pendingReload, setPendingReload] = createSignal(false);
/** Installed extensions whose old code keeps running in a shared host until it restarts, with the description that code came from. */
const [staleCode, setStaleCode] = createSignal<ReadonlyMap<string, ExtensionDescription>>(new Map());

const contributionPoints = new Map<string, ContributionHandler>();
const applied = new Set<string>();
const contributionDisposers = new Map<string, Disposer[]>();
/** Installed extensions whose contributions are applied and whose code was handed to the runner. */
const loadedUsers = new Set<string>();
/** The current activation of each extension, so the result of one that was stopped meanwhile is ignored. */
const activations = new Map<string, number>();
const exportsById = new Map<string, unknown>();
const unloadDisposers: Disposer[] = [];
const sources: ExtensionSource[] = [];
const waiters = new Map<string, ((exports: unknown) => void)[]>();
let runner: ExtensionRunner | undefined;
let started = false;
let activationCounter = 0;
let queue: Promise<void> = Promise.resolve();

/** Every known extension, built-in first. Reactive. */
export function extensions(): readonly ExtensionDescription[] {
    return extensionList();
}

export function getExtension(id: string): ExtensionDescription | undefined {
    return extensionList().find((e) => e.id === id.toLowerCase());
}

/** The value an active extension's `activate` returned, for extensions that build on each other. */
export function getExtensionExports<T>(id: string): T | undefined {
    return exportsById.get(id.toLowerCase()) as T | undefined;
}

/**
 * Runs `callback` with an extension's exports once it is active, at once when it already is. Use it to
 * build on an extension without depending on it, so the callback never runs when that extension is disabled.
 */
export function whenExtensionActive<T>(id: string, callback: (exports: T) => void): void {
    const key = id.toLowerCase();
    if (activeIds().has(key)) return callback(exportsById.get(key) as T);
    waiters.set(key, [...(waiters.get(key) ?? []), (exports) => callback(exports as T)]);
}

/** True when enabling or disabling a built-in extension needs a window reload. Reactive. */
export function extensionsNeedReload(): boolean {
    return pendingReload();
}

/** True when old code of an installed extension runs until the extension host restarts. Reactive. */
export function extensionsNeedRestart(): boolean {
    return staleCode().size > 0;
}

export function extensionError(id: string): string | undefined {
    return failures().get(id.toLowerCase());
}

/** Why an extension runs or does not. Reactive. */
export function extensionState(id: string): ExtensionState {
    const extension = getExtension(id);
    if (!extension) return 'missingDependency';
    if (failures().has(extension.id)) return 'failed';
    if (staleCode().has(extension.id)) return 'restartRequired';
    if (activeIds().has(extension.id)) return 'active';
    if (disabled().has(extension.id)) return 'disabled';
    return blockedBy(extension, new Set()) ?? 'enabled';
}

function blockedBy(extension: ExtensionDescription, seen: Set<string>): ExtensionState | undefined {
    if (seen.has(extension.id)) return undefined;
    seen.add(extension.id);
    for (const dependency of extension.manifest.extensionDependencies ?? []) {
        const target = getExtension(dependency);
        if (!target) {
            if (isStandIn(dependency)) continue;
            return 'missingDependency';
        }
        if (disabled().has(target.id) || blockedBy(target, seen)) return 'dependencyDisabled';
    }
    return undefined;
}

/**
 * How one `extensionDependencies` entry is met. `blocked` means the dependency is enabled but cannot run itself.
 * `provided` is a VS Code built-in that Tiny VSC stands in for, and `vscodeBuiltin` is a missing VS Code built-in
 * without a stand-in, which Tiny VSC cannot install.
 */
export type DependencyStatus = 'enabled' | 'disabled' | 'blocked' | 'missing' | 'provided' | 'vscodeBuiltin';

export interface DependencyInfo {
    /** The id as the manifest lists it, in lowercase. */
    id: string;
    status: DependencyStatus;
    /** The installed dependency. */
    provider?: ExtensionDescription;
}

/** The status of every dependency an extension declares. Reactive. */
export function dependencyStatus(id: string): DependencyInfo[] {
    const extension = getExtension(id);
    if (!extension) return [];
    return (extension.manifest.extensionDependencies ?? []).map((dependency): DependencyInfo => {
        const key = dependency.toLowerCase();
        const provider = getExtension(key);
        if (!provider) return { id: key, status: isStandIn(key) ? 'provided' : key.startsWith('vscode.') ? 'vscodeBuiltin' : 'missing' };
        if (disabled().has(provider.id)) return { id: key, status: 'disabled', provider };
        if (blockedBy(provider, new Set([extension.id]))) return { id: key, status: 'blocked', provider };
        return { id: key, status: 'enabled', provider };
    });
}

function isRunnable(extension: ExtensionDescription): boolean {
    return !disabled().has(extension.id) && blockedBy(extension, new Set()) === undefined;
}

/** Runs registry changes one after another, so quick toggles never interleave their stops and starts. */
function enqueue(task: () => Promise<void>): Promise<void> {
    queue = queue.then(task).catch((err: unknown) => {
        notify.error(`Cannot apply extension changes: ${errorMessage(err)}`);
    });
    return queue;
}

/**
 * Enables or disables an extension. Installed extensions change at once. Built-in ones keep running
 * until the window reloads, because their code lives in the window.
 */
export function setExtensionEnabled(id: string, enabled: boolean): Promise<void> {
    const next = new Set(disabled());
    if (enabled) next.delete(id.toLowerCase());
    else next.add(id.toLowerCase());
    setDisabled(next);
    saveState(DISABLED_KEY, [...next]);
    if (getExtension(id)?.kind !== 'user') setPendingReload(true);
    return enqueue(reconcile);
}

/**
 * Declares how a `contributes` key is applied. Extensions that are already running get the handler
 * at once, so contribution points can be added after startup.
 */
export function registerContributionPoint(name: string, handler: ContributionHandler): void {
    contributionPoints.set(name, handler);
    if (started) for (const extension of extensionList()) if (isRunnable(extension)) applyContribution(extension, name);
}

export function registerExtensionRunner(next: ExtensionRunner): void {
    runner = next;
}

/** Registers a place installed extensions come from. Sources are read once at startup. */
export function registerExtensionSource(source: ExtensionSource): void {
    sources.push(source);
}

/** Adds extensions to the list at startup. After startup, use {@link installExtension}. */
export function addExtensions(list: ExtensionDescription[]): void {
    const known = new Set(extensionList().map((e) => e.id));
    setExtensionList([...extensionList(), ...list.filter((e) => !known.has(e.id))]);
    if (started) void enqueue(reconcile);
}

/** Adds a freshly installed extension, or replaces an older version, and runs it when it is enabled. */
export function installExtension(description: ExtensionDescription): Promise<void> {
    return enqueue(async () => {
        const previous = getExtension(description.id);
        if (previous && loadedUsers.has(previous.id)) await unload(previous);
        setExtensionList([...extensionList().filter((e) => e.id !== description.id), description]);
        await reconcile();
    });
}

/** Stops and removes an extension after it was uninstalled. Code left in a shared host runs until it restarts. */
export function removeExtension(id: string): Promise<void> {
    return enqueue(async () => {
        const extension = getExtension(id);
        if (!extension) return;
        if (loadedUsers.has(extension.id)) await unload(extension);
        setExtensionList(extensionList().filter((e) => e !== extension));
        await reconcile();
    });
}

/** Restarts the extension hosts, so installed extensions run their current code and disabled ones stop. */
export function restartExtensionHosts(): Promise<void> {
    return enqueue(async () => {
        if (!runner) return;
        const users = activationOrder(extensionList().filter((e) => e.kind === 'user'));
        for (const extension of users) markInactive(extension.id);
        await runner.stopAll();
        setStaleCode(new Map());
        loadedUsers.clear();
        for (const extension of users) if (isRunnable(extension)) load(extension);
    });
}

/**
 * Marks the extensions of a host that exited on its own as failed and offers a restart, like VS Code's
 * "Extension host terminated unexpectedly". Their contributions stay, so a restart brings them back.
 */
export function reportHostExit(ids: readonly string[], reason: string): void {
    for (const id of ids) markInactive(id);
    setFailures(new Map([...failures(), ...ids.map((id): [string, string] => [id, reason])]));
    notify.error(`${reason}. ${pluralize(ids.length, 'extension')} stopped.`, { actions: [{ label: 'Restart Extensions', run: () => void restartExtensionHosts() }] });
}

function withoutKey<V>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> {
    const next = new Map(map);
    next.delete(key);
    return next;
}

function applyContribution(extension: ExtensionDescription, name: string) {
    const key = `${extension.id}:${name}`;
    const value = extension.manifest.contributes?.[name];
    const handler = contributionPoints.get(name);
    if (value === undefined || !handler || applied.has(key)) return;
    applied.add(key);
    try {
        const dispose = handler(extension, value);
        if (dispose) contributionDisposers.set(extension.id, [...(contributionDisposers.get(extension.id) ?? []), dispose]);
    } catch (err) {
        notify.error(`${extension.manifest.displayName ?? extension.id}: cannot apply '${name}': ${errorMessage(err)}`);
    }
}

/** Takes back every contribution of an extension. */
function retract(extension: ExtensionDescription) {
    for (const dispose of (contributionDisposers.get(extension.id) ?? []).toReversed()) {
        try {
            dispose();
        } catch (err) {
            // A contribution that fails to go away must not keep the others in place.
            console.error(`cannot take back a contribution of ${extension.id}`, err);
        }
    }
    contributionDisposers.delete(extension.id);
    for (const key of [...applied]) if (key.startsWith(`${extension.id}:`)) applied.delete(key);
}

function markInactive(id: string) {
    activations.delete(id);
    exportsById.delete(id);
    if (activeIds().has(id)) setActiveIds(new Set([...activeIds()].filter((key) => key !== id)));
    if (failures().has(id)) setFailures(withoutKey(failures(), id));
}

/** Applies an installed extension's contributions and hands its code to the runner. */
function load(extension: ExtensionDescription) {
    loadedUsers.add(extension.id);
    for (const name of contributionPoints.keys()) applyContribution(extension, name);
    const stale = staleCode().get(extension.id);
    // Old code of this exact version still runs in the shared host, so it only needs to count as active again.
    if (stale === extension) setStaleCode(withoutKey(staleCode(), extension.id));
    // A newer version waits for the host to restart, because the old one cannot be unloaded from it.
    else if (stale) return;
    void activate(extension, undefined);
}

/** Takes an installed extension's contributions back and stops its code, or marks the host for a restart. */
async function unload(extension: ExtensionDescription) {
    loadedUsers.delete(extension.id);
    retract(extension);
    const wasActive = activations.has(extension.id);
    markInactive(extension.id);
    const stopped = runner && wasActive ? await runner.stop(extension) : true;
    if (!stopped) setStaleCode(new Map(staleCode()).set(extension.id, extension));
}

/** Starts installed extensions that became runnable and unloads the ones that no longer are. */
async function reconcile(): Promise<void> {
    if (!started) return;
    const users = activationOrder(extensionList().filter((e) => e.kind === 'user'));
    for (const extension of users.toReversed()) if (loadedUsers.has(extension.id) && !isRunnable(extension)) await unload(extension);
    for (const extension of users) if (!loadedUsers.has(extension.id) && isRunnable(extension)) load(extension);
}

function builtinExtensions(): ExtensionDescription[] {
    const manifests = import.meta.glob<ExtensionManifest>('/extensions/*/package.json', { eager: true, import: 'default' });
    const entries = import.meta.glob<BuiltinExtensionModule>('/extensions/*/src/index.ts');
    return Object.entries(manifests).map(([file, manifest]) => {
        const path = file.slice(0, -'/package.json'.length);
        return { id: extensionId(manifest), manifest, kind: 'builtin' as const, path, load: entries[`${path}/src/index.ts`] };
    });
}

/** Orders extensions so dependencies come first, alphabetically otherwise. */
function activationOrder(list: ExtensionDescription[]): ExtensionDescription[] {
    const byId = new Map(list.map((e) => [e.id, e]));
    const ordered: ExtensionDescription[] = [];
    const visiting = new Set<string>();
    const visit = (extension: ExtensionDescription) => {
        if (visiting.has(extension.id)) return;
        visiting.add(extension.id);
        for (const dependency of extension.manifest.extensionDependencies ?? []) {
            const target = byId.get(dependency.toLowerCase());
            if (target) visit(target);
        }
        ordered.push(extension);
    };
    for (const extension of list.toSorted((a, b) => a.id.localeCompare(b.id))) visit(extension);
    return ordered;
}

/** Built-ins run their module in the window. Installed extensions go to the extension host runner. */
async function activate(extension: ExtensionDescription, module: BuiltinExtensionModule | undefined): Promise<void> {
    if (!module && (extension.kind !== 'user' || !runner)) return;
    const token = ++activationCounter;
    activations.set(extension.id, token);
    const context: ExtensionContext = { id: extension.id, path: extension.path, subscriptions: [] };
    const begin = performance.now();
    try {
        const exported = module ? await module.activate(context) : await runner?.run(extension);
        if (activations.get(extension.id) !== token) return;
        if (module) recordActivation(extension.id, performance.now() - begin);
        exportsById.set(extension.id, exported);
        setActiveIds(new Set([...activeIds(), extension.id]));
        unloadDisposers.push(...context.subscriptions);
        if (module?.deactivate) unloadDisposers.push(() => module.deactivate?.());
        for (const waiter of waiters.get(extension.id)?.splice(0) ?? []) waiter(exported);
    } catch (err) {
        if (activations.get(extension.id) !== token) return;
        setFailures(new Map([...failures(), [extension.id, errorMessage(err)]]));
        notify.error(`Extension '${extension.manifest.displayName ?? extension.id}' failed to activate: ${errorMessage(err)}`);
    }
}

/** Applies contributions of every enabled extension and activates them in dependency order. */
export async function startExtensions(): Promise<void> {
    setDisabled(new Set(await loadState<string[]>(DISABLED_KEY, [])));
    addExtensions(builtinExtensions());
    const found = await Promise.all(
        sources.map((source) =>
            source().catch((err: unknown) => {
                notify.error(`Cannot list installed extensions: ${errorMessage(err)}`);
                return [];
            }),
        ),
    );
    for (const list of found) addExtensions(list);
    started = true;
    const runnable = activationOrder([...extensionList()]).filter(isRunnable);
    for (const extension of runnable) for (const name of contributionPoints.keys()) applyContribution(extension, name);
    for (const extension of runnable) if (extension.kind === 'user') loadedUsers.add(extension.id);
    const modules = await Promise.all(runnable.map((e) => e.load?.()));
    for (const [index, extension] of runnable.entries()) {
        const module = modules[index];
        // The runner resolves when the extension's activation event fires, so later extensions must not wait for it.
        if (module) await activate(extension, module);
        else void activate(extension, undefined);
    }
    window.addEventListener('pagehide', () => {
        for (const dispose of unloadDisposers.splice(0)) dispose();
    });
}
