import * as monaco from 'monaco-editor';
import { type HierarchyDirection, type HierarchyKind, type HierarchyNode, registerHierarchyProvider } from '../../../contrib/hierarchy';
import type { RangeDto } from '../dto';
import type { InlineCompletionItemDto, InlineCompletionsDto, InlineValueDto } from '../runtime/languages-features';
import type { HierarchyCallDto, HierarchyItemDto } from '../runtime/languages-hierarchy';
import type { HostConnection } from './connection';
import { toMonacoRange, toRangeDto } from './documents';
import { rangeFromDto, toHierarchyItem } from './languages-convert';
import { addEvaluatableExpressionProvider, addInlineValuesProvider } from './languages-debug';
import { callId } from './languages-events';
import { documentSemanticTokens, rangeSemanticTokens } from './languages-semantic';
import { registerWorkspaceSymbolProvider } from './languages-symbols';
import { ask, command, position, type Registrar } from './provider-utils';

function linkedEditing(c: HostConnection, h: number, s: monaco.languages.LanguageSelector): monaco.IDisposable {
    return monaco.languages.registerLinkedEditingRangeProvider(s, {
        async provideLinkedEditingRanges(model, at, token) {
            const result = await ask<{ ranges: RangeDto[]; wordPattern?: { source: string; flags: string } }>(c, h, 'linkedEditing', model, token, position(at));
            return result ? { ranges: result.ranges.map(toMonacoRange), wordPattern: result.wordPattern ? new RegExp(result.wordPattern.source, result.wordPattern.flags) : undefined } : undefined;
        },
    });
}

type InlineItem = monaco.languages.InlineCompletion & { index: number };
type InlineList = monaco.languages.InlineCompletions<InlineItem> & { cacheId: number };

function inlineItem(c: HostConnection, item: InlineCompletionItemDto): InlineItem {
    return { index: item.index, insertText: item.snippet ? { snippet: item.insertText } : item.insertText, range: item.range ? toMonacoRange(item.range) : undefined, command: command(c, item.command), completeBracketPairs: item.completeBracketPairs };
}

/** Ghost text from `registerInlineCompletionItemProvider`. Monaco shows it, and Tab or the accept commands insert it. */
function inlineCompletions(c: HostConnection, h: number, s: monaco.languages.LanguageSelector, m: Record<string, unknown> | null): monaco.IDisposable {
    const event = (list: InlineList, item: InlineItem | undefined, kind: string, detail?: object) => c.rpc.notify('$inlineCompletionEvent', list.cacheId, item?.index ?? -1, kind, detail);
    const provider: monaco.languages.InlineCompletionsProvider<InlineList> = {
        displayName: typeof m?.displayName === 'string' ? m.displayName : undefined,
        debounceDelayMs: typeof m?.debounceDelayMs === 'number' ? m.debounceDelayMs : undefined,
        groupId: typeof m?.groupId === 'string' ? m.groupId : undefined,
        yieldsToGroupIds: Array.isArray(m?.yieldTo) ? (m.yieldTo as string[]) : undefined,
        async provideInlineCompletions(model, at, context, token) {
            const info = context.selectedSuggestionInfo;
            const ctx = { triggerKind: context.triggerKind === monaco.languages.InlineCompletionTriggerKind.Explicit ? 0 : 1, selectedCompletionInfo: info ? { range: toRangeDto(info.range), text: info.text } : undefined };
            const result = await ask<InlineCompletionsDto>(c, h, 'inlineCompletions', model, token, position(at), ctx);
            if (!result) return undefined;
            const commands = result.commands?.flatMap((dto) => {
                const converted = command(c, dto);
                return converted ? [{ command: converted }] : [];
            });
            return { cacheId: result.cacheId, items: result.items.map((item) => inlineItem(c, item)), commands };
        },
        handleItemDidShow: (list, item, updatedInsertText) => event(list, item, 'show', { text: updatedInsertText }),
        handlePartialAccept: (list, item, _accepted, info) => event(list, item, 'partialAccept', { length: info.acceptedLength, kind: info.kind }),
        handleEndOfLifetime: (list, item, reason) => event(list, item, 'end', { reason: reason.kind }),
        disposeInlineCompletions: (list) => event(list, undefined, 'dispose'),
    };
    return monaco.languages.registerInlineCompletionsProvider(s, provider);
}

/** A node whose children come from the extension host, by the session and id the host gave the item. */
function hierarchyNode(c: HostConnection, dto: HierarchyItemDto): HierarchyNode {
    return {
        item: toHierarchyItem(dto),
        children: async (direction: HierarchyDirection) => {
            const calls = (await c.rpc.request<HierarchyCallDto[] | null>('$hierarchyChildren', callId(), dto.session, dto.id, direction)) ?? [];
            return calls.map((call) => ({ node: hierarchyNode(c, call.item), ranges: call.fromRanges.map(rangeFromDto) }));
        },
    };
}

function hierarchy(kind: HierarchyKind): Registrar {
    return (c, h, s) => {
        const dispose = registerHierarchyProvider(kind, s, {
            async prepare(model, at) {
                const items = await c.rpc.request<HierarchyItemDto[] | null>('$prepareHierarchy', h, callId(), kind, model.uri.toString(), position(at));
                if (!items?.length) return undefined;
                return { nodes: items.map((item) => hierarchyNode(c, item)), dispose: () => c.rpc.notify('$releaseHierarchy', items[0].session) };
            },
        });
        return { dispose };
    };
}

export const FEATURE_REGISTRARS: Record<string, Registrar> = {
    semanticTokens: documentSemanticTokens,
    rangeSemanticTokens,
    linkedEditing: (c, h, s) => linkedEditing(c, h, s),
    inlineCompletions,
    callHierarchy: hierarchy('call'),
    typeHierarchy: hierarchy('type'),
    workspaceSymbol: (c, h) => registerWorkspaceSymbolProvider(c, h),
    evaluatableExpression: (c, h, s) => addEvaluatableExpressionProvider(s, (model, at, token) => ask<{ range: RangeDto; expression?: string }>(c, h, 'evaluatableExpression', model, token, position(at))),
    inlineValues: (c, h, s) => addInlineValuesProvider(s, (model, viewport, context, token) => ask<InlineValueDto[]>(c, h, 'inlineValues', model, token, toRangeDto(viewport), { frameId: context.frameId, stoppedLocation: toRangeDto(context.stoppedLocation) })),
};
