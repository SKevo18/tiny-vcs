import type { CommandDto, PositionDto, RangeDto } from '../dto';
import { type Command, fromCommand } from './commands';
import { fromRange, snippetOrText, toPosition, toRange } from './convert';
import type { TextDocument } from './documents';
import type { CancellationToken } from './events';
import type { InlineCompletionItem, InlineCompletionList, LinkedEditingRanges } from './language-types';
import { type SemanticTokensResult, semanticTokensUpdate } from './languages-semantic';
import { call, type Provider } from './providers';
import { Range } from './types';

type Args = unknown[];
type Handler = (provider: Provider, document: TextDocument, args: Args, token: CancellationToken) => Promise<unknown>;

interface PreviousTokens {
    id: string;
    providerResultId?: string;
    data: Uint32Array;
}

/** The last semantic tokens each provider sent for each document, so the next result can go as edits. */
const previousTokens = new Map<string, WeakMap<Provider, PreviousTokens>>();
let nextTokensId = 1;

export function forgetSemanticTokens(uri: string): void {
    previousTokens.delete(uri);
}

async function documentSemanticTokens(provider: Provider, document: TextDocument, [lastResultId]: Args, token: CancellationToken) {
    const uri = document.uri.toString();
    let byProvider = previousTokens.get(uri);
    if (!byProvider) previousTokens.set(uri, (byProvider = new WeakMap()));
    const cached = byProvider.get(provider);
    const known = cached && cached.id === lastResultId ? cached : undefined;
    const useEdits = known?.providerResultId !== undefined && typeof provider.provideDocumentSemanticTokensEdits === 'function';
    const result = (useEdits ? await call(provider, 'provideDocumentSemanticTokensEdits', document, known?.providerResultId, token) : await call(provider, 'provideDocumentSemanticTokens', document, token)) as SemanticTokensResult | undefined | null;
    if (!result || token.isCancellationRequested) return null;
    const id = String(nextTokensId++);
    const update = semanticTokensUpdate(known?.data, result, id);
    if (!update) {
        byProvider.delete(provider);
        return null;
    }
    byProvider.set(provider, { id, providerResultId: result.resultId, data: update.data });
    return update.dto;
}

async function rangeSemanticTokens(provider: Provider, document: TextDocument, [range]: Args, token: CancellationToken) {
    const result = (await call(provider, 'provideDocumentRangeSemanticTokens', document, toRange(range as RangeDto), token)) as { data: Uint32Array } | undefined | null;
    return result ? { data: Array.from(result.data) } : null;
}

async function linkedEditing(provider: Provider, document: TextDocument, [position]: Args, token: CancellationToken) {
    const result = (await call(provider, 'provideLinkedEditingRanges', document, toPosition(position as PositionDto), token)) as LinkedEditingRanges | undefined | null;
    if (!result) return null;
    return { ranges: result.ranges.map(fromRange), wordPattern: result.wordPattern ? { source: result.wordPattern.source, flags: result.wordPattern.flags } : undefined };
}

export interface InlineCompletionItemDto {
    index: number;
    insertText: string;
    snippet: boolean;
    range?: RangeDto;
    command?: CommandDto;
    completeBracketPairs?: boolean;
}

export interface InlineCompletionsDto {
    cacheId: number;
    items: InlineCompletionItemDto[];
    commands?: CommandDto[];
}

interface InlineCompletionContextDto {
    triggerKind: number;
    selectedCompletionInfo?: { range: RangeDto; text: string };
}

/** Items of the inline completion lists the window still shows, for the accept and show callbacks. */
const inlineLists = new Map<number, { provider: Provider; items: InlineCompletionItem[] }>();
let nextInlineList = 1;

export function fromInlineCompletionItem(item: InlineCompletionItem, index: number): InlineCompletionItemDto {
    const insert = snippetOrText(item.insertText);
    return { index, insertText: insert.text ?? '', snippet: insert.snippet, range: item.range instanceof Range ? fromRange(item.range) : undefined, command: fromCommand(item.command as Command | undefined), completeBracketPairs: item.completeBracketPairs };
}

async function inlineCompletions(provider: Provider, document: TextDocument, [position, context]: Args, token: CancellationToken): Promise<InlineCompletionsDto | null> {
    const ctx = context as InlineCompletionContextDto;
    const selected = ctx.selectedCompletionInfo ? { range: toRange(ctx.selectedCompletionInfo.range), text: ctx.selectedCompletionInfo.text } : undefined;
    const result = (await call(provider, 'provideInlineCompletionItems', document, toPosition(position as PositionDto), { triggerKind: ctx.triggerKind, selectedCompletionInfo: selected, requestUuid: crypto.randomUUID() }, token)) as InlineCompletionItem[] | InlineCompletionList | undefined | null;
    if (!result) return null;
    const items = Array.isArray(result) ? result : result.items;
    const cacheId = nextInlineList++;
    inlineLists.set(cacheId, { provider, items });
    for (const key of inlineLists.keys()) if (key <= cacheId - 20) inlineLists.delete(key);
    const commands = !Array.isArray(result) ? result.commands?.map((c) => fromCommand(c)).filter((c): c is CommandDto => c !== undefined) : undefined;
    return { cacheId, items: items.map(fromInlineCompletionItem), commands };
}

/** Forwards what the user did with an inline completion to the provider callbacks VS Code calls. */
export function inlineCompletionEvent(cacheId: number, index: number, event: 'show' | 'partialAccept' | 'end' | 'dispose', detail?: { text?: string; length?: number; kind?: number; reason?: number }): void {
    const list = inlineLists.get(cacheId);
    if (!list) return;
    if (event === 'dispose') {
        inlineLists.delete(cacheId);
        return;
    }
    const item = list.items[index];
    if (!item) return;
    if (event === 'show') void call(list.provider, 'handleDidShowCompletionItem', item, detail?.text ?? '');
    else if (event === 'partialAccept') void call(list.provider, 'handleDidPartiallyAcceptCompletionItem', item, { kind: detail?.kind ?? 0, acceptedLength: detail?.length ?? 0 });
    else void call(list.provider, 'handleEndOfLifetime', item, { kind: detail?.reason ?? 0 });
}

async function evaluatableExpression(provider: Provider, document: TextDocument, [position]: Args, token: CancellationToken) {
    const result = (await call(provider, 'provideEvaluatableExpression', document, toPosition(position as PositionDto), token)) as { range: Range; expression?: string } | undefined | null;
    return result ? { range: fromRange(result.range), expression: result.expression } : null;
}

export type InlineValueDto = { kind: 'text'; range: RangeDto; text: string } | { kind: 'variable'; range: RangeDto; variableName?: string; caseSensitiveLookup: boolean } | { kind: 'expression'; range: RangeDto; expression?: string };

/** Tells the three inline value classes apart by their fields, which also covers plain objects. */
export function fromInlineValue(value: { range: Range; text?: string; variableName?: string; caseSensitiveLookup?: boolean; expression?: string }): InlineValueDto {
    const range = fromRange(value.range);
    if (typeof value.text === 'string') return { kind: 'text', range, text: value.text };
    if ('caseSensitiveLookup' in value || 'variableName' in value) return { kind: 'variable', range, variableName: value.variableName, caseSensitiveLookup: value.caseSensitiveLookup ?? true };
    return { kind: 'expression', range, expression: value.expression };
}

async function inlineValues(provider: Provider, document: TextDocument, [viewport, context]: Args, token: CancellationToken) {
    const ctx = context as { frameId: number; stoppedLocation: RangeDto };
    const result = (await call(provider, 'provideInlineValues', document, toRange(viewport as RangeDto), { frameId: ctx.frameId, stoppedLocation: toRange(ctx.stoppedLocation) }, token)) as Parameters<typeof fromInlineValue>[0][] | undefined | null;
    return (result ?? []).map(fromInlineValue);
}

export const FEATURE_HANDLERS: Record<string, Handler> = {
    semanticTokens: documentSemanticTokens,
    rangeSemanticTokens,
    linkedEditing,
    inlineCompletions,
    evaluatableExpression,
    inlineValues,
};
