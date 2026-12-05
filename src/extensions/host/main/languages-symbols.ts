import type * as monaco from 'monaco-editor';
import type { WorkspaceSymbolDto } from '../runtime/languages-hierarchy';
import type { HostConnection } from './connection';
import { rangeFromDto } from './languages-convert';
import { callId } from './languages-events';
import { resolveCached } from './provider-utils';

/** A workspace symbol from an extension. `kind` is a VS Code `SymbolKind`, the LSP kind minus one. */
export interface ExtensionSymbol {
    name: string;
    kind: number;
    containerName?: string;
    uri: string;
    range?: monaco.IRange;
    /** Fills in a missing range through `resolveWorkspaceSymbol`. */
    resolve(): Promise<ExtensionSymbol>;
}

type Source = (query: string) => Promise<ExtensionSymbol[]>;

const sources = new Set<Source>();

function toSymbol(connection: HostConnection, handle: number, dto: WorkspaceSymbolDto): ExtensionSymbol {
    const symbol: ExtensionSymbol = {
        name: dto.name,
        kind: dto.kind,
        containerName: dto.containerName,
        uri: dto.uri,
        range: dto.range ? rangeFromDto(dto.range) : undefined,
        resolve: async () => {
            const resolved = await resolveCached<WorkspaceSymbolDto>(connection, handle, 'workspaceSymbol', dto.cacheId, dto.index);
            return resolved ? toSymbol(connection, handle, resolved) : symbol;
        },
    };
    return symbol;
}

export function registerWorkspaceSymbolProvider(connection: HostConnection, handle: number): monaco.IDisposable {
    const source: Source = async (query) => {
        try {
            const list = await connection.rpc.request<WorkspaceSymbolDto[] | null>('$workspaceSymbols', handle, callId(), query);
            return (list ?? []).map((dto) => toSymbol(connection, handle, dto));
        } catch (err) {
            // One failing extension should leave the language server results in the picker.
            console.warn('extension workspace symbol provider failed', err);
            return [];
        }
    };
    sources.add(source);
    return { dispose: () => sources.delete(source) };
}

export function hasExtensionWorkspaceSymbols(): boolean {
    return sources.size > 0;
}

/** Asks every extension workspace symbol provider, for the `#` picker. */
export async function extensionWorkspaceSymbols(query: string): Promise<ExtensionSymbol[]> {
    return (await Promise.all([...sources].map((source) => source(query)))).flat();
}
