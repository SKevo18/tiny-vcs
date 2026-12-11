import { batch, createEffect, createMemo, createRoot, createSignal, on as onChange } from 'solid-js';
import { createStore } from 'solid-js/store';
import { openFile, type OpenOptions } from '../../editor/editors';
import { debounce } from '../../lib/emitter';
import { basename, join, relative } from '../../lib/paths';
import { call, on } from '../../lib/rpc';
import { setting } from '../../lib/settings';
import { loadState, saveState } from '../../lib/storage';
import { indexExcludes, workspace, workspaceRoot } from '../../workspace';

export interface SearchOptions {
    query: string;
    replace: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    regex: boolean;
    includes: string;
    excludes: string;
    useExcludeSettings: boolean;
    showReplace: boolean;
    showDetails: boolean;
}

/** The query as the core expects it in `search.start` and `search.replace`. */
export interface TextQuery {
    pattern: string;
    isRegex: boolean;
    caseSensitive: boolean;
    wholeWord: boolean;
}

/** One match. A line with several matches yields one entry per match, like VS Code. */
export interface MatchResult {
    file: FileResult;
    line: number;
    preview: string;
    previewOffset: number;
    start: number;
    end: number;
}

export interface FileResult {
    /** Absolute path. */
    path: string;
    rel: string;
    name: string;
    dir: string;
    matches: MatchResult[];
    /** Set once the user dismissed one of its matches, so replacing must skip the dismissed ones. */
    trimmed: boolean;
}

export type ResultRow = FileResult | MatchResult;

interface LineMatchPayload {
    line: number;
    preview: string;
    previewOffset: number;
    ranges: [number, number][];
}

interface ResultsPayload {
    searchId: number;
    files: { path: string; matches: LineMatchPayload[] }[];
}

interface DonePayload {
    searchId: number;
    limitHit: boolean;
    cancelled: boolean;
}

export interface SearchedQuery {
    root: string;
    query: TextQuery;
}

const DEFAULTS: SearchOptions = {
    query: '',
    replace: '',
    caseSensitive: false,
    wholeWord: false,
    regex: false,
    includes: '',
    excludes: '',
    useExcludeSettings: true,
    showReplace: false,
    showDetails: false,
};

const [options, setOptions] = createStore<SearchOptions>({ ...DEFAULTS });
const [files, setFiles] = createSignal<FileResult[]>([], { equals: false });
const [running, setRunning] = createSignal(false);
const [limitHit, setLimitHit] = createSignal(false);
const [error, setError] = createSignal<string>();
const [notice, setNotice] = createSignal<string>();
const [searched, setSearched] = createSignal<SearchedQuery>();
const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());
const [focused, setFocused] = createSignal<ResultRow>();
const [focusRequest, setFocusRequest] = createSignal<'query' | 'replace'>();
const [loaded, setLoaded] = createSignal(false);

export { collapsed, error, files, focused, focusRequest, limitHit, loaded, notice, options, running, searched, setFocused, setFocusRequest, setNotice, setOptions };

/** `1 result`, `3 results`. */
export function plural(count: number, noun: string): string {
    return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
}

export function isFileRow(row: ResultRow): row is FileResult {
    return 'matches' in row;
}

const derived = createRoot(() => ({
    matchCount: createMemo(() => files().reduce((n, f) => n + f.matches.length, 0)),
    rows: createMemo(() => {
        const closed = collapsed();
        const out: ResultRow[] = [];
        for (const file of files()) {
            out.push(file);
            if (!closed.has(file.path)) for (const match of file.matches) out.push(match);
        }
        return out;
    }),
}));

export const matchCount = derived.matchCount;
export const rows = derived.rows;

let currentId = 0;
let nextId = Date.now();

export function textQuery(): TextQuery {
    return { pattern: options.query, isRegex: options.regex, caseSensitive: options.caseSensitive, wholeWord: options.wholeWord };
}

/** Splits a comma separated glob list. A `./` prefix anchors the glob at the workspace root. */
function parseGlobs(text: string): string[] {
    return text
        .split(',')
        .map((glob) => glob.trim())
        .filter(Boolean)
        .map((glob) => (glob.startsWith('./') ? `/${glob.slice(2)}` : glob));
}

function cancelRunning(): void {
    if (!running()) return;
    call('search.cancel', { searchId: currentId }).catch((err: unknown) => {
        // A search that already finished has nothing left to cancel, so the failure does not matter.
        console.debug('search.cancel failed', err);
    });
}

function errorText(err: unknown): string {
    const text = err instanceof Error ? err.message : String(err);
    const last = text.split('\n').findLast((line) => line.trim() !== '') ?? text;
    return last.replace(/^error:\s*/, '').replace(/^./, (c) => c.toUpperCase());
}

/** Starts a search for the current options and streams its results in. */
export function runSearch(): void {
    scheduleSearch.cancel();
    cancelRunning();
    const root = workspaceRoot();
    const query = textQuery();
    batch(() => {
        setFiles([]);
        setCollapsed(new Set<string>());
        setFocused(undefined);
        setError(undefined);
        setNotice(undefined);
        setLimitHit(false);
        setRunning(false);
        setSearched(root && query.pattern ? { root, query } : undefined);
    });
    if (!root || query.pattern === '') return;
    nextId += 1;
    const searchId = nextId;
    currentId = searchId;
    setRunning(true);
    const excludes = [...(options.useExcludeSettings ? indexExcludes() : []), ...parseGlobs(options.excludes)];
    const params = {
        searchId,
        root,
        query,
        includes: parseGlobs(options.includes),
        excludes,
        useIgnoreFiles: options.useExcludeSettings && setting<boolean>('search.useIgnoreFiles'),
        maxResults: setting<number>('search.maxResults'),
    };
    call('search.start', params).catch((err: unknown) => {
        if (currentId !== searchId) return;
        batch(() => {
            setRunning(false);
            setError(errorText(err));
        });
    });
}

export const scheduleSearch = debounce(runSearch, 300);

/** Clears the query and the results. */
export function clearSearch(): void {
    setOptions('query', '');
    runSearch();
}

function toFileResult(root: string, rel: string, lines: LineMatchPayload[]): FileResult {
    const slash = rel.lastIndexOf('/');
    const file: FileResult = { path: join(root, rel), rel, name: basename(rel), dir: slash === -1 ? '' : rel.slice(0, slash), matches: [], trimmed: false };
    for (const line of lines) {
        for (const [start, end] of line.ranges) file.matches.push({ file, line: line.line, preview: line.preview, previewOffset: line.previewOffset, start, end });
    }
    return file;
}

function onResults(payload: ResultsPayload): void {
    const root = searched()?.root;
    if (payload.searchId !== currentId || !root) return;
    const added = payload.files.map((f) => toFileResult(root, f.path, f.matches));
    setFiles([...files(), ...added].toSorted((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)));
}

function onDone(payload: DonePayload): void {
    if (payload.searchId !== currentId) return;
    batch(() => {
        setRunning(false);
        setLimitHit(payload.limitHit && !payload.cancelled);
    });
}

export function toggleCollapsed(file: FileResult, open?: boolean): void {
    const next = new Set(collapsed());
    const close = open === undefined ? !next.has(file.path) : !open;
    if (close) next.add(file.path);
    else next.delete(file.path);
    setCollapsed(next);
}

export function collapseAll(): void {
    setCollapsed(new Set(files().map((f) => f.path)));
    const row = focused();
    if (row && !isFileRow(row)) setFocused(row.file);
}

export function expandAll(): void {
    setCollapsed(new Set<string>());
}

export function dismissFile(file: FileResult): void {
    setFiles(files().filter((f) => f !== file));
}

export function dismissMatch(match: MatchResult): void {
    const file = match.file;
    file.matches = file.matches.filter((m) => m !== match);
    file.trimmed = true;
    if (file.matches.length === 0) dismissFile(file);
    else setFiles(files());
}

/** Drops matches that were replaced, so the list reflects edits that are not on disk yet. */
export function removeMatches(removed: ReadonlySet<MatchResult>): void {
    for (const file of files()) file.matches = file.matches.filter((m) => !removed.has(m));
    setFiles(files().filter((f) => f.matches.length > 0));
}

export function openMatch(match: MatchResult, extra: OpenOptions = {}): Promise<void> {
    const column = match.previewOffset + match.start + 1;
    const endColumn = match.previewOffset + match.end + 1;
    return openFile(match.file.path, { selection: { line: match.line, column, endLine: match.line, endColumn }, preview: true, ...extra });
}

/** Moves to the next or previous match across all files and opens it, like F4 in VS Code. */
export function stepMatch(delta: 1 | -1): void {
    const all = files().flatMap((f) => f.matches);
    if (all.length === 0) return;
    const row = focused();
    let index = -1;
    if (row && isFileRow(row)) index = all.indexOf(row.matches[0]) - (delta > 0 ? 1 : 0);
    else if (row) index = all.indexOf(row);
    const next = index === -1 && delta < 0 ? all.length - 1 : (index + delta + all.length) % all.length;
    const match = all[next];
    if (collapsed().has(match.file.path)) toggleCollapsed(match.file, true);
    setFocused(match);
    void openMatch(match);
}

/** Include pattern for a folder, relative to the workspace root like VS Code's `./src`. */
export function folderInclude(folder: string): string {
    const root = workspaceRoot();
    const rel = root ? relative(root, folder) : undefined;
    if (rel === undefined) return folder;
    return rel === '' ? '' : `./${rel}`;
}

/** Restores the persisted options and starts listening for results. */
export async function initSearchModel(): Promise<void> {
    on<ResultsPayload>('search.results', onResults);
    on<DonePayload>('search.done', onDone);
    const stored = await loadState<Partial<SearchOptions>>('search.state', {});
    setOptions((current) => ({ ...current, ...stored }));
    setLoaded(true);
    createRoot(() => {
        createEffect(() => saveState('search.state', { ...options }));
        createEffect(
            onChange(
                () => workspace()?.root,
                () => searched() && runSearch(),
                { defer: true },
            ),
        );
    });
}
