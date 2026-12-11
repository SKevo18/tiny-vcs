import { createEffect, createMemo, createRoot, createSignal, on } from 'solid-js';
import { errorMessage, pluralize } from '../../lib/format';
import { setting } from '../../lib/settings';
import { registerSettings } from '../../lib/settings-schema';
import { isViewVisible } from '../../workbench/layout';
import { notify, withProgress } from '../../workbench/notifications';
import { type ControlList, controlList, type OpenVsxLatest, openVsxLatest } from '../management';
import { type ExtensionDescription, extensionState, extensions } from '../registry';
import { attentionSummary, classifyExtension, type ExtensionHealth, needsAttention } from './health';
import { installOpenVsx } from './model';

const AUTO_CHECK_SETTING = 'extensions.autoCheckUpdates';
/** The first check waits this long after startup, so it never competes with the window coming up. */
const STARTUP_DELAY_MS = 30_000;
const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
/** Showing the Extensions view checks again when the last check is older than this. */
const STALE_AFTER_MS = 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const [latest, setLatest] = createSignal<ReadonlyMap<string, OpenVsxLatest>>(new Map());
const [control, setControl] = createSignal<ControlList>({ malicious: [], deprecated: new Map() });
const [checking, setChecking] = createSignal(false);
let lastCheck = 0;
let scheduled = false;

export { checking };

const derived = createRoot(() => {
    const health = createMemo(() => new Map(extensions().map((e) => [e.id, classifyExtension(e, extensionState(e.id), latest().get(e.id), control())])));
    return {
        health,
        attention: createMemo(() => [...health().values()].filter(needsAttention).length),
        summary: createMemo(() => attentionSummary([...health().values()])),
        updates: createMemo(() => extensions().filter((e) => health().get(e.id)?.update)),
    };
});

const HEALTHY: ExtensionHealth = { malicious: false };

/** What the Extensions view reports about an extension. Reactive. */
export function extensionHealth(extension: ExtensionDescription): ExtensionHealth {
    return derived.health().get(extension.id) ?? HEALTHY;
}

/** How many extensions need attention, for the activity bar badge. Reactive. */
export const attentionCount = derived.attention;
/** What the badge counts. Reactive. */
export const attentionTooltip = derived.summary;
/** Installed extensions with a newer release on Open VSX. Reactive. */
export const updatableExtensions = derived.updates;

function reportCheck(failure: PromiseRejectedResult | undefined): void {
    if (failure) {
        notify.error(`Cannot check for extension updates: ${errorMessage(failure.reason)}`);
        return;
    }
    const count = updatableExtensions().length;
    const flagged = attentionTooltip();
    if (count > 0) notify.info(`${pluralize(count, 'extension update')} available.`, { actions: [{ label: 'Update All', run: () => void updateAllExtensions() }] });
    else notify.info(flagged ? `No extension updates available. ${flagged}.` : 'All extensions are up to date.');
}

/**
 * Asks Open VSX for the latest release of every installed extension and reads VS Code's control list. Only a
 * check the user started reports its result, background checks just update the badge.
 */
export async function checkForUpdates(manual = false): Promise<void> {
    if (checking()) return;
    setChecking(true);
    try {
        const ids = extensions()
            .filter((e) => e.kind === 'user')
            .map((e) => e.id);
        const run = () => Promise.allSettled([openVsxLatest(ids), controlList()]);
        const [found, list] = manual ? await withProgress('Checking for extension updates', run) : await run();
        if (found.status === 'fulfilled') setLatest(found.value);
        if (list.status === 'fulfilled') setControl(list.value);
        lastCheck = Date.now();
        const failure = [found, list].find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (manual) reportCheck(failure);
        // A background check that fails stays quiet, the next one runs later or when the user asks.
        else if (failure) console.warn('extension update check failed', failure.reason);
    } finally {
        setChecking(false);
    }
}

/** Installs the latest Open VSX release over the installed one. The registry swaps it in live. */
export async function updateExtension(extension: ExtensionDescription): Promise<void> {
    const target = extensionHealth(extension).update;
    if (target) await installOpenVsx(target.namespace, target.name, target.version);
}

export async function updateAllExtensions(): Promise<void> {
    for (const extension of updatableExtensions()) await updateExtension(extension);
}

function checkIfOlderThan(age: number): void {
    if (setting<boolean>(AUTO_CHECK_SETTING) !== false && Date.now() - lastCheck >= age) void checkForUpdates();
}

/**
 * Checks once the window has been idle for a while after startup, every 12 hours after that, and when the
 * Extensions view shows up with an old result. Nothing runs on the startup path itself.
 */
export function scheduleUpdateChecks(): void {
    if (scheduled) return;
    scheduled = true;
    registerSettings({
        [AUTO_CHECK_SETTING]: { type: 'boolean', default: true, description: 'Check Open VSX for extension updates and VS Code for malicious or deprecated extensions in the background.' },
    });
    setTimeout(() => {
        const start = () => {
            checkIfOlderThan(0);
            // An hourly tick notices a 12 hour gap even when the machine slept through a longer timer.
            setInterval(() => checkIfOlderThan(CHECK_INTERVAL_MS), HOUR_MS);
            createRoot(() => createEffect(on(() => isViewVisible('extensions'), (visible) => visible && checkIfOlderThan(STALE_AFTER_MS), { defer: true })));
        };
        if ('requestIdleCallback' in window) window.requestIdleCallback(start, { timeout: STARTUP_DELAY_MS });
        else start();
    }, STARTUP_DELAY_MS);
}
