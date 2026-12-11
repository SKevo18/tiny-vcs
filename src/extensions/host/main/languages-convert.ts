import type * as monaco from 'monaco-editor';
import { globToRegExp } from '../../../lib/glob';
import type { RangeDto } from '../dto';
import type { HierarchyItem } from '../../../contrib/hierarchy/registry';
import type { HierarchyItemDto } from '../runtime/languages-hierarchy';

/** A zero based range as Monaco's one based range, without loading Monaco. */
export function rangeFromDto(range: RangeDto): monaco.IRange {
    return { startLineNumber: range.start.line + 1, startColumn: range.start.character + 1, endLineNumber: range.end.line + 1, endColumn: range.end.character + 1 };
}

/** The window's view of a hierarchy item. The session and id stay with the node that asks for its children. */
export function toHierarchyItem(dto: HierarchyItemDto): HierarchyItem {
    return { name: dto.name, kind: dto.kind, detail: dto.detail, uri: dto.uri, range: rangeFromDto(dto.range), selectionRange: rangeFromDto(dto.selectionRange), tags: dto.tags };
}

function filterScore(filter: string | monaco.languages.LanguageFilter, model: monaco.editor.ITextModel): number {
    const f = typeof filter === 'string' ? { language: filter } : filter;
    let score = 0;
    if (f.language) {
        if (f.language === model.getLanguageId()) score = 10;
        else if (f.language === '*') score = 5;
        else return 0;
    }
    if (f.scheme) {
        if (f.scheme !== '*' && f.scheme !== model.uri.scheme) return 0;
        score = Math.max(score, f.scheme === '*' ? 5 : 10);
    }
    if (f.pattern) {
        const pattern = typeof f.pattern === 'string' ? f.pattern : `${f.pattern.base.replace(/[\\/]+$/, '')}/${f.pattern.pattern}`;
        if (!globToRegExp(pattern, !pattern.includes('/')).test(model.uri.path)) return 0;
        score = Math.max(score, 10);
    }
    return score;
}

/** VS Code's selector score, 0 when the selector does not match the model. */
export function selectorScore(selector: monaco.languages.LanguageSelector, model: monaco.editor.ITextModel): number {
    const list = Array.isArray(selector) ? (selector as (string | monaco.languages.LanguageFilter)[]) : [selector as string | monaco.languages.LanguageFilter];
    return Math.max(0, ...list.map((filter) => filterScore(filter, model)));
}

/**
 * Monaco styles semantic tokens by matching their type against theme rules, and the syntax themes use TextMate
 * scopes. Each standard token type therefore becomes the scope VS Code falls back to. Types the TextMate grammars
 * already color well map to an empty name, which Monaco leaves unstyled.
 */
const TOKEN_SCOPES: Record<string, string> = {
    namespace: 'entity.name.namespace',
    type: 'entity.name.type',
    class: 'entity.name.type.class',
    enum: 'entity.name.type.enum',
    interface: 'entity.name.type.interface',
    struct: 'entity.name.type.struct',
    typeParameter: 'entity.name.type.parameter',
    parameter: 'variable.parameter',
    variable: 'variable.other.readwrite',
    property: 'variable.other.property',
    enumMember: 'variable.other.enummember',
    event: 'variable.other.event',
    function: 'entity.name.function',
    method: 'entity.name.function.member',
    macro: 'entity.name.function.preprocessor',
    decorator: 'entity.name.function.decorator',
    label: 'entity.name.label',
    selfParameter: 'variable.language.self',
    clsParameter: 'variable.language.self',
};

/** Contributed semantic token types with the type they style like, and the TextMate scope of each type. */
export interface SemanticContributions {
    superTypes: Map<string, string>;
    scopes: Map<string, string>;
}

export const NO_CONTRIBUTIONS: SemanticContributions = { superTypes: new Map(), scopes: new Map() };

/** The scope a token type is styled with, following contributed scopes and super types before the standard table. */
export function semanticScope(type: string, contributions: SemanticContributions = NO_CONTRIBUTIONS): string {
    const seen = new Set<string>();
    for (let current: string | undefined = type; current && !seen.has(current); current = contributions.superTypes.get(current)) {
        seen.add(current);
        const scope = contributions.scopes.get(current) ?? TOKEN_SCOPES[current];
        if (scope !== undefined) return scope;
    }
    return '';
}

/**
 * The name Monaco matches theme rules against, like `entity.name.function.~function`. TextMate rules match the
 * scope part, and the `~type` part lets a theme's `semanticTokenColors` style semantic tokens alone. Rule names
 * come from `semanticTokenRule`.
 */
export function semanticTokenType(type: string, contributions?: SemanticContributions): string {
    const scope = semanticScope(type, contributions);
    return scope && `${scope}.~${type}`;
}

/** The Monaco rule for a `semanticTokenColors` key like `function` or `variable.readonly`, or undefined for keys Monaco cannot match. */
export function semanticTokenRule(selector: string): string | undefined {
    if (selector.includes('*') || selector.includes(':')) return undefined;
    const [type, ...modifiers] = selector.split('.');
    const name = semanticTokenType(type);
    return name ? [name, ...modifiers].join('.') : undefined;
}

/** A legend whose types are the scopes the themes color, for LSP servers and extensions alike. */
export function scopedLegend(legend: { tokenTypes: readonly string[]; tokenModifiers: readonly string[] }, contributions?: SemanticContributions): monaco.languages.SemanticTokensLegend {
    return { tokenTypes: legend.tokenTypes.map((t) => semanticTokenType(t, contributions)), tokenModifiers: [...legend.tokenModifiers] };
}
