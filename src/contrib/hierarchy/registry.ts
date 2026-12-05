import type * as monaco from 'monaco-editor';
import { createSignal } from 'solid-js';
import type { Disposer } from '../../lib/emitter';
import { selectorScore } from '../../extensions/host/main/languages-convert';

export type HierarchyKind = 'call' | 'type';
export type HierarchyDirection = 'incoming' | 'outgoing' | 'supertypes' | 'subtypes';

/** One symbol of a call or type hierarchy. `kind` is a VS Code `SymbolKind`, which Monaco shares. */
export interface HierarchyItem {
    name: string;
    kind: number;
    detail?: string;
    uri: string;
    range: monaco.IRange;
    selectionRange: monaco.IRange;
    tags?: readonly number[];
}

/** An item that can load its children. Calls carry the ranges of their call sites. */
export interface HierarchyNode {
    item: HierarchyItem;
    children(direction: HierarchyDirection): Promise<HierarchyChild[]>;
}

export interface HierarchyChild {
    node: HierarchyNode;
    ranges: monaco.IRange[];
}

/** The first items of a hierarchy. `dispose` lets the provider drop what it kept for the tree. */
export interface HierarchyRoots {
    nodes: HierarchyNode[];
    dispose?(): void;
}

export interface HierarchyProvider {
    prepare(model: monaco.editor.ITextModel, position: monaco.IPosition): Promise<HierarchyRoots | undefined>;
}

interface Entry {
    kind: HierarchyKind;
    selector: monaco.languages.LanguageSelector;
    provider: HierarchyProvider;
    order: number;
}

const entries = new Set<Entry>();
let nextOrder = 1;
const [version, setVersion] = createSignal(0);

/** Changes whenever a provider comes or goes, for context keys that say whether one exists. */
export const providersVersion = version;

export function addHierarchyProvider(kind: HierarchyKind, selector: monaco.languages.LanguageSelector, provider: HierarchyProvider): Disposer {
    const entry: Entry = { kind, selector, provider, order: nextOrder++ };
    entries.add(entry);
    setVersion((v) => v + 1);
    return () => {
        entries.delete(entry);
        setVersion((v) => v + 1);
    };
}

/** Providers for the model, best match first and the newest first among equals, like VS Code. */
export function hierarchyProviders(kind: HierarchyKind, model: monaco.editor.ITextModel): HierarchyProvider[] {
    return [...entries]
        .filter((e) => e.kind === kind)
        .map((e) => ({ e, score: selectorScore(e.selector, model) }))
        .filter((s) => s.score > 0)
        .toSorted((a, b) => b.score - a.score || b.e.order - a.e.order)
        .map((s) => s.e.provider);
}

const SYMBOL_ICONS = [
    'file',
    'module',
    'namespace',
    'package',
    'class',
    'method',
    'property',
    'field',
    'constructor',
    'enum',
    'interface',
    'function',
    'variable',
    'constant',
    'string',
    'number',
    'boolean',
    'array',
    'object',
    'key',
    'null',
    'enum-member',
    'struct',
    'event',
    'operator',
    'type-parameter',
];

/** Codicon of a VS Code `SymbolKind`, like `symbol-function`. */
export function symbolKindIcon(kind: number): string {
    return `symbol-${SYMBOL_ICONS[kind] ?? 'misc'}`;
}
