import { CancellationTokenNone, type CancellationToken, Disposable, type Event } from './events';
import { rpc } from './host';
import { Uri } from './uri';

export interface TextDocumentContentProvider {
    onDidChange?: Event<Uri>;
    provideTextDocumentContent(uri: Uri, token: CancellationToken): string | undefined | null | PromiseLike<string | undefined | null>;
}

const providers = new Map<number, TextDocumentContentProvider>();
let nextHandle = 1;
let installed = false;

/** VS Code's `workspace.registerTextDocumentContentProvider`. The window asks for the text of the scheme's URIs it opens. */
export function registerTextDocumentContentProvider(scheme: string, provider: TextDocumentContentProvider): Disposable {
    if (scheme === 'file' || scheme === 'untitled') throw new Error(`scheme '${scheme}' already registered`);
    if (!installed) {
        installed = true;
        rpc().handle('$provideTextDocumentContent', async (handle: number, uri: string) => (await providers.get(handle)?.provideTextDocumentContent(Uri.parse(uri), CancellationTokenNone)) ?? null);
    }
    const handle = nextHandle++;
    providers.set(handle, provider);
    rpc().notify('$registerTextContentProvider', handle, scheme);
    const changes = provider.onDidChange?.((uri) => rpc().notify('$textContentChanged', handle, uri.toString()));
    return new Disposable(() => {
        changes?.dispose();
        providers.delete(handle);
        rpc().notify('$unregisterTextContentProvider', handle);
    });
}
