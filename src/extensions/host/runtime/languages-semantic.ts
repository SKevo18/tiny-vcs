export interface SemanticTokensEditDto {
    start: number;
    deleteCount: number;
    data?: number[];
}

export type SemanticTokensDto = { resultId: string; data: number[] } | { resultId: string; edits: SemanticTokensEditDto[] };

interface EditLike {
    start: number;
    deleteCount: number;
    data?: ArrayLike<number>;
}

/** What a provider returns: `SemanticTokens` or `SemanticTokensEdits`. */
export type SemanticTokensResult = { data: Uint32Array; resultId?: string } | { edits: readonly EditLike[]; resultId?: string };

function sortedEdits(edits: readonly EditLike[]): SemanticTokensEditDto[] {
    return edits.map((e) => ({ start: e.start, deleteCount: e.deleteCount, data: e.data ? Array.from(e.data) : undefined })).toSorted((a, b) => a.start - b.start);
}

/** Applies edits, given in any order and relative to the previous data, like VS Code does. Undefined when an edit falls outside it. */
export function applySemanticTokensEdits(previous: Uint32Array, edits: readonly EditLike[]): Uint32Array | undefined {
    const parts: ArrayLike<number>[] = [];
    let offset = 0;
    for (const edit of sortedEdits(edits)) {
        if (edit.start < offset || edit.start + edit.deleteCount > previous.length) return undefined;
        parts.push(previous.subarray(offset, edit.start));
        if (edit.data) parts.push(edit.data);
        offset = edit.start + edit.deleteCount;
    }
    parts.push(previous.subarray(offset));
    const result = new Uint32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
        result.set(part, at);
        at += part.length;
    }
    return result;
}

/** One edit replacing what differs between the common prefix and suffix, or none when the data is equal. */
export function diffSemanticTokens(previous: Uint32Array, next: Uint32Array): SemanticTokensEditDto[] {
    const shorter = Math.min(previous.length, next.length);
    let prefix = 0;
    while (prefix < shorter && previous[prefix] === next[prefix]) prefix++;
    if (prefix === previous.length && prefix === next.length) return [];
    let suffix = 0;
    while (suffix < shorter - prefix && previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
    const data = Array.from(next.subarray(prefix, next.length - suffix));
    return [{ start: prefix, deleteCount: previous.length - suffix - prefix, data: data.length ? data : undefined }];
}

/**
 * Turns a provider result into what the window receives and the full data to remember. With data the window
 * already holds, the result goes as edits, so a small change in a big file sends little. Undefined for edits
 * without previous data to apply them to.
 */
export function semanticTokensUpdate(previous: Uint32Array | undefined, result: SemanticTokensResult, resultId: string): { dto: SemanticTokensDto; data: Uint32Array } | undefined {
    if ('edits' in result) {
        const data = previous && applySemanticTokensEdits(previous, result.edits);
        return data ? { dto: { resultId, edits: sortedEdits(result.edits) }, data } : undefined;
    }
    const data = result.data;
    if (previous) {
        const edits = diffSemanticTokens(previous, data);
        const size = edits.reduce((sum, e) => sum + (e.data?.length ?? 0), 0);
        if (size < data.length) return { dto: { resultId, edits }, data };
    }
    return { dto: { resultId, data: Array.from(data) }, data };
}
