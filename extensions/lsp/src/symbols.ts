import { openFile } from '@/editor/editors';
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
}

const MAX_RESULTS = 200;

async function querySymbols(query: string): Promise<SymbolItem[]> {
    const clients = clientList().filter((c) => c.provider('workspaceSymbolProvider', 'workspace/symbol') !== undefined);
    const results = await Promise.all(
        clients.map((client) =>
            client.request<lsp.SymbolInformation[] | null>('workspace/symbol', { query }).catch((err: unknown) => {
                if (!(err instanceof LspError && err.cancelled)) client.log(`[Error] workspace/symbol failed: ${err instanceof Error ? err.message : String(err)}`);
                return null;
            }),
        ),
    );
    const root = workspaceRoot();
    const items = results.flatMap((list) =>
        (list ?? []).map((symbol) => {
            const path = pathFromUri(symbol.location.uri);
            const shown = (root && relative(root, path)) || tildify(path, appInfo().home);
            return { label: symbol.name, description: symbol.containerName ? `${symbol.containerName}  ${shown}` : shown, icon: symbolIcon(symbol.kind), location: symbol.location };
        }),
    );
    return filterItems(items, query).slice(0, MAX_RESULTS);
}

export function registerWorkspaceSymbols(): void {
    registerQuickAccess({
        prefix: '#',
        placeholder: 'Type the name of a symbol to open',
        help: 'Go to Symbol in Workspace',
        provide: async (query) => {
            if (clientList().every((c) => c.state() !== 'running')) return [{ label: 'No language server is running. Open a file to start one.', icon: 'info' }];
            if (!query.trim()) return [{ label: 'Type to search for symbols in the workspace', icon: 'symbol-class' }];
            const items = await querySymbols(query.trim());
            return items.length > 0 ? items : [{ label: 'No matching workspace symbols', icon: 'info' }];
        },
        accept: (item) => {
            if (!('location' in item)) return;
            const location = (item as SymbolItem).location;
            const start = 'range' in location ? location.range.start : undefined;
            void openFile(pathFromUri(location.uri), { selection: start ? { line: start.line + 1, column: start.character + 1 } : undefined });
        },
    });
}
