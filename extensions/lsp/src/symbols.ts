import * as monaco from 'monaco-editor';
import { openFile, openUri } from '@/editor/editors';
import { type ExtensionSymbol, extensionWorkspaceSymbols, hasExtensionWorkspaceSymbols } from '@/extensions/host/main/languages-symbols';
import { pathFromUri, relative, tildify } from '@/lib/paths';
import { appInfo } from '@/lib/platform';
import { filterItems, type QuickPickItem, registerQuickAccess } from '@/workbench/quickinput';
import { workspaceRoot } from '@/workspace';
import { LspError } from './connection';
import { symbolIcon } from './convert';
import { clientList } from './manager';
import type * as lsp from './protocol';

interface SymbolItem extends QuickPickItem {
    location: lsp.Location | { uri: string };
    /** Symbols of extension providers, whose range may need `resolveWorkspaceSymbol` first. */
    extension?: ExtensionSymbol;
}

const MAX_RESULTS = 200;

function shownPath(uri: string): string {
    if (!uri.startsWith('file:')) return uri;
    const path = pathFromUri(uri);
    const root = workspaceRoot();
    return (root && relative(root, path)) || tildify(path, appInfo().home);
}

async function serverSymbols(query: string): Promise<SymbolItem[]> {
    const clients = clientList().filter((c) => c.provider('workspaceSymbolProvider', 'workspace/symbol') !== undefined);
    const results = await Promise.all(
        clients.map((client) =>
            client.request<lsp.SymbolInformation[] | null>('workspace/symbol', { query }).catch((err: unknown) => {
                if (!(err instanceof LspError && err.cancelled)) client.log(`[Error] workspace/symbol failed: ${err instanceof Error ? err.message : String(err)}`);
                return null;
            }),
        ),
    );
    return results.flatMap((list) =>
        (list ?? []).map((symbol) => {
            const shown = shownPath(symbol.location.uri);
            return { label: symbol.name, description: symbol.containerName ? `${symbol.containerName}  ${shown}` : shown, icon: symbolIcon(symbol.kind), location: symbol.location };
        }),
    );
}

async function extensionSymbols(query: string): Promise<SymbolItem[]> {
    return (await extensionWorkspaceSymbols(query)).map((symbol) => {
        const shown = shownPath(symbol.uri);
        // Extension kinds are VS Code's, which count from zero where LSP counts from one.
        return { label: symbol.name, description: symbol.containerName ? `${symbol.containerName}  ${shown}` : shown, icon: symbolIcon(symbol.kind + 1), location: { uri: symbol.uri }, extension: symbol };
    });
}

async function querySymbols(query: string): Promise<SymbolItem[]> {
    const [servers, extensions] = await Promise.all([serverSymbols(query), extensionSymbols(query)]);
    return filterItems([...servers, ...extensions], query).slice(0, MAX_RESULTS);
}

async function openSymbol(item: SymbolItem): Promise<void> {
    if (item.extension) {
        const symbol = item.extension.range ? item.extension : await item.extension.resolve();
        const range = symbol.range;
        await openUri(monaco.Uri.parse(symbol.uri), { selection: range ? { line: range.startLineNumber, column: range.startColumn } : undefined });
        return;
    }
    const location = item.location;
    const start = 'range' in location ? location.range.start : undefined;
    await openFile(pathFromUri(location.uri), { selection: start ? { line: start.line + 1, column: start.character + 1 } : undefined });
}

export function registerWorkspaceSymbols(): void {
    registerQuickAccess({
        prefix: '#',
        placeholder: 'Type the name of a symbol to open',
        help: 'Go to Symbol in Workspace',
        provide: async (query) => {
            if (clientList().every((c) => c.state() !== 'running') && !hasExtensionWorkspaceSymbols()) return [{ label: 'No language server is running. Open a file to start one.', icon: 'info' }];
            if (!query.trim()) return [{ label: 'Type to search for symbols in the workspace', icon: 'symbol-class' }];
            const items = await querySymbols(query.trim());
            return items.length > 0 ? items : [{ label: 'No matching workspace symbols', icon: 'info' }];
        },
        accept: (item) => {
            if ('location' in item) void openSymbol(item as SymbolItem);
        },
    });
}
