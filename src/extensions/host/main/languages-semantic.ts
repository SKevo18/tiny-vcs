import * as monaco from 'monaco-editor';
import type { RangeDto } from '../dto';
import type { SemanticTokensDto } from '../runtime/languages-semantic';
import { getExtension } from '../../registry';
import { toRangeDto } from './documents';
import { ask, type Registrar } from './provider-utils';
import { providerChanged } from './languages-events';
import { NO_CONTRIBUTIONS, type SemanticContributions, scopedLegend } from './languages-convert';

interface ContributedType {
    id?: string;
    superType?: string;
}

interface ContributedScopes {
    language?: string;
    scopes?: Record<string, string[]>;
}

/** Collects `semanticTokenTypes` and `semanticTokenScopes` of the registering extension, scopes of its languages first. */
export function extensionContributions(extensionId: string | undefined, languages: readonly string[]): SemanticContributions {
    const contributes = extensionId ? getExtension(extensionId)?.manifest.contributes : undefined;
    if (!contributes) return NO_CONTRIBUTIONS;
    const superTypes = new Map<string, string>();
    for (const type of (contributes.semanticTokenTypes as ContributedType[] | undefined) ?? []) if (type.id && type.superType) superTypes.set(type.id, type.superType);
    const scopes = new Map<string, string>();
    const entries = ((contributes.semanticTokenScopes as ContributedScopes[] | undefined) ?? []).toSorted((a, b) => Number(Boolean(b.language)) - Number(Boolean(a.language)));
    for (const entry of entries) {
        if (entry.language && !languages.includes(entry.language)) continue;
        for (const [selector, list] of Object.entries(entry.scopes ?? {})) {
            if (!selector.includes('.') && !selector.includes(':') && list[0] && !scopes.has(selector)) scopes.set(selector, list[0]);
        }
    }
    return { superTypes, scopes };
}

interface SemanticMetadata {
    extensionId?: string;
    legend?: { tokenTypes: string[]; tokenModifiers: string[] };
}

function selectorLanguages(selector: monaco.languages.LanguageSelector): string[] {
    const list = Array.isArray(selector) ? selector : [selector];
    return list.flatMap((filter: string | monaco.languages.LanguageFilter) => (typeof filter === 'string' ? [filter] : filter.language ? [filter.language] : []));
}

function legendOf(selector: monaco.languages.LanguageSelector, metadata: Record<string, unknown> | null): monaco.languages.SemanticTokensLegend {
    const meta = (metadata ?? {}) as SemanticMetadata;
    return scopedLegend(meta.legend ?? { tokenTypes: [], tokenModifiers: [] }, extensionContributions(meta.extensionId, selectorLanguages(selector)));
}

export const documentSemanticTokens: Registrar = (c, h, s, m) => {
    const legend = legendOf(s, m);
    return monaco.languages.registerDocumentSemanticTokensProvider(s, {
        onDidChange: providerChanged(c, h),
        getLegend: () => legend,
        async provideDocumentSemanticTokens(model, lastResultId, token) {
            const result = await ask<SemanticTokensDto>(c, h, 'semanticTokens', model, token, lastResultId);
            if (!result) return null;
            if ('edits' in result) return { resultId: result.resultId, edits: result.edits.map((e) => ({ start: e.start, deleteCount: e.deleteCount, data: e.data ? Uint32Array.from(e.data) : undefined })) };
            return { resultId: result.resultId, data: Uint32Array.from(result.data) };
        },
        releaseDocumentSemanticTokens: () => undefined,
    });
};

export const rangeSemanticTokens: Registrar = (c, h, s, m) => {
    const legend = legendOf(s, m);
    return monaco.languages.registerDocumentRangeSemanticTokensProvider(s, {
        getLegend: () => legend,
        async provideDocumentRangeSemanticTokens(model, range, token) {
            const result = await ask<{ data: number[] }>(c, h, 'rangeSemanticTokens', model, token, toRangeDto(range) satisfies RangeDto);
            return result ? { data: Uint32Array.from(result.data) } : null;
        },
    });
};
