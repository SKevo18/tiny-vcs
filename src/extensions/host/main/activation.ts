import * as monaco from 'monaco-editor';
import { createEffect, createRoot } from 'solid-js';
import { errorMessage } from '../../../lib/format';
import { join } from '../../../lib/paths';
import { call, on } from '../../../lib/rpc';
import { initialFolder, workspace } from '../../../workspace';
import type { ExtensionDescription } from '../../registry';
import { activationEvents, isEager, literalGlobs, matchesEvent, workspaceContains, workspaceContainsGlobs } from './activation-events';
import { appendHostLog } from './log';
import { activateInHost } from './hosts';

interface Waiting {
    extension: ExtensionDescription;
    events: string[];
    started: boolean;
    resolve: () => void;
    reject: (err: unknown) => void;
    done: Promise<void>;
}

const waiting = new Map<string, Waiting>();
let gate: Promise<void> | undefined;

/** Resolves once the window opened its folder, so hosts start with the right workspace. */
function workbenchReady(): Promise<void> {
    gate ??= (async () => {
        const folder = await initialFolder();
        if (!folder) return;
        const { promise, resolve } = Promise.withResolvers<void>();
        const timer = setTimeout(resolve, 15_000);
        createRoot((dispose) => {
            createEffect(() => {
                if (!workspace()) return;
                clearTimeout(timer);
                resolve();
                queueMicrotask(dispose);
            });
        });
        return promise;
    })();
    return gate;
}

/** True when `entry` needs `id` through its dependencies, so waiting on it from `id` would never end. */
function needs(entry: Waiting, id: string, seen = new Set<string>()): boolean {
    if (seen.has(entry.extension.id)) return false;
    seen.add(entry.extension.id);
    return (entry.extension.manifest.extensionDependencies ?? []).some((dependency) => {
        const key = dependency.toLowerCase();
        const next = waiting.get(key);
        return key === id || (next !== undefined && needs(next, id, seen));
    });
}

/**
 * Activates an extension's dependencies first, like VS Code, so their commands and API exist when its own
 * activation starts. Built-ins and Tiny VSC's stand-ins are never waiting here and are ready already.
 */
async function activateDependencies(extension: ExtensionDescription, reason: string): Promise<void> {
    const dependencies = (extension.manifest.extensionDependencies ?? []).flatMap((id) => waiting.get(id.toLowerCase()) ?? []);
    await Promise.all(
        dependencies
            .filter((dependency) => !needs(dependency, extension.id))
            .map((dependency) =>
                start(dependency, reason).catch((err: unknown) => {
                    throw new Error(`it depends on ${dependency.extension.id}, which failed to activate`, { cause: err });
                }),
            ),
    );
}

function start(entry: Waiting, reason: string): Promise<void> {
    // An extension disabled or uninstalled meanwhile is no longer waiting and must not start.
    if (entry.started || waiting.get(entry.extension.id) !== entry) return entry.done;
    entry.started = true;
    void workbenchReady()
        .then(() => activateDependencies(entry.extension, reason))
        .then(() => activateInHost(entry.extension, reason))
        .then(entry.resolve, (err: unknown) => {
            appendHostLog(`[${entry.extension.id}] activation failed: ${errorMessage(err)}`);
            entry.reject(err);
        });
    return entry.done;
}

/** Activates every waiting extension that `event` (like `onCommand:foo.bar`) concerns. */
export function fireActivationEvent(event: string): Promise<void> {
    const matching = [...waiting.values()].filter((entry) => matchesEvent(entry.events, event));
    return Promise.allSettled(matching.map((entry) => start(entry, event))).then(() => undefined);
}

export function activateById(id: string): Promise<void> {
    const entry = waiting.get(id.toLowerCase());
    return entry ? start(entry, 'api') : Promise.reject(new Error(`Extension ${id} is not installed or not enabled`));
}

/** Drops an extension's activation, so its events no longer start it, after it was disabled or uninstalled. */
export function forgetExtension(id: string): void {
    waiting.delete(id);
}

export function forgetAllExtensions(): void {
    waiting.clear();
}

/**
 * The registry's runner. It returns at once and resolves when the extension activated, so startup never
 * waits for extension code.
 */
export function runExtension(extension: ExtensionDescription): Promise<unknown> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const events = activationEvents(extension.manifest);
    const entry: Waiting = { extension, events, started: false, resolve, reject, done: promise };
    waiting.set(extension.id, entry);
    if (!extension.manifest.main && !extension.manifest.browser) {
        entry.started = true;
        resolve();
    } else if (isEager(events)) {
        void start(entry, '*');
    } else {
        void workbenchReady().then(() => checkStartupEvents(entry));
    }
    return promise.then(() => undefined);
}

function openLanguages(): Set<string> {
    return new Set(monaco.editor.getModels().filter((m) => m.uri.scheme === 'file' || m.uri.scheme === 'untitled').map((m) => m.getLanguageId()));
}

async function checkStartupEvents(entry: Waiting) {
    if (entry.events.includes('onStartupFinished')) setTimeout(() => void start(entry, 'onStartupFinished'), 1500);
    for (const language of openLanguages()) if (matchesEvent(entry.events, `onLanguage:${language}`)) void start(entry, `onLanguage:${language}`);
    const globs = workspaceContainsGlobs(entry.events);
    const root = workspace()?.root;
    if (globs.length && root && !entry.started) {
        const reason = `workspaceContains:${globs.join(',')}`;
        // The index skips folders like `.git`, so literal names are looked up on disk first.
        const literal = await Promise.all(literalGlobs(globs).map((path) => call<unknown>('fs.stat', { path: join(root, path) }).catch(() => null)));
        if (literal.some((stat) => stat !== null)) return void start(entry, reason);
        if (workspaceContains(globs, await indexedFiles(root))) void start(entry, reason);
    }
}

let fileList: Promise<string[]> | undefined;

/** Workspace-relative paths from the core's file index, waiting for the index when it is still building. */
function indexedFiles(root: string): Promise<string[]> {
    fileList ??= (async () => {
        const status = await call<{ ready: boolean }>('index.status', { root });
        if (!status.ready) {
            const { promise, resolve } = Promise.withResolvers<void>();
            const off = on<{ root: string }>('index.ready', (event) => {
                if (event.root === root) resolve();
            });
            const timer = setTimeout(resolve, 20_000);
            await promise;
            clearTimeout(timer);
            off();
        }
        const files = await call<string[]>('index.list', { root });
        const prefix = root.endsWith('/') ? root : `${root}/`;
        return files.map((f) => (f.startsWith(prefix) ? f.slice(prefix.length) : f));
    })();
    return fileList;
}

/** Fires `onLanguage` events for documents as they open or change language. */
export function watchLanguageEvents(): void {
    const fire = (model: monaco.editor.ITextModel) => {
        if (model.uri.scheme === 'file' || model.uri.scheme === 'untitled') void fireActivationEvent(`onLanguage:${model.getLanguageId()}`);
    };
    monaco.editor.onDidCreateModel((model) => {
        fire(model);
        model.onDidChangeLanguage(() => fire(model));
    });
}
