import type { Disposable } from './events';
import { type DocumentSelector, registerProvider } from './languages';

interface LegendLike {
    tokenTypes: readonly string[];
    tokenModifiers?: readonly string[];
}

function legendDto(legend: LegendLike | undefined) {
    return { tokenTypes: [...(legend?.tokenTypes ?? [])], tokenModifiers: [...(legend?.tokenModifiers ?? [])] };
}

/** The `languages.register*` functions beyond the plain providers of `PROVIDERS` in `api.ts`. */
export function moreLanguageRegistrations(extensionId: string): Record<string, (...args: never[]) => Disposable> {
    const simple = (feature: string) => (selector: DocumentSelector, provider: object) => registerProvider(feature, selector, provider, { extensionId });
    return {
        registerDocumentSemanticTokensProvider: (selector: DocumentSelector, provider: object, legend: LegendLike) => registerProvider('semanticTokens', selector, provider, { extensionId, legend: legendDto(legend) }),
        registerDocumentRangeSemanticTokensProvider: (selector: DocumentSelector, provider: object, legend: LegendLike) => registerProvider('rangeSemanticTokens', selector, provider, { extensionId, legend: legendDto(legend) }),
        registerInlineCompletionItemProvider: (selector: DocumentSelector, provider: object, metadata?: { displayName?: string; debounceDelayMs?: number; groupId?: string; yieldTo?: string[] }) =>
            registerProvider('inlineCompletions', selector, provider, { extensionId, displayName: metadata?.displayName, debounceDelayMs: metadata?.debounceDelayMs, groupId: metadata?.groupId, yieldTo: metadata?.yieldTo }),
        registerLinkedEditingRangeProvider: simple('linkedEditing'),
        registerCallHierarchyProvider: simple('callHierarchy'),
        registerTypeHierarchyProvider: simple('typeHierarchy'),
        registerEvaluatableExpressionProvider: simple('evaluatableExpression'),
        registerInlineValuesProvider: simple('inlineValues'),
        registerWorkspaceSymbolProvider: (provider: object) => registerProvider('workspaceSymbol', '*', provider, { extensionId }),
    };
}
