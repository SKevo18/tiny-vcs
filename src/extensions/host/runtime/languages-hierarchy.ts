import type { PositionDto, RangeDto } from '../dto';
import { fromRange, toPosition } from './convert';
import { documents } from './documents';
import type { CancellationToken } from './events';
import { call, type Provider } from './providers';
import type { Range } from './types';
import type { Uri } from './uri';

/** A call or type hierarchy item as the window sees it. `session` and `id` find the extension's object again. */
export interface HierarchyItemDto {
    session: number;
    id: number;
    name: string;
    kind: number;
    detail?: string;
    uri: string;
    range: RangeDto;
    selectionRange: RangeDto;
    tags?: number[];
}

export interface HierarchyCallDto {
    item: HierarchyItemDto;
    fromRanges: RangeDto[];
}

interface ItemLike {
    name: string;
    kind: number;
    detail?: string;
    uri: Uri;
    range: Range;
    selectionRange: Range;
    tags?: readonly number[];
}

export function fromHierarchyItem(item: ItemLike, session: number, id: number): HierarchyItemDto {
    return { session, id, name: item.name, kind: item.kind, detail: item.detail || undefined, uri: item.uri.toString(), range: fromRange(item.range), selectionRange: fromRange(item.selectionRange), tags: item.tags?.length ? [...item.tags] : undefined };
}

/**
 * The items of one hierarchy, from its prepare call through every expanded node. The window releases a session
 * when its view shows another hierarchy, and only the newest sessions are kept in case it never does.
 */
class Session {
    readonly items: ItemLike[] = [];

    constructor(
        readonly id: number,
        readonly provider: Provider,
    ) {}

    add(item: ItemLike): HierarchyItemDto {
        this.items.push(item);
        return fromHierarchyItem(item, this.id, this.items.length - 1);
    }
}

const SESSION_LIMIT = 20;
const sessions = new Map<number, Session>();
let nextSession = 1;

function newSession(provider: Provider): Session {
    const session = new Session(nextSession++, provider);
    sessions.set(session.id, session);
    for (const key of sessions.keys()) if (key <= session.id - SESSION_LIMIT) sessions.delete(key);
    return session;
}

export function releaseHierarchy(session: number): void {
    sessions.delete(session);
}

const PREPARE: Record<string, string> = { call: 'prepareCallHierarchy', type: 'prepareTypeHierarchy' };

export async function prepareHierarchy(provider: Provider, kind: string, uri: string, position: PositionDto, token: CancellationToken): Promise<HierarchyItemDto[]> {
    const document = documents.get(uri);
    const method = PREPARE[kind];
    if (!document || !method) return [];
    const result = (await call(provider, method, document, toPosition(position), token)) as ItemLike | ItemLike[] | undefined | null;
    if (!result) return [];
    const session = newSession(provider);
    return (Array.isArray(result) ? result : [result]).map((item) => session.add(item));
}

type Direction = 'incoming' | 'outgoing' | 'supertypes' | 'subtypes';

const METHODS: Record<Direction, string> = { incoming: 'provideCallHierarchyIncomingCalls', outgoing: 'provideCallHierarchyOutgoingCalls', supertypes: 'provideTypeHierarchySupertypes', subtypes: 'provideTypeHierarchySubtypes' };

/** Children of an item. Calls carry the ranges of the call sites, type hierarchy children have none. */
export async function hierarchyChildren(sessionId: number, itemId: number, direction: Direction, token: CancellationToken): Promise<HierarchyCallDto[] | null> {
    const session = sessions.get(sessionId);
    const item = session?.items[itemId];
    if (!session || !item) return null;
    const result = ((await call(session.provider, METHODS[direction], item, token)) as unknown[] | undefined | null) ?? [];
    return result.map((entry) => {
        if (direction === 'incoming' || direction === 'outgoing') {
            const callEntry = entry as { from?: ItemLike; to?: ItemLike; fromRanges: Range[] };
            return { item: session.add((callEntry.from ?? callEntry.to) as ItemLike), fromRanges: callEntry.fromRanges.map(fromRange) };
        }
        return { item: session.add(entry as ItemLike), fromRanges: [] };
    });
}

export interface WorkspaceSymbolDto {
    cacheId: number;
    index: number;
    name: string;
    kind: number;
    tags?: number[];
    containerName?: string;
    uri: string;
    range?: RangeDto;
}

interface SymbolLike {
    name: string;
    kind: number;
    tags?: readonly number[];
    containerName?: string;
    location: { uri: Uri; range?: Range };
}

const symbolLists = new Map<number, SymbolLike[]>();
let nextSymbolList = 1;

function fromWorkspaceSymbol(symbol: SymbolLike, cacheId: number, index: number): WorkspaceSymbolDto {
    return { cacheId, index, name: symbol.name, kind: symbol.kind, tags: symbol.tags?.length ? [...symbol.tags] : undefined, containerName: symbol.containerName || undefined, uri: symbol.location.uri.toString(), range: symbol.location.range ? fromRange(symbol.location.range) : undefined };
}

export async function provideWorkspaceSymbols(provider: Provider, query: string, token: CancellationToken): Promise<WorkspaceSymbolDto[]> {
    const result = ((await call(provider, 'provideWorkspaceSymbols', query, token)) as SymbolLike[] | undefined | null) ?? [];
    const cacheId = nextSymbolList++;
    symbolLists.set(cacheId, result);
    for (const key of symbolLists.keys()) if (key <= cacheId - 10) symbolLists.delete(key);
    return result.map((symbol, index) => fromWorkspaceSymbol(symbol, cacheId, index));
}

export async function resolveWorkspaceSymbol(provider: Provider, cacheId: number, index: number, token: CancellationToken): Promise<WorkspaceSymbolDto | null> {
    const symbol = symbolLists.get(cacheId)?.[index];
    if (!symbol) return null;
    if (typeof provider.resolveWorkspaceSymbol !== 'function') return fromWorkspaceSymbol(symbol, cacheId, index);
    const resolved = ((await call(provider, 'resolveWorkspaceSymbol', symbol, token)) as SymbolLike | undefined | null) ?? symbol;
    return fromWorkspaceSymbol(resolved, cacheId, index);
}
