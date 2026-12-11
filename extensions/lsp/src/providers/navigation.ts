import * as monaco from 'monaco-editor';
import { fromPosition, isDocumentSymbols, symbolsToTree, toDocumentSymbol, toLocations, toRange } from '../convert';
import type * as lsp from '../protocol';
import { ask, preload } from './shared';

type LocationResult = lsp.Location | lsp.Location[] | lsp.LocationLink[];

async function locations(server: string, method: string, model: monaco.editor.ITextModel, position: monaco.Position, token: monaco.CancellationToken, extra: object = {}) {
    const result = await ask<LocationResult>(server, model, method, { position: fromPosition(position), ...extra }, token);
    const links = toLocations(result ?? null);
    await preload(links.map((l) => l.uri));
    return links;
}

export function registerDefinition(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerDefinitionProvider(languages, { provideDefinition: (model, position, token) => locations(server, 'textDocument/definition', model, position, token) });
}

export function registerDeclaration(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerDeclarationProvider(languages, { provideDeclaration: (model, position, token) => locations(server, 'textDocument/declaration', model, position, token) });
}

export function registerTypeDefinition(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerTypeDefinitionProvider(languages, { provideTypeDefinition: (model, position, token) => locations(server, 'textDocument/typeDefinition', model, position, token) });
}

export function registerImplementation(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerImplementationProvider(languages, { provideImplementation: (model, position, token) => locations(server, 'textDocument/implementation', model, position, token) });
}

export function registerReferences(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerReferenceProvider(languages, {
        provideReferences: (model, position, context, token) => locations(server, 'textDocument/references', model, position, token, { context: { includeDeclaration: context.includeDeclaration } }),
    });
}

export function registerDocumentHighlight(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerDocumentHighlightProvider(languages, {
        async provideDocumentHighlights(model, position, token) {
            const result = await ask<{ range: lsp.Range; kind?: number }[]>(server, model, 'textDocument/documentHighlight', { position: fromPosition(position) }, token);
            return result?.map((h) => ({ range: toRange(h.range), kind: (h.kind ?? 1) - 1 }));
        },
    });
}

/** Document symbols of a model as an LSP tree, for the outline and breadcrumbs. */
export async function documentSymbols(server: string, model: monaco.editor.ITextModel, token?: monaco.CancellationToken): Promise<lsp.DocumentSymbol[] | undefined> {
    const result = await ask<lsp.DocumentSymbol[] | lsp.SymbolInformation[]>(server, model, 'textDocument/documentSymbol', {}, token);
    if (!result) return undefined;
    return isDocumentSymbols(result) ? result : symbolsToTree(result);
}

export function registerDocumentSymbols(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerDocumentSymbolProvider(languages, {
        displayName: server,
        async provideDocumentSymbols(model, token) {
            return (await documentSymbols(server, model, token))?.map(toDocumentSymbol);
        },
    });
}

export function registerLinkedEditing(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerLinkedEditingRangeProvider(languages, {
        async provideLinkedEditingRanges(model, position, token) {
            const result = await ask<{ ranges: lsp.Range[]; wordPattern?: string }>(server, model, 'textDocument/linkedEditingRange', { position: fromPosition(position) }, token);
            if (!result) return undefined;
            return { ranges: result.ranges.map(toRange), wordPattern: result.wordPattern ? new RegExp(result.wordPattern) : undefined };
        },
    });
}
