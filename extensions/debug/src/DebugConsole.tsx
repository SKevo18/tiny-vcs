import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import { Codicon } from '@/workbench/ui';
import { appendConsoleInput, appendConsoleResult, type ConsoleEntry, consoleEntries } from './console';
import { evaluate, focusedSession, invalidateDebugViews, sessionById } from './manager';
import { valueKind, VariableNode } from './variables';

const [filter, setFilter] = createSignal('');
const history: string[] = [];

export async function evaluateInRepl(text: string): Promise<void> {
    appendConsoleInput(text);
    const session = focusedSession();
    if (!session) {
        appendConsoleResult({ text: 'No active debug session. Start debugging to evaluate expressions.', error: true, variablesReference: 0, sessionId: 0 });
        return;
    }
    try {
        const result = await evaluate(text, 'repl', session);
        appendConsoleResult({ text: result.result, type: result.type, variablesReference: result.variablesReference, sessionId: session.id });
        invalidateDebugViews();
    } catch (err) {
        appendConsoleResult({ text: err instanceof Error ? err.message : String(err), error: true, variablesReference: 0, sessionId: session.id });
    }
}

function OutputLine(props: { entry: Extract<ConsoleEntry, { kind: 'output' }> }) {
    return (
        <div class={`debug-console-line category-${props.entry.category}`}>
            <span class="debug-console-text">
                <For each={props.entry.segments}>{(segment) => <span style={{ color: segment.color, 'font-weight': segment.bold ? 'bold' : undefined }}>{segment.text}</span>}</For>
            </span>
            <Show when={props.entry.count > 1}>
                <span class="badge debug-console-count">{props.entry.count}</span>
            </Show>
            <Show when={props.entry.source}>
                <span class="debug-console-source">{props.entry.source}</span>
            </Show>
        </div>
    );
}

function ResultLine(props: { entry: Extract<ConsoleEntry, { kind: 'result' }> }) {
    const session = () => sessionById(props.entry.sessionId);
    return (
        <Show
            when={props.entry.variablesReference > 0 && session()}
            fallback={
                <div class="debug-console-line result">
                    <Codicon name="arrow-small-left" class="debug-console-gutter" />
                    <span class={`debug-console-text debug-var-value ${props.entry.error ? 'error' : valueKind(props.entry.text, props.entry.type)}`}>{props.entry.text}</span>
                </div>
            }
        >
            {(live) => (
                <div class="debug-console-tree">
                    <VariableNode session={live()} variable={{ name: '', value: props.entry.text, type: props.entry.type, variablesReference: props.entry.variablesReference }} path={`repl:${props.entry.id}`} depth={0} nameless snapshot />
                </div>
            )}
        </Show>
    );
}

function ReplInput() {
    let index = -1;
    let element!: HTMLTextAreaElement;
    const submit = () => {
        const text = element.value.trim();
        if (!text) return;
        history.unshift(text);
        index = -1;
        element.value = '';
        element.rows = 1;
        void evaluateInRepl(text);
    };
    const recall = (delta: number) => {
        const next = Math.min(history.length - 1, Math.max(-1, index + delta));
        index = next;
        element.value = next === -1 ? '' : history[next];
    };
    return (
        <div class="debug-repl">
            <Codicon name="chevron-right" class="debug-console-gutter" />
            <textarea
                ref={element}
                class="debug-repl-input"
                rows={1}
                spellcheck={false}
                placeholder={focusedSession() ? 'Evaluate an expression' : 'Start debugging to evaluate expressions'}
                onInput={() => (element.rows = Math.min(8, element.value.split('\n').length))}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        submit();
                    } else if (e.key === 'ArrowUp' && !element.value.includes('\n')) {
                        e.preventDefault();
                        recall(1);
                    } else if (e.key === 'ArrowDown' && !element.value.includes('\n')) {
                        e.preventDefault();
                        recall(-1);
                    }
                }}
            />
        </div>
    );
}

export function DebugConsoleView() {
    let list!: HTMLDivElement;
    let pinned = true;
    const visible = createMemo(() => {
        const text = filter().trim().toLowerCase();
        if (!text) return consoleEntries();
        const negate = text.startsWith('!');
        const needle = negate ? text.slice(1) : text;
        return consoleEntries().filter((e) => e.text.toLowerCase().includes(needle) !== negate);
    });
    createEffect(
        on(visible, () => {
            if (pinned) queueMicrotask(() => (list.scrollTop = list.scrollHeight));
        }),
    );
    return (
        <div class="debug-console" data-context="inDebugRepl">
            <div class="debug-console-filter">
                <input class="input" placeholder="Filter (e.g. text, !exclude)" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
            </div>
            <div ref={list} class="debug-console-output" onScroll={() => (pinned = list.scrollTop + list.clientHeight >= list.scrollHeight - 4)}>
                <For each={visible()}>
                    {(entry) => {
                        if (entry.kind === 'output') return <OutputLine entry={entry} />;
                        if (entry.kind === 'result') return <ResultLine entry={entry} />;
                        return (
                            <div class="debug-console-line input">
                                <Codicon name="chevron-right" class="debug-console-gutter" />
                                <span class="debug-console-text">{entry.text}</span>
                            </div>
                        );
                    }}
                </For>
            </div>
            <ReplInput />
        </div>
    );
}
