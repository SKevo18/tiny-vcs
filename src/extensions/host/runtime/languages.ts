import { globToRegExp } from '../../../lib/glob';
import type { DiagnosticDto, PositionDto, RangeDto } from '../dto';
import { fromDiagnostic, fromRange, toPosition, toRange } from './convert';
import { documents, type TextDocument } from './documents';
import { type CancellationToken, CancellationTokenSource, Disposable, EventEmitter } from './events';
import { rpc } from './host';
import { FEATURE_HANDLERS, forgetSemanticTokens, inlineCompletionEvent } from './languages-features';
import { hierarchyChildren, prepareHierarchy, provideWorkspaceSymbols, releaseHierarchy, resolveWorkspaceSymbol } from './languages-hierarchy';
import * as p from './providers';
import { type Diagnostic, type Range, RelativePattern } from './types';
import { Uri } from './uri';

export interface DocumentFilter {
    language?: string;
    scheme?: string;
    pattern?: string | RelativePattern;
    notebookType?: string;
}

export type DocumentSelector = string | DocumentFilter | readonly (string | DocumentFilter)[];

interface FilterDto {
    language?: string;
    scheme?: string;
    pattern?: string | { base: string; pattern: string };
}

function selectorDto(selector: DocumentSelector): FilterDto[] {
    const list = typeof selector === 'string' || !Array.isArray(selector) ? [selector as string | DocumentFilter] : (selector as (string | DocumentFilter)[]);
    return list.map((filter) => {
        if (typeof filter === 'string') return { language: filter };
        const pattern = filter.pattern instanceof RelativePattern ? { base: filter.pattern.base, pattern: filter.pattern.pattern } : filter.pattern;
        return { language: filter.language, scheme: filter.scheme, pattern };
    });
}

function matchesPattern(pattern: string | RelativePattern, path: string): boolean {
    if (typeof pattern === 'string') return globToRegExp(pattern, !pattern.includes('/')).test(path);
    const base = pattern.base.replace(/[\\/]+$/, '');
    return path.startsWith(`${base}/`) && globToRegExp(pattern.pattern).test(path.slice(base.length + 1));
}

/** VS Code's `languages.match` score: 10 for an exact language, 5 for `*`, 0 when the selector does not match. */
export function scoreSelector(selector: DocumentSelector, document: { uri: Uri; languageId: string }): number {
    const list = typeof selector === 'string' || !Array.isArray(selector) ? [selector as string | DocumentFilter] : (selector as (string | DocumentFilter)[]);
    let best = 0;
    for (const filter of list) {
        const f: DocumentFilter = typeof filter === 'string' ? { language: filter } : filter;
        let score = 0;
        if (f.language) {
            if (f.language === document.languageId) score = 10;
            else if (f.language === '*') score = 5;
            else continue;
        }
        if (f.scheme) {
            if (f.scheme === document.uri.scheme) score = Math.max(score, 10);
            else if (f.scheme === '*') score = Math.max(score, 5);
            else continue;
        }
        if (f.pattern) {
            if (matchesPattern(f.pattern, document.uri.path)) score = Math.max(score, 10);
            else continue;
        }
        if (!f.language && !f.scheme && !f.pattern) continue;
        best = Math.max(best, score);
    }
    return best;
}

const providers = new Map<number, p.Provider>();
let nextHandle = 1;

/** Provider events that make the window ask again, by feature. */
const CHANGE_EVENTS: Record<string, string> = { semanticTokens: 'onDidChangeSemanticTokens', codeLens: 'onDidChangeCodeLenses', inlayHints: 'onDidChangeInlayHints', foldingRange: 'onDidChangeFoldingRanges' };

export function registerProvider(feature: string, selector: DocumentSelector, provider: object, metadata?: unknown): Disposable {
    const handle = nextHandle++;
    providers.set(handle, provider as p.Provider);
    rpc().notify('$registerProvider', handle, feature, selectorDto(selector), metadata ?? null);
    const event = (provider as Record<string, unknown>)[CHANGE_EVENTS[feature] ?? ''];
    const listener = typeof event === 'function' ? (event as (listener: () => void) => { dispose(): void }).call(provider, () => rpc().notify('$providerChanged', handle)) : undefined;
    return new Disposable(() => {
        listener?.dispose();
        providers.delete(handle);
        rpc().notify('$unregisterProvider', handle);
    });
}

type Args = unknown[];
type FeatureHandler = (provider: p.Provider, document: TextDocument, args: Args, token: CancellationTokenSource['token']) => Promise<unknown>;

const FEATURES: Record<string, FeatureHandler> = {
    hover: (pr, doc, [pos], t) => p.provideHover(pr, doc, pos as PositionDto, t),
    completion: (pr, doc, [pos, ctx], t) => p.provideCompletions(pr, doc, pos as PositionDto, ctx as { triggerKind: number }, t),
    definition: (pr, doc, [pos], t) => p.provideLocations(pr, 'provideDefinition', doc, pos as PositionDto, t),
    declaration: (pr, doc, [pos], t) => p.provideLocations(pr, 'provideDeclaration', doc, pos as PositionDto, t),
    typeDefinition: (pr, doc, [pos], t) => p.provideLocations(pr, 'provideTypeDefinition', doc, pos as PositionDto, t),
    implementation: (pr, doc, [pos], t) => p.provideLocations(pr, 'provideImplementation', doc, pos as PositionDto, t),
    references: (pr, doc, [pos, ctx], t) => p.provideLocations(pr, 'provideReferences', doc, pos as PositionDto, t, ctx),
    documentSymbol: (pr, doc, _args, t) => p.provideDocumentSymbols(pr, doc, t),
    documentHighlight: async (pr, doc, [pos], t) => {
        const result = (await p.call(pr, 'provideDocumentHighlights', doc, toPosition(pos as PositionDto), t)) as { range: Range; kind?: number }[] | undefined | null;
        return (result ?? []).map((h) => ({ range: fromRange(h.range), kind: h.kind ?? 0 }));
    },
    codeAction: (pr, doc, [range, ctx], t) => p.provideCodeActions(pr, doc, range as RangeDto, ctx as { diagnostics: DiagnosticDto[]; triggerKind: number }, t),
    codeLens: (pr, doc, _args, t) => p.provideCodeLenses(pr, doc, t),
    formatting: (pr, doc, [options], t) => p.provideEdits(pr, 'provideDocumentFormattingEdits', [doc, options, t]),
    rangeFormatting: (pr, doc, [range, options], t) => p.provideEdits(pr, 'provideDocumentRangeFormattingEdits', [doc, toRange(range as RangeDto), options, t]),
    onTypeFormatting: (pr, doc, [pos, ch, options], t) => p.provideEdits(pr, 'provideOnTypeFormattingEdits', [doc, toPosition(pos as PositionDto), ch, options, t]),
    rename: (pr, doc, [pos, name], t) => p.provideRename(pr, doc, pos as PositionDto, name as string, t),
    prepareRename: (pr, doc, [pos], t) => p.prepareRename(pr, doc, pos as PositionDto, t),
    signatureHelp: (pr, doc, [pos, ctx], t) => p.provideSignatureHelp(pr, doc, pos as PositionDto, ctx as { triggerKind: number; isRetrigger: boolean }, t),
    foldingRange: async (pr, doc, _args, t) => (((await p.call(pr, 'provideFoldingRanges', doc, {}, t)) as { start: number; end: number; kind?: number }[] | undefined | null) ?? []).map((r) => ({ start: r.start, end: r.end, kind: r.kind })),
    inlayHints: (pr, doc, [range], t) => p.provideInlayHints(pr, doc, range as RangeDto, t),
    documentLink: async (pr, doc, _args, t) => {
        const links = ((await p.call(pr, 'provideDocumentLinks', doc, t)) as { range: Range; target?: Uri; tooltip?: string }[] | undefined | null) ?? [];
        return links.map((l) => ({ range: fromRange(l.range), url: l.target?.toString(), tooltip: l.tooltip }));
    },
    documentColor: async (pr, doc, _args, t) => {
        const colors = ((await p.call(pr, 'provideDocumentColors', doc, t)) as { range: Range; color: { red: number; green: number; blue: number; alpha: number } }[] | undefined | null) ?? [];
        return colors.map((c) => ({ range: fromRange(c.range), color: { red: c.color.red, green: c.color.green, blue: c.color.blue, alpha: c.color.alpha } }));
    },
    colorPresentation: (pr, doc, [color, range], t) => p.provideColorPresentations(pr, doc, color as { red: number; green: number; blue: number; alpha: number }, range as RangeDto, t),
    selectionRange: (pr, doc, [positions], t) => p.provideSelectionRanges(pr, doc, positions as PositionDto[], t),
    ...FEATURE_HANDLERS,
};

const running = new Map<number, CancellationTokenSource>();

/** Runs a provider call that the window can cancel by its call id. */
async function cancellable<T>(callId: number, run: (token: CancellationToken) => Promise<T>): Promise<T> {
    const source = new CancellationTokenSource();
    running.set(callId, source);
    try {
        return await run(source.token);
    } finally {
        running.delete(callId);
        source.dispose();
    }
}

async function provide(handle: number, callId: number, feature: string, uri: string, args: Args): Promise<unknown> {
    const provider = providers.get(handle);
    const document = documents.get(uri);
    const run = FEATURES[feature];
    if (!provider || !document || !run) return null;
    return (await cancellable(callId, (token) => run(provider, document, args, token))) ?? null;
}

const RESOLVERS: Record<string, (provider: p.Provider, cacheId: number, index: number, token: CancellationToken) => Promise<unknown>> = {
    completion: p.resolveCompletion,
    codeLens: p.resolveCodeLens,
    workspaceSymbol: resolveWorkspaceSymbol,
};

async function resolve(handle: number, callId: number, feature: string, cacheId: number, index: number): Promise<unknown> {
    const provider = providers.get(handle);
    const run = RESOLVERS[feature];
    if (!provider || !run) return null;
    return (await cancellable(callId, (token) => run(provider, cacheId, index, token))) ?? null;
}

/** Requests about no single document, like workspace symbols and the hierarchy tree below its first items. */
function installWorkspaceHandlers(): void {
    rpc().handle('$workspaceSymbols', async (handle: number, callId: number, query: string) => {
        const provider = providers.get(handle);
        return provider ? cancellable(callId, (token) => provideWorkspaceSymbols(provider, query, token)) : [];
    });
    rpc().handle('$prepareHierarchy', async (handle: number, callId: number, kind: string, uri: string, position: PositionDto) => {
        const provider = providers.get(handle);
        return provider ? cancellable(callId, (token) => prepareHierarchy(provider, kind, uri, position, token)) : [];
    });
    rpc().handle('$hierarchyChildren', (callId: number, session: number, item: number, direction: Parameters<typeof hierarchyChildren>[2]) => cancellable(callId, (token) => hierarchyChildren(session, item, direction, token)));
    rpc().handle('$releaseHierarchy', releaseHierarchy);
    rpc().handle('$inlineCompletionEvent', inlineCompletionEvent);
}

const diagnosticsChanged = new EventEmitter<{ uris: readonly Uri[] }>();
export const onDidChangeDiagnostics = diagnosticsChanged.event;
const collections = new Set<DiagnosticCollection>();
let nextCollection = 1;

export class DiagnosticCollection {
    readonly name: string;
    readonly #owner: string;
    readonly #entries = new Map<string, [Uri, readonly Diagnostic[]]>();
    #pending = new Set<string>();

    constructor(name?: string) {
        this.name = name ?? `diagnostics${nextCollection}`;
        this.#owner = `${this.name}#${nextCollection++}`;
        collections.add(this);
    }

    set(uriOrEntries: Uri | readonly [Uri, readonly Diagnostic[] | undefined][], diagnostics?: readonly Diagnostic[] | undefined): void {
        if (Array.isArray(uriOrEntries)) {
            const grouped = new Map<string, [Uri, Diagnostic[]]>();
            for (const [uri, list] of uriOrEntries as [Uri, Diagnostic[] | undefined][]) {
                const slot = grouped.get(uri.toString()) ?? [uri, []];
                if (list) slot[1].push(...list);
                else slot[1] = [];
                grouped.set(uri.toString(), slot);
            }
            for (const [uri, list] of grouped.values()) this.#put(uri, list);
            return;
        }
        this.#put(uriOrEntries as Uri, diagnostics ?? []);
    }

    #put(uri: Uri, list: readonly Diagnostic[]) {
        const key = uri.toString();
        if (list.length === 0) this.#entries.delete(key);
        else this.#entries.set(key, [uri, [...list]]);
        this.#pending.add(key);
        if (this.#pending.size === 1) queueMicrotask(() => this.#flush());
    }

    #flush() {
        const keys = [...this.#pending];
        this.#pending = new Set();
        const payload = keys.map((key) => [key, (this.#entries.get(key)?.[1] ?? []).map(fromDiagnostic)] as const);
        rpc().notify('$setDiagnostics', this.#owner, payload);
        diagnosticsChanged.fire({ uris: keys.map((k) => Uri.parse(k)) });
    }

    delete(uri: Uri): void {
        this.#put(uri, []);
    }

    clear(): void {
        for (const [uri] of this.#entries.values()) this.#put(uri, []);
    }

    forEach(callback: (uri: Uri, diagnostics: readonly Diagnostic[], collection: DiagnosticCollection) => unknown, thisArg?: unknown): void {
        for (const [uri, list] of this.#entries.values()) callback.call(thisArg, uri, list, this);
    }

    get(uri: Uri): readonly Diagnostic[] {
        return this.#entries.get(uri.toString())?.[1] ?? [];
    }

    has(uri: Uri): boolean {
        return this.#entries.has(uri.toString());
    }

    dispose(): void {
        this.clear();
        collections.delete(this);
    }

    *[Symbol.iterator](): IterableIterator<[Uri, readonly Diagnostic[]]> {
        yield* this.#entries.values();
    }
}

export function getDiagnostics(uri?: Uri): readonly Diagnostic[] | [Uri, readonly Diagnostic[]][] {
    if (uri) return [...collections].flatMap((c) => [...c.get(uri)]);
    const all = new Map<string, [Uri, Diagnostic[]]>();
    for (const collection of collections) {
        for (const [entryUri, list] of collection) {
            const slot = all.get(entryUri.toString()) ?? [entryUri, []];
            slot[1].push(...list);
            all.set(entryUri.toString(), slot);
        }
    }
    return [...all.values()];
}

export function installLanguageHandlers(): void {
    rpc().handle('$provide', provide);
    rpc().handle('$resolve', resolve);
    rpc().handle('$cancel', (callId: number) => running.get(callId)?.cancel());
    installWorkspaceHandlers();
    documents.onDidClose.event((document) => forgetSemanticTokens(document.uri.toString()));
}
