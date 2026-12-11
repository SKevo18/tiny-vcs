import { createEffect, createMemo, createRoot, type JSX, on, Show } from 'solid-js';
import { executeCommand } from '../../lib/commands';
import { keybindingFor } from '../../lib/keybindings';
import { Button, Codicon, EmptyState, FileIcon, ProgressBar, Toolbar, VirtualList } from '../../workbench/ui';
import { workspace } from '../../workspace';
import {
    collapsed,
    dismissFile,
    dismissMatch,
    error,
    type FileResult,
    files,
    focused,
    focusRequest,
    isFileRow,
    limitHit,
    loaded,
    type MatchResult,
    matchCount,
    notice,
    openMatch,
    options,
    plural,
    type ResultRow,
    rows,
    runSearch,
    running,
    type SearchOptions,
    scheduleSearch,
    searched,
    setFocused,
    setFocusRequest,
    setOptions,
    toggleCollapsed,
} from './model';
import { queryRegExp, replaceAll, replaceFile, replaceMatch, replacementAt } from './replace';

/** Changes an option that affects the results and searches again after the typing pause. */
export function updateOption<K extends keyof SearchOptions>(key: K, value: SearchOptions[K]): void {
    const patch: Partial<SearchOptions> = {};
    patch[key] = value;
    setOptions(patch);
    scheduleSearch();
}

const previewRegExp = createRoot(() =>
    createMemo(() => {
        const query = searched()?.query;
        return query ? queryRegExp(query) : undefined;
    }),
);

function previewReplacement(match: MatchResult): string {
    const re = previewRegExp();
    const isRegex = searched()?.query.isRegex ?? false;
    return (re && replacementAt(re, match.preview, match.start, match.end - match.start, options.replace, isRegex)) ?? options.replace;
}

function withKey(title: string, command: string): string {
    const key = keybindingFor(command);
    return key ? `${title} (${key})` : title;
}

function OptionToggle(props: { icon: string; title: string; checked: boolean; onToggle: () => void }) {
    return (
        <button type="button" class="search-option" classList={{ checked: props.checked }} title={props.title} aria-label={props.title} aria-pressed={props.checked} onClick={() => props.onToggle()}>
            <Codicon name={props.icon} />
        </button>
    );
}

function focusList() {
    const first = rows()[0];
    if (!focused() && first) setFocused(first);
    document.querySelector<HTMLElement>('.search-view .search-tree')?.focus();
}

function QueryBox(props: { ref: (el: HTMLInputElement) => void }) {
    return (
        <div class="search-input-box options-3" classList={{ invalid: Boolean(error()) }}>
            <input
                ref={props.ref}
                class="input search-input"
                placeholder="Search"
                aria-label="Search"
                spellcheck={false}
                value={options.query}
                onInput={(e) => updateOption('query', e.currentTarget.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') runSearch();
                    else if (e.key === 'ArrowDown' && rows().length > 0) focusList();
                    else return;
                    e.preventDefault();
                }}
            />
            <div class="search-input-options">
                <OptionToggle icon="case-sensitive" title={withKey('Match Case', 'toggleSearchCaseSensitive')} checked={options.caseSensitive} onToggle={() => updateOption('caseSensitive', !options.caseSensitive)} />
                <OptionToggle icon="whole-word" title={withKey('Match Whole Word', 'toggleSearchWholeWord')} checked={options.wholeWord} onToggle={() => updateOption('wholeWord', !options.wholeWord)} />
                <OptionToggle icon="regex" title={withKey('Use Regular Expression', 'toggleSearchRegex')} checked={options.regex} onToggle={() => updateOption('regex', !options.regex)} />
            </div>
            <Show when={error()}>{(message) => <div class="search-validation">{message()}</div>}</Show>
        </div>
    );
}

function ReplaceBox(props: { ref: (el: HTMLInputElement) => void }) {
    return (
        <div class="search-replace-row">
            <div class="search-input-box">
                <input
                    ref={props.ref}
                    class="input search-input"
                    placeholder="Replace"
                    aria-label="Replace"
                    spellcheck={false}
                    value={options.replace}
                    onInput={(e) => setOptions('replace', e.currentTarget.value)}
                />
            </div>
            <button type="button" class="action-button search-replace-all" title={withKey('Replace All', 'search.action.replaceAll')} aria-label="Replace All" disabled={matchCount() === 0 || running()} onClick={() => void replaceAll()}>
                <Codicon name="replace-all" />
            </button>
        </div>
    );
}

function GlobBox(props: { label: string; placeholder: string; value: string; onInput: (value: string) => void; children?: JSX.Element; optionCount?: number }) {
    return (
        <div class="search-glob">
            <div class="search-glob-label">{props.label}</div>
            <div class={`search-input-box options-${props.optionCount ?? 0}`}>
                <input class="input search-input" placeholder={props.placeholder} aria-label={props.label} spellcheck={false} value={props.value} onInput={(e) => props.onInput(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && runSearch()} />
                <div class="search-input-options">{props.children}</div>
            </div>
        </div>
    );
}

function Details() {
    return (
        <div class="search-details">
            <div class="search-details-toggle">
                <button type="button" class="action-button" title="Toggle Search Details" aria-label="Toggle Search Details" aria-expanded={options.showDetails} onClick={() => setOptions('showDetails', !options.showDetails)}>
                    <Codicon name="ellipsis" />
                </button>
            </div>
            <Show when={options.showDetails}>
                <GlobBox label="files to include" placeholder="e.g. *.ts, src/**/include" value={options.includes} onInput={(v) => updateOption('includes', v)} />
                <GlobBox label="files to exclude" placeholder="e.g. *.ts, src/**/exclude" value={options.excludes} onInput={(v) => updateOption('excludes', v)} optionCount={1}>
                    <OptionToggle icon="exclude" title="Use Exclude Settings and Ignore Files" checked={options.useExcludeSettings} onToggle={() => updateOption('useExcludeSettings', !options.useExcludeSettings)} />
                </GlobBox>
            </Show>
        </div>
    );
}

function ResultMessage() {
    const text = () => {
        if (matchCount() > 0) return `${plural(matchCount(), 'result')} in ${plural(files().length, 'file')}`;
        if (running()) return '';
        return options.useExcludeSettings ? 'No results found. Review your settings for configured exclusions and check your gitignore files.' : 'No results found.';
    };
    return (
        <Show when={searched() && !error()}>
            <div class="search-message">
                <Show when={notice()}>{(message) => <div>{message()}</div>}</Show>
                <Show when={text()}>
                    <div>{text()}</div>
                </Show>
                <Show when={limitHit()}>
                    <div class="search-warning">
                        <Codicon name="warning" />
                        <span>The result set only contains a subset of all matches. Be more specific in your search to narrow down the results.</span>
                    </div>
                </Show>
            </div>
        </Show>
    );
}

function FileRow(props: { file: FileResult }) {
    const count = () => {
        files();
        return props.file.matches.length;
    };
    const isFocused = () => focused() === props.file;
    return (
        <div
            class="list-row search-row search-file-row"
            classList={{ selected: isFocused(), focused: isFocused() }}
            title={props.file.path}
            onClick={() => {
                setFocused(props.file);
                toggleCollapsed(props.file);
            }}
        >
            <span class="twistie">
                <Codicon name={collapsed().has(props.file.path) ? 'chevron-right' : 'chevron-down'} />
            </span>
            <FileIcon name={props.file.name} />
            <span class="search-file-label">
                <span class="search-file-name">{props.file.name}</span>
                <span class="search-file-dir">{props.file.dir}</span>
            </span>
            <Toolbar
                class="search-row-actions"
                actions={[
                    { icon: 'replace-all', title: 'Replace All', hidden: () => !options.showReplace, run: () => void replaceFile(props.file) },
                    { icon: 'close', title: 'Dismiss', run: () => dismissFile(props.file) },
                ]}
            />
            <span class="badge search-count">{count()}</span>
        </div>
    );
}

function MatchRow(props: { match: MatchResult }) {
    const before = () => {
        const text = props.match.preview.slice(0, props.match.start).trimStart();
        return text.length > 26 ? `…${text.slice(-25)}` : text;
    };
    const hit = () => props.match.preview.slice(props.match.start, props.match.end);
    const isFocused = () => focused() === props.match;
    return (
        <div
            class="list-row search-row search-match-row"
            classList={{ selected: isFocused(), focused: isFocused() }}
            title={props.match.preview.trim()}
            onClick={() => {
                setFocused(props.match);
                void openMatch(props.match, { preserveFocus: true });
            }}
            onDblClick={() => void openMatch(props.match, { preview: false })}
        >
            <span class="search-match-text">
                {before()}
                <Show when={options.showReplace && options.replace !== ''} fallback={<span class="search-match-hit">{hit()}</span>}>
                    <span class="search-match-removed">{hit()}</span>
                    <span class="search-match-inserted">{previewReplacement(props.match)}</span>
                </Show>
                {props.match.preview.slice(props.match.end)}
            </span>
            <Toolbar
                class="search-row-actions"
                actions={[
                    { icon: 'replace', title: 'Replace', hidden: () => !options.showReplace, run: () => void replaceMatch(props.match) },
                    { icon: 'close', title: 'Dismiss', run: () => dismissMatch(props.match) },
                ]}
            />
        </div>
    );
}

function dismissRow(row: ResultRow) {
    const index = rows().indexOf(row);
    if (isFileRow(row)) dismissFile(row);
    else dismissMatch(row);
    const all = rows();
    setFocused(all[Math.min(index, all.length - 1)]);
}

function listKeyHandler(event: KeyboardEvent) {
    const all = rows();
    const row = focused();
    const index = row ? all.indexOf(row) : -1;
    const move = (to: number) => {
        const next = all[Math.max(0, Math.min(all.length - 1, to))];
        if (next) setFocused(next);
    };
    const handlers: Record<string, (row: ResultRow | undefined) => void> = {
        ArrowDown: () => move(index + 1),
        ArrowUp: () => (index <= 0 ? document.querySelector<HTMLElement>('.search-view .search-input')?.focus() : move(index - 1)),
        Home: () => move(0),
        End: () => move(all.length - 1),
        ArrowRight: (r) => r && isFileRow(r) && (collapsed().has(r.path) ? toggleCollapsed(r, true) : move(index + 1)),
        ArrowLeft: (r) => r && (isFileRow(r) ? toggleCollapsed(r, false) : setFocused(r.file)),
        Enter: (r) => r && (isFileRow(r) ? toggleCollapsed(r) : void openMatch(r)),
        ' ': (r) => r && (isFileRow(r) ? toggleCollapsed(r) : void openMatch(r, { preserveFocus: true })),
        Delete: (r) => r && dismissRow(r),
        Backspace: (r) => r && (event.metaKey || event.ctrlKey) && dismissRow(r),
    };
    const handler = handlers[event.key];
    if (!handler || event.altKey) return;
    event.preventDefault();
    handler(row);
}

function ResultList() {
    const scrollIndex = createMemo(() => {
        const row = focused();
        return row ? rows().indexOf(row) : -1;
    });
    return (
        <div class="search-results" onFocusIn={() => !focused() && rows()[0] && setFocused(rows()[0])}>
            <VirtualList items={rows()} rowHeight={22} class="list search-tree" role="tree" tabIndex={0} scrollToIndex={scrollIndex()} onKeyDown={listKeyHandler}>
                {(row) => (isFileRow(row) ? <FileRow file={row} /> : <MatchRow match={row} />)}
            </VirtualList>
        </div>
    );
}

function SearchWidget() {
    let queryInput: HTMLInputElement | undefined;
    let replaceInput: HTMLInputElement | undefined;
    createEffect(() => {
        const target = focusRequest();
        if (!target) return;
        const input = target === 'replace' && replaceInput ? replaceInput : queryInput;
        input?.focus();
        input?.select();
        setFocusRequest(undefined);
    });
    return (
        <div class="search-widget">
            <button
                type="button"
                class="search-replace-toggle"
                title="Toggle Replace"
                aria-label="Toggle Replace"
                aria-expanded={options.showReplace}
                onClick={() => setOptions('showReplace', !options.showReplace)}
            >
                <Codicon name={options.showReplace ? 'chevron-down' : 'chevron-right'} />
            </button>
            <div class="search-widget-inputs">
                <QueryBox ref={(el) => (queryInput = el)} />
                <Show when={options.showReplace}>
                    <ReplaceBox ref={(el) => (replaceInput = el)} />
                </Show>
            </div>
        </div>
    );
}

export function SearchView() {
    createEffect(
        on([loaded, () => workspace()?.root], ([ready, root]) => {
            if (ready && root && options.query && !searched()) runSearch();
        }),
    );
    return (
        <div class="search-view" data-context="searchViewletFocus">
            <SearchWidget />
            <Details />
            <ProgressBar active={running()} />
            <Show
                when={workspace()}
                fallback={
                    <EmptyState>
                        <p>You have not yet opened a folder.</p>
                        <Button onClick={() => executeCommand('workbench.action.files.openFolder')}>Open Folder</Button>
                    </EmptyState>
                }
            >
                <ResultMessage />
                <ResultList />
            </Show>
        </div>
    );
}
