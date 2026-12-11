import { isRecord } from './parse';

export interface Snippet {
    name: string;
    prefixes: string[];
    body: string;
    description?: string;
    /** Language ids the snippet applies to. Undefined means every language. */
    languages?: string[];
}

function lines(value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.filter((line) => typeof line === 'string').join('\n');
    return undefined;
}

/**
 * Reads a VS Code snippet file. A file contributed for one language applies to it alone, otherwise each
 * snippet's comma separated `scope` decides and snippets without one apply everywhere.
 */
export function parseSnippets(json: unknown, language?: string): Snippet[] {
    if (!isRecord(json)) return [];
    const out: Snippet[] = [];
    for (const [name, entry] of Object.entries(json)) {
        if (!isRecord(entry)) continue;
        const body = lines(entry.body);
        const prefix = entry.prefix ?? name;
        const prefixes = (Array.isArray(prefix) ? prefix : [prefix]).filter((p): p is string => typeof p === 'string' && p !== '');
        if (body === undefined || prefixes.length === 0) continue;
        const scope = typeof entry.scope === 'string' ? entry.scope.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
        const description = lines(entry.description);
        out.push({ name, prefixes, body, description, languages: language ? [language] : scope?.length ? scope : undefined });
    }
    return out;
}
