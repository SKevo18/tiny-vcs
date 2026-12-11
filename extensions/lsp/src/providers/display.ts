import * as monaco from 'monaco-editor';
import type { LanguageClient } from '../client';
import { fromPosition, fromRange, hoverContents, toDocumentation, toLocation, toMarkdown, toPosition, toRange, toTextEdit } from '../convert';
import { clientFor } from '../manager';
import type * as lsp from '../protocol';
import { ask, toMonacoCommand } from './shared';

export function registerHover(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerHoverProvider(languages, {
        async provideHover(model, position, token) {
            const result = await ask<lsp.Hover>(server, model, 'textDocument/hover', { position: fromPosition(position) }, token);
            if (!result) return undefined;
            const contents = hoverContents(result.contents);
            return contents.length > 0 ? { contents, range: result.range ? toRange(result.range) : undefined } : undefined;
        },
    });
}

function toSignatureHelp(help: lsp.SignatureHelp): monaco.languages.SignatureHelp {
    return {
        activeSignature: help.activeSignature ?? 0,
        activeParameter: help.activeParameter ?? help.signatures[help.activeSignature ?? 0]?.activeParameter ?? 0,
        signatures: help.signatures.map((s) => ({
            label: s.label,
            documentation: toDocumentation(s.documentation),
            activeParameter: s.activeParameter,
            parameters: (s.parameters ?? []).map((p) => ({ label: p.label, documentation: toDocumentation(p.documentation) })),
        })),
    };
}

export function registerSignatureHelp(server: string, languages: string[], options: lsp.ServerCapabilities['signatureHelpProvider']): monaco.IDisposable {
    return monaco.languages.registerSignatureHelpProvider(languages, {
        signatureHelpTriggerCharacters: options?.triggerCharacters,
        signatureHelpRetriggerCharacters: options?.retriggerCharacters,
        async provideSignatureHelp(model, position, token, context) {
            const params = { position: fromPosition(position), context: { triggerKind: context.triggerKind, triggerCharacter: context.triggerCharacter, isRetrigger: context.isRetrigger } };
            const result = await ask<lsp.SignatureHelp>(server, model, 'textDocument/signatureHelp', params, token);
            if (!result || result.signatures.length === 0) return undefined;
            return { value: toSignatureHelp(result), dispose() {} };
        },
    });
}

const FOLDING_KINDS: Record<string, monaco.languages.FoldingRangeKind> = {
    comment: monaco.languages.FoldingRangeKind.Comment,
    imports: monaco.languages.FoldingRangeKind.Imports,
    region: monaco.languages.FoldingRangeKind.Region,
};

export function registerFolding(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerFoldingRangeProvider(languages, {
        async provideFoldingRanges(model, _context, token) {
            const result = await ask<lsp.FoldingRange[]>(server, model, 'textDocument/foldingRange', {}, token);
            return result?.filter((r) => r.endLine > r.startLine).map((r) => ({ start: r.startLine + 1, end: r.endLine + 1, kind: r.kind ? FOLDING_KINDS[r.kind] : undefined }));
        },
    });
}

export function registerSelectionRanges(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerSelectionRangeProvider(languages, {
        async provideSelectionRanges(model, positions, token) {
            const result = await ask<lsp.SelectionRange[]>(server, model, 'textDocument/selectionRange', { positions: positions.map(fromPosition) }, token);
            return result?.map((chain) => {
                const ranges: monaco.languages.SelectionRange[] = [];
                for (let current: lsp.SelectionRange | undefined = chain; current; current = current.parent) ranges.push({ range: toRange(current.range) });
                return ranges;
            });
        },
    });
}

function toInlayHint(client: LanguageClient, hint: lsp.InlayHint): monaco.languages.InlayHint {
    const label =
        typeof hint.label === 'string'
            ? hint.label
            : hint.label.map((part) => ({
                  label: part.value,
                  tooltip: typeof part.tooltip === 'string' ? part.tooltip : toMarkdown(part.tooltip),
                  location: part.location ? toLocation(part.location) : undefined,
                  command: toMonacoCommand(client, part.command),
              }));
    return {
        label,
        position: toPosition(hint.position),
        kind: hint.kind,
        tooltip: typeof hint.tooltip === 'string' ? hint.tooltip : toMarkdown(hint.tooltip),
        paddingLeft: hint.paddingLeft,
        paddingRight: hint.paddingRight,
        textEdits: hint.textEdits?.map(toTextEdit),
    };
}

export function registerInlayHints(server: string, languages: string[], onRefresh: monaco.IEvent<void>): monaco.IDisposable {
    return monaco.languages.registerInlayHintsProvider(languages, {
        displayName: server,
        onDidChangeInlayHints: onRefresh,
        async provideInlayHints(model, range, token) {
            const client = clientFor(server, model);
            const result = await ask<lsp.InlayHint[]>(server, model, 'textDocument/inlayHint', { range: fromRange(range) }, token);
            if (!client || !result) return undefined;
            return { hints: result.map((hint) => toInlayHint(client, hint)), dispose() {} };
        },
    });
}
