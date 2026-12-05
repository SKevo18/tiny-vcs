import { CancellationTokenNone, type CancellationToken, Disposable, type Event } from './events';
import { rpc } from './host';
import type { ThemeColor } from './types';
import { FileDecoration } from './ui-types';
import { Uri } from './uri';

export interface FileDecorationProvider {
    onDidChangeFileDecorations?: Event<undefined | Uri | Uri[]>;
    provideFileDecoration(uri: Uri, token: CancellationToken): FileDecoration | undefined | null | PromiseLike<FileDecoration | undefined | null>;
}

/** A decoration as the window draws it. `color` is a theme color id. */
export interface FileDecorationDto {
    badge?: string;
    tooltip?: string;
    color?: string;
    propagate?: boolean;
}

const providers = new Map<number, FileDecorationProvider>();
let nextHandle = 1;
let installed = false;

async function provide(provider: FileDecorationProvider, uri: string): Promise<FileDecorationDto | null> {
    try {
        const decoration = await provider.provideFileDecoration(Uri.parse(uri), CancellationTokenNone);
        if (!decoration) return null;
        FileDecoration.validate(decoration);
        const color = decoration.color as ThemeColor | undefined;
        return { badge: decoration.badge, tooltip: decoration.tooltip, color: color?.id, propagate: decoration.propagate };
    } catch (err) {
        // A provider that fails for one file must not hide the decorations of the others.
        console.warn(`file decoration for ${uri} failed`, err);
        return null;
    }
}

/** VS Code's `window.registerFileDecorationProvider`. The Explorer asks for the files it shows. */
export function registerFileDecorationProvider(provider: FileDecorationProvider): Disposable {
    if (!installed) {
        installed = true;
        rpc().handle('$provideFileDecorations', async (handle: number, uris: string[]) => {
            const target = providers.get(handle);
            return target ? Promise.all(uris.map((uri) => provide(target, uri))) : uris.map(() => null);
        });
    }
    const handle = nextHandle++;
    providers.set(handle, provider);
    rpc().notify('$registerFileDecorationProvider', handle);
    const changes = provider.onDidChangeFileDecorations?.((uris) => {
        const list = uris === undefined ? null : (Array.isArray(uris) ? uris : [uris]).map((uri) => uri.toString());
        rpc().notify('$fileDecorationsChanged', handle, list);
    });
    return new Disposable(() => {
        changes?.dispose();
        providers.delete(handle);
        rpc().notify('$unregisterFileDecorationProvider', handle);
    });
}
