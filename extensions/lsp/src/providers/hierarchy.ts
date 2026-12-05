import type * as monaco from 'monaco-editor';
import { type HierarchyDirection, type HierarchyKind, type HierarchyNode, registerHierarchyProvider } from '@/contrib/hierarchy';
import type { LanguageClient } from '../client';
import { fromPosition, toRange, toSymbolKind } from '../convert';
import { clientFor } from '../manager';
import type * as lsp from '../protocol';
import { ask } from './shared';

interface HierarchyItem {
    name: string;
    kind: number;
    tags?: number[];
    detail?: string;
    uri: string;
    range: lsp.Range;
    selectionRange: lsp.Range;
    data?: unknown;
}

const CHILDREN: Record<HierarchyDirection, string> = { incoming: 'callHierarchy/incomingCalls', outgoing: 'callHierarchy/outgoingCalls', supertypes: 'typeHierarchy/supertypes', subtypes: 'typeHierarchy/subtypes' };

function node(client: LanguageClient, item: HierarchyItem): HierarchyNode {
    return {
        item: { name: item.name, kind: toSymbolKind(item.kind), detail: item.detail, uri: item.uri, range: toRange(item.range), selectionRange: toRange(item.selectionRange), tags: item.tags },
        async children(direction) {
            const result = (await client.request<unknown[] | null>(CHILDREN[direction], { item })) ?? [];
            if (direction === 'supertypes' || direction === 'subtypes') return (result as HierarchyItem[]).map((child) => ({ node: node(client, child), ranges: [] }));
            return (result as { from?: HierarchyItem; to?: HierarchyItem; fromRanges: lsp.Range[] }[]).map((call) => ({ node: node(client, (call.from ?? call.to) as HierarchyItem), ranges: call.fromRanges.map(toRange) }));
        },
    };
}

function register(kind: HierarchyKind, method: string) {
    return (server: string, languages: string[]): monaco.IDisposable => {
        const dispose = registerHierarchyProvider(kind, languages, {
            async prepare(model, position) {
                const client = clientFor(server, model);
                const items = await ask<HierarchyItem[]>(server, model, method, { position: fromPosition(position) });
                return client && items?.length ? { nodes: items.map((item) => node(client, item)) } : undefined;
            },
        });
        return { dispose };
    };
}

export const registerCallHierarchy = register('call', 'textDocument/prepareCallHierarchy');
export const registerTypeHierarchy = register('type', 'textDocument/prepareTypeHierarchy');
