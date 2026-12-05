import * as monaco from 'monaco-editor';
import { createEffect, createRoot, on as onSignal } from 'solid-js';
import { bus } from '@/lib/bus';
import { globToRegExp } from '@/lib/glob';
import { fileUri, pathFromUri, relative } from '@/lib/paths';
import { on } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import type { FileWatcher } from './client';
import { workspaceRoot } from '@/workspace';
import { onWillCloseWindow } from '@/workbench/lifecycle';
import { stopWindowSession } from './connection';
import { attachModel, clientList, detachModel, serverCommand, stopAll } from './manager';
import { serverSpecs } from './servers';

const CHANGE_TYPES: Record<string, number> = { create: 1, modify: 2, remove: 3, rename: 1 };
const WATCH_KINDS: Record<number, number> = { 1: 1, 2: 2, 3: 4 };

function watcherMatches(watcher: FileWatcher, root: string, path: string, type: number): boolean {
    if (((watcher.kind ?? 7) & (WATCH_KINDS[type] ?? 0)) === 0) return false;
    const pattern = watcher.globPattern;
    if (typeof pattern === 'string') {
        const rel = relative(root, path);
        return globToRegExp(pattern).test(path) || (rel !== undefined && globToRegExp(pattern).test(rel));
    }
    const base = typeof pattern.baseUri === 'string' ? pattern.baseUri : pattern.baseUri.uri;
    const rel = relative(pathFromUri(base), path);
    return rel !== undefined && globToRegExp(pattern.pattern).test(rel);
}

function forwardFileChanges(changes: { path: string; kind: string }[]) {
    for (const client of clientList()) {
        if (client.watchers.length === 0 || client.state() !== 'running') continue;
        const events = changes
            .map((c) => ({ path: c.path, type: CHANGE_TYPES[c.kind] ?? 2 }))
            .filter((c) => client.watchers.some((w) => watcherMatches(w, client.root, c.path, c.type)))
            .map((c) => ({ uri: fileUri(c.path), type: c.type }));
        if (events.length > 0) client.notify('workspace/didChangeWatchedFiles', { changes: events });
    }
}

function trackModel(model: monaco.editor.ITextModel) {
    attachModel(model);
    model.onDidChangeLanguage(() => {
        detachModel(model);
        attachModel(model);
    });
    model.onWillDispose(() => detachModel(model));
}

const TS_FEATURES_OFF: monaco.typescript.ModeConfiguration = {
    completionItems: false,
    hovers: false,
    documentSymbols: false,
    definitions: false,
    references: false,
    documentHighlights: false,
    rename: false,
    diagnostics: false,
    documentRangeFormattingEdits: false,
    signatureHelp: false,
    onTypeFormattingEdits: false,
    codeActions: false,
    inlayHints: false,
};

/**
 * Hands TypeScript and JavaScript to a language server. Monaco reads the mode configuration once, when
 * the first model of the language is created, so the built-in features are turned off right away and
 * turned back on only when no server is installed. A server that stops later gives back the languages
 * Monaco has not set up yet.
 */
function handOffTypeScript() {
    const defaults = [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults];
    const original = defaults.map((d) => d.modeConfiguration);
    const apply = (off: boolean) => defaults.forEach((d, i) => d.setModeConfiguration(off ? TS_FEATURES_OFF : original[i]));
    const spec = serverSpecs().find((s) => s.replacesMonacoTypeScript);
    if (!spec) return;
    apply(true);
    void serverCommand(spec, workspaceRoot()).then((command) => {
        if (!command || !setting<boolean>('lsp.enabled')) apply(false);
    });
    createEffect(
        onSignal(
            () => clientList().some((c) => c.spec.replacesMonacoTypeScript && c.state() !== 'stopped'),
            (active, previous) => {
                if (previous && !active) apply(false);
                else if (!previous && active) apply(true);
            },
            { defer: true },
        ),
    );
}

/** Syncs every Monaco model with its servers and forwards saves, settings and file changes. */
export function installLifecycle(): void {
    for (const model of monaco.editor.getModels()) trackModel(model);
    monaco.editor.onDidCreateModel(trackModel);
    bus.fileSaved.on(({ path, content }) => {
        const model = monaco.editor.getModel(monaco.Uri.file(path));
        if (model) for (const client of clientList()) client.didSave(model, content);
    });
    on<{ changes: { path: string; kind: string }[] }>('fs.changed', ({ changes }) => forwardFileChanges(changes));
    // The core outlives a reloaded or closed window, so the window takes its servers down with it.
    // The desktop close handler waits for the session to stop, and pagehide covers browser tabs.
    onWillCloseWindow(stopWindowSession);
    window.addEventListener('pagehide', () => {
        for (const client of clientList()) client.kill();
    });
    createRoot(() => {
        handOffTypeScript();
        createEffect(
            onSignal(
                () => setting<boolean>('lsp.enabled'),
                (enabled, previous) => {
                    if (previous === undefined || enabled === previous) return;
                    if (enabled) for (const model of monaco.editor.getModels()) attachModel(model);
                    else void stopAll();
                },
            ),
        );
    });
    bus.configChanged.on(() => {
        for (const client of clientList()) if (client.state() === 'running') client.didChangeConfiguration();
    });
}
