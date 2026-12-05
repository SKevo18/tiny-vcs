import * as monaco from 'monaco-editor';
import { getDocument, saveDocument } from '../../editor/documents';
import { call } from '../../lib/rpc';
import { setting } from '../../lib/settings';
import { confirm } from '../../workbench/dialog';
import { notify } from '../../workbench/notifications';
import { type FileResult, files, type MatchResult, matchCount, options, plural, removeMatches, runSearch, searched, setNotice, type TextQuery } from './model';

/**
 * A sticky regular expression for the query, used to check a match before it is replaced and to
 * expand `$1` style references. Undefined when JavaScript cannot parse the pattern.
 */
export function queryRegExp(query: TextQuery): RegExp | undefined {
    const escaped = query.isRegex ? query.pattern : query.pattern.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const source = query.wholeWord ? `\\b(?:${escaped})\\b` : escaped;
    const flags = `ym${query.caseSensitive ? '' : 'i'}`;
    for (const unicode of ['u', '']) {
        try {
            return new RegExp(source, flags + unicode);
        } catch {
            // Some patterns only parse without the unicode flag, so the loop tries again without it.
        }
    }
    return undefined;
}

/** Regex replacements read backslash escapes for newlines and tabs, like VS Code. */
function unescapeReplacement(text: string): string {
    return text.replaceAll(/\\([nt\\])/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : '\\'));
}

/** Converts JavaScript style group references such as `$1` or `$<name>` to the syntax of Rust's regex crate. */
function rustReplacement(replacement: string, isRegex: boolean): string {
    if (!isRegex) return replacement;
    return unescapeReplacement(replacement).replaceAll(/\$(\$|&|<(\w+)>|(\d{1,2})|)/g, (_, token: string, name?: string, digits?: string) => {
        if (token === '&') return '${0}';
        if (name) return `\${${name}}`;
        if (digits) return `\${${digits}}`;
        return '$$';
    });
}

/** Expands `$&`, `$1`, `$<name>` and `$$` against a match with the rules of `String.prototype.replace`. */
function expandReplacement(match: RegExpExecArray, replacement: string): string {
    return replacement.replaceAll(/\$(\$|&|`|'|<([^>]*)>|(\d{1,2}))/g, (token, kind: string, name?: string, digits?: string) => {
        if (kind === '$') return '$';
        if (kind === '&') return match[0];
        if (kind === '`') return match.input.slice(0, match.index);
        if (kind === "'") return match.input.slice(match.index + match[0].length);
        if (name !== undefined) return match.groups ? (match.groups[name] ?? '') : token;
        const group = Number(digits);
        if (digits?.length === 2 && group >= 1 && group < match.length) return match[group] ?? '';
        const first = Number(digits?.[0]);
        if (first >= 1 && first < match.length) return (match[first] ?? '') + (digits?.slice(1) ?? '');
        return token;
    });
}

/** The text that replaces the match at `offset`, or undefined when the text there no longer matches. */
export function replacementAt(re: RegExp, text: string, offset: number, length: number, replacement: string, isRegex: boolean): string | undefined {
    re.lastIndex = offset;
    const match = re.exec(text);
    if (!match || match[0].length !== length) return undefined;
    return isRegex ? expandReplacement(match, unescapeReplacement(replacement)) : replacement;
}

interface ReplaceContext {
    root: string;
    query: TextQuery;
    re: RegExp | undefined;
    replacement: string;
}

interface Planned {
    match: MatchResult;
    column: number;
    text: string;
}

function plan(lineText: (line: number) => string | undefined, matches: MatchResult[], ctx: ReplaceContext): Planned[] {
    const out: Planned[] = [];
    if (!ctx.re) return out;
    for (const match of matches) {
        const text = lineText(match.line);
        if (text === undefined) continue;
        const column = match.previewOffset + match.start;
        const value = replacementAt(ctx.re, text, column, match.end - match.start, ctx.replacement, ctx.query.isRegex);
        if (value !== undefined) out.push({ match, column, text: value });
    }
    return out;
}

/** Edits an open document, so the change joins its undo stack. Returns the replaced matches and whether they reached the disk. */
async function replaceInDocument(path: string, matches: MatchResult[], ctx: ReplaceContext): Promise<{ done: MatchResult[]; saved: boolean }> {
    const doc = getDocument(path);
    if (!doc) return { done: [], saved: true };
    const model = doc.model;
    const planned = plan((line) => (line <= model.getLineCount() ? model.getLineContent(line) : undefined), matches, ctx);
    if (planned.length === 0) return { done: [], saved: true };
    const edits = planned.map((p) => ({ range: new monaco.Range(p.match.line, p.column + 1, p.match.line, p.column + 1 + p.match.end - p.match.start), text: p.text }));
    model.pushStackElement();
    model.pushEditOperations([], edits, () => null);
    model.pushStackElement();
    const saved = setting<string>('files.autoSave') !== 'off' && (await saveDocument(path, 'auto'));
    return { done: planned.map((p) => p.match), saved };
}

function replaceInContent(content: string, matches: MatchResult[], ctx: ReplaceContext): { content: string; done: MatchResult[] } {
    const starts = [0];
    for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) starts.push(i + 1);
    const lineText = (line: number) => {
        if (line < 1 || line > starts.length) return undefined;
        const end = line < starts.length ? starts[line] - 1 : content.length;
        return content.slice(starts[line - 1], end).replace(/\r$/, '');
    };
    const planned = plan(lineText, matches, ctx).toSorted((a, b) => a.match.line - b.match.line || a.column - b.column);
    const parts: string[] = [];
    let cursor = 0;
    for (const p of planned) {
        const at = starts[p.match.line - 1] + p.column;
        parts.push(content.slice(cursor, at), p.text);
        cursor = at + p.match.end - p.match.start;
    }
    parts.push(content.slice(cursor));
    return { content: parts.join(''), done: planned.map((p) => p.match) };
}

interface FileContent {
    content: string;
    encoding: string;
    bom: boolean;
    binary: boolean;
}

/** Replaces exactly the given matches in a file that is not open, keeping its encoding. */
async function replaceOnDisk(path: string, matches: MatchResult[], ctx: ReplaceContext): Promise<MatchResult[]> {
    const data = await call<FileContent>('fs.readFile', { path });
    if (data.binary) return [];
    const result = replaceInContent(data.content, matches, ctx);
    if (result.done.length > 0) await call('fs.writeFile', { path, content: result.content, encoding: data.encoding, bom: data.bom });
    return result.done;
}

interface ReplaceOutcome {
    replaced: number;
    files: number;
    /** True when an edited document could not be saved, so the disk still has the old text. */
    unsaved: boolean;
    done: Set<MatchResult>;
}

async function replaceBackend(ctx: ReplaceContext, paths: string[]): Promise<{ replacements: number; files: number }> {
    if (paths.length === 0) return { replacements: 0, files: 0 };
    const result = await call<{ replacements: number; files: number; errors: string[] }>('search.replace', { root: ctx.root, query: ctx.query, replacement: rustReplacement(ctx.replacement, ctx.query.isRegex), paths });
    if (result.errors.length > 0) notify.error(`Replace failed in ${plural(result.errors.length, 'file')}: ${result.errors.join(', ')}`);
    return result;
}

/**
 * Replaces matches file by file. Open documents are edited in their models. Whole files that are
 * not open go through `search.replace`, which also covers matches past the preview limits. The
 * rest are rewritten match by match.
 */
async function replaceMatches(targets: Map<FileResult, MatchResult[]>, wholeFiles: boolean): Promise<ReplaceOutcome | undefined> {
    const searchedQuery = searched();
    if (!searchedQuery) return undefined;
    const ctx: ReplaceContext = { ...searchedQuery, re: queryRegExp(searchedQuery.query), replacement: options.replace };
    const outcome: ReplaceOutcome = { replaced: 0, files: 0, unsaved: false, done: new Set() };
    const backend: FileResult[] = [];
    const precise: [FileResult, MatchResult[]][] = [];
    for (const entry of targets) {
        if (wholeFiles && !entry[0].trimmed && !getDocument(entry[0].path)) backend.push(entry[0]);
        else precise.push(entry);
    }
    if (!ctx.re && precise.length > 0) notify.warn('JavaScript cannot parse this regular expression, so only whole files that are not open can be replaced.');
    await Promise.all(
        precise.map(async ([file, matches]) => {
            const result = getDocument(file.path) ? await replaceInDocument(file.path, matches, ctx) : { done: await replaceOnDisk(file.path, matches, ctx), saved: true };
            outcome.unsaved ||= !result.saved;
            result.done.forEach((m) => outcome.done.add(m));
            outcome.replaced += result.done.length;
            outcome.files += result.done.length > 0 ? 1 : 0;
        }),
    );
    const fromBackend = await replaceBackend(ctx, backend.map((f) => f.rel));
    outcome.replaced += fromBackend.replacements;
    outcome.files += fromBackend.files;
    for (const file of backend) file.matches.forEach((m) => outcome.done.add(m));
    return outcome;
}

/** Shows the new state. Unsaved edits are not on disk yet, so a new search would show them again. */
function refresh(outcome: ReplaceOutcome): void {
    if (outcome.unsaved) removeMatches(outcome.done);
    else runSearch();
}

export async function replaceMatch(match: MatchResult): Promise<void> {
    const outcome = await replaceMatches(new Map([[match.file, [match]]]), false);
    if (outcome) refresh(outcome);
}

export async function replaceFile(file: FileResult): Promise<void> {
    const outcome = await replaceMatches(new Map([[file, file.matches]]), true);
    if (outcome) refresh(outcome);
}

/** Replaces every match in the results after asking, like VS Code's Replace All. */
export async function replaceAll(): Promise<void> {
    const count = matchCount();
    const fileCount = files().length;
    if (count === 0 || !searched()) return;
    const replacement = options.replace;
    const ok = await confirm(`Replace ${plural(count, 'occurrence')} across ${plural(fileCount, 'file')} with '${replacement}'?`, undefined, 'Replace');
    if (!ok) return;
    const outcome = await replaceMatches(new Map(files().map((f) => [f, f.matches])), true);
    if (!outcome) return;
    refresh(outcome);
    setNotice(`Replaced ${plural(outcome.replaced, 'occurrence')} across ${plural(outcome.files, 'file')} with '${replacement}'.`);
}
