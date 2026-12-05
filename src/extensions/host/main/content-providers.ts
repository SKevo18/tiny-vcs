import * as monaco from 'monaco-editor';
import { languageForPath } from '../../../editor/languages';
import { registerVirtualScheme } from '../../../editor/virtualDocuments';
import type { HostConnection } from './connection';
import { appendHostLog } from './log';

/** An extension's `TextDocumentContentProvider`, known by its host and handle. */
interface Provider {
    connection: HostConnection;
    handle: number;
    unregister: () => void;
}

const providers: Provider[] = [];

function resolver(provider: Provider) {
    return async (uri: monaco.Uri): Promise<monaco.editor.ITextModel> => {
        const text = await provider.connection.rpc.request<string | null>('$provideTextDocumentContent', provider.handle, uri.toString());
        if (text === null) throw new Error(`The content provider for '${uri.scheme}' has no text for ${uri.toString()}.`);
        return monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, languageForPath(uri.path), uri);
    };
}

/** Replaces only the changed middle of the text, so the cursor and scroll position survive a refresh. */
function replaceText(model: monaco.editor.ITextModel, text: string) {
    const old = model.getValue();
    if (old === text) return;
    const shorter = Math.min(old.length, text.length);
    let start = 0;
    while (start < shorter && old.charCodeAt(start) === text.charCodeAt(start)) start += 1;
    let end = 0;
    while (end < shorter - start && old.charCodeAt(old.length - 1 - end) === text.charCodeAt(text.length - 1 - end)) end += 1;
    const range = monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(old.length - end));
    model.applyEdits([{ range, text: text.slice(start, text.length - end) }]);
}

/** Reads an open document again after its provider fired `onDidChange`. Documents nobody opened are left alone. */
async function refresh(provider: Provider, uri: string) {
    const parsed = monaco.Uri.parse(uri);
    if (!monaco.editor.getModel(parsed)) return;
    try {
        const text = await provider.connection.rpc.request<string | null>('$provideTextDocumentContent', provider.handle, uri);
        const model = monaco.editor.getModel(parsed);
        if (text !== null && model && !model.isDisposed()) replaceText(model, text);
    } catch (err) {
        // The tab keeps its last text, and the provider's next change tries again.
        appendHostLog(`[${provider.connection.name}] cannot refresh ${uri}: ${String(err)}`);
    }
}

function remove(provider: Provider) {
    providers.splice(providers.indexOf(provider), 1);
    provider.unregister();
}

/** Serves the schemes of `workspace.registerTextDocumentContentProvider` to editor tabs, diffs and `openTextDocument`. */
export function installContentProviders(connection: HostConnection): void {
    const find = (handle: number) => providers.find((p) => p.connection === connection && p.handle === handle);
    connection.rpc.handle('$registerTextContentProvider', (handle: number, scheme: string) => {
        const provider: Provider = { connection, handle, unregister: () => undefined };
        provider.unregister = registerVirtualScheme(scheme, resolver(provider));
        providers.push(provider);
    });
    connection.rpc.handle('$unregisterTextContentProvider', (handle: number) => {
        const provider = find(handle);
        if (provider) remove(provider);
    });
    connection.rpc.handle('$textContentChanged', (handle: number, uri: string) => {
        const provider = find(handle);
        if (provider) void refresh(provider, uri);
    });
    connection.onDispose(() => {
        for (const provider of providers.filter((p) => p.connection === connection)) remove(provider);
    });
}
