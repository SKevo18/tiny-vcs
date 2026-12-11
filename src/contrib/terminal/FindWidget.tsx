import type { ISearchOptions } from '@xterm/addon-search';
import { createSignal, onCleanup, onMount } from 'solid-js';
import { Codicon } from '../../workbench/ui';
import { searchDecorations } from './config';
import type { TerminalInstance } from './instance';

function OptionToggle(props: { icon: string; title: string; checked: boolean; onToggle: () => void }) {
    return (
        <button
            type="button"
            class="terminal-find-option"
            classList={{ checked: props.checked }}
            title={props.title}
            aria-pressed={props.checked}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onToggle()}
        >
            <Codicon name={props.icon} />
        </button>
    );
}

function resultSummary(query: string, results: { index: number; count: number } | undefined): string {
    if (!query) return '';
    if (!results || results.count === 0) return 'No results';
    const count = results.count >= 1000 ? '1000+' : String(results.count);
    return results.index < 0 ? `${count} results` : `${results.index + 1} of ${count}`;
}

/** Escape closes the widget and Enter or Shift+Enter moves between matches, without the keys reaching the terminal. */
function handleFindKey(e: KeyboardEvent, close: () => void, find: (previous: boolean) => void) {
    if (e.key !== 'Escape' && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') close();
    else find(e.shiftKey);
}

/** Find widget over a terminal, backed by the xterm search addon. */
export function FindWidget(props: { instance: TerminalInstance }) {
    const [query, setQuery] = createSignal('');
    const [caseSensitive, setCaseSensitive] = createSignal(false);
    const [regex, setRegex] = createSignal(false);
    const [results, setResults] = createSignal<{ index: number; count: number }>();
    let input!: HTMLInputElement;

    const options = (incremental = false): ISearchOptions => ({ caseSensitive: caseSensitive(), regex: regex(), incremental, decorations: searchDecorations() });
    const find = (previous: boolean, incremental = false) => {
        const search = props.instance.search;
        if (!query()) {
            search.clearDecorations();
            setResults(undefined);
            return;
        }
        if (previous) search.findPrevious(query(), options());
        else search.findNext(query(), options(incremental));
    };
    const toggle = (set: (value: boolean) => void, value: boolean) => {
        set(value);
        find(false, true);
    };
    const close = () => {
        props.instance.search.clearDecorations();
        props.instance.setFindOpen(false);
        props.instance.focus();
    };

    onMount(() => {
        const subscription = props.instance.search.onDidChangeResults((e) => setResults({ index: e.resultIndex, count: e.resultCount }));
        onCleanup(() => subscription.dispose());
        const selection = props.instance.term.getSelection();
        if (selection && !selection.includes('\n')) setQuery(selection);
        input.focus();
        input.select();
        if (query()) find(false);
    });

    const onKeyDown = (e: KeyboardEvent) => handleFindKey(e, close, find);

    return (
        <div class="terminal-find" data-context="terminalFindFocused">
            <div class="terminal-find-input" classList={{ 'no-results': Boolean(query()) && results()?.count === 0 }}>
                <input
                    ref={input}
                    class="terminal-find-field"
                    type="text"
                    placeholder="Find"
                    aria-label="Find"
                    value={query()}
                    onInput={(e) => {
                        setQuery(e.currentTarget.value);
                        find(false, true);
                    }}
                    onKeyDown={onKeyDown}
                />
                <OptionToggle icon="case-sensitive" title="Match Case" checked={caseSensitive()} onToggle={() => toggle(setCaseSensitive, !caseSensitive())} />
                <OptionToggle icon="regex" title="Use Regular Expression" checked={regex()} onToggle={() => toggle(setRegex, !regex())} />
            </div>
            <span class="terminal-find-count">{resultSummary(query(), results())}</span>
            <button type="button" class="action-button" title="Previous Match (Shift+Enter)" disabled={!query()} onClick={() => find(true)}>
                <Codicon name="arrow-up" />
            </button>
            <button type="button" class="action-button" title="Next Match (Enter)" disabled={!query()} onClick={() => find(false)}>
                <Codicon name="arrow-down" />
            </button>
            <button type="button" class="action-button" title="Close (Escape)" onClick={close}>
                <Codicon name="close" />
            </button>
        </div>
    );
}
