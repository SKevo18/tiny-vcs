import * as monaco from 'monaco-editor';
import { scopedLegend } from '@/extensions/host/main/languages-convert';
import type { LanguageClient } from '../client';
import { fromRange, toRange, toTextEdit } from '../convert';
import { clientFor } from '../manager';
import type * as lsp from '../protocol';
import { ask, toMonacoCommand } from './shared';

export function registerSemanticTokens(server: string, languages: string[], options: lsp.ServerCapabilities['semanticTokensProvider'], onRefresh: monaco.IEvent<void>): monaco.IDisposable {
    const legend = scopedLegend(options?.legend ?? { tokenTypes: [], tokenModifiers: [] });
    const delta = typeof options?.full === 'object' && options.full.delta;
    return monaco.languages.registerDocumentSemanticTokensProvider(languages, {
        onDidChange: onRefresh,
        getLegend: () => legend,
        async provideDocumentSemanticTokens(model, lastResultId, token) {
            if (delta && lastResultId) {
                const result = await ask<lsp.SemanticTokens | lsp.SemanticTokensDelta>(server, model, 'textDocument/semanticTokens/full/delta', { previousResultId: lastResultId }, token);
                if (!result) return null;
                if ('edits' in result) return { resultId: result.resultId, edits: result.edits.map((e) => ({ start: e.start, deleteCount: e.deleteCount, data: e.data ? Uint32Array.from(e.data) : undefined })) };
                return { resultId: result.resultId, data: Uint32Array.from(result.data) };
            }
            const result = await ask<lsp.SemanticTokens>(server, model, 'textDocument/semanticTokens/full', {}, token);
            return result ? { resultId: result.resultId, data: Uint32Array.from(result.data) } : null;
        },
        releaseDocumentSemanticTokens() {},
    });
}

const lensOrigins = new WeakMap<monaco.languages.CodeLens, { client: LanguageClient; lens: lsp.CodeLens }>();

export function registerCodeLens(server: string, languages: string[], options: lsp.ServerCapabilities['codeLensProvider'], onRefresh: monaco.IEvent<void>): monaco.IDisposable {
    const provider: monaco.languages.CodeLensProvider = {
        onDidChange: (listener) => onRefresh(() => listener(provider)),
        async provideCodeLenses(model, token) {
            const client = clientFor(server, model);
            const result = await ask<lsp.CodeLens[]>(server, model, 'textDocument/codeLens', {}, token);
            if (!client || !result) return undefined;
            const lenses = result.map((lens) => {
                const converted: monaco.languages.CodeLens = { range: toRange(lens.range), command: toMonacoCommand(client, lens.command) };
                lensOrigins.set(converted, { client, lens });
                return converted;
            });
            return { lenses, dispose() {} };
        },
        resolveCodeLens: options?.resolveProvider
            ? async (_model, lens, token) => {
                  const origin = lensOrigins.get(lens);
                  if (!origin || lens.command) return lens;
                  const resolved = await origin.client.request<lsp.CodeLens>('codeLens/resolve', origin.lens, token).catch(() => undefined);
                  return resolved ? { ...lens, command: toMonacoCommand(origin.client, resolved.command) } : lens;
              }
            : undefined,
    };
    return monaco.languages.registerCodeLensProvider(languages, provider);
}

export function registerLinks(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerLinkProvider(languages, {
        async provideLinks(model, token) {
            const result = await ask<lsp.DocumentLink[]>(server, model, 'textDocument/documentLink', {}, token);
            return result ? { links: result.map((link) => ({ range: toRange(link.range), url: link.target, tooltip: link.tooltip })) } : undefined;
        },
    });
}

export function registerColors(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerColorProvider(languages, {
        async provideDocumentColors(model, token) {
            const result = await ask<lsp.ColorInformation[]>(server, model, 'textDocument/documentColor', {}, token);
            return result?.map((c) => ({ range: toRange(c.range), color: c.color }));
        },
        async provideColorPresentations(model, info, token) {
            const result = await ask<lsp.ColorPresentation[]>(server, model, 'textDocument/colorPresentation', { color: info.color, range: fromRange(info.range) }, token);
            return result?.map((p) => ({ label: p.label, textEdit: p.textEdit ? toTextEdit(p.textEdit) : undefined, additionalTextEdits: p.additionalTextEdits?.map(toTextEdit) }));
        },
    });
}
