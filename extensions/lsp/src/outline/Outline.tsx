import * as monaco from 'monaco-editor';
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js';
import { activeCodeEditor } from '@/editor/editors';
import { debounce } from '@/lib/emitter';
import { Codicon, EmptyState, ViewSection } from '@/workbench/ui';
import { symbolIcon, toRange } from '../convert';
import { clientList } from '../manager';
import type { DocumentSymbol } from '../protocol';
import { documentSymbols } from '../providers/navigation';

interface OutlineRow {
    symbol: DocumentSymbol;
    depth: number;
    id: string;
    hasChildren: boolean;
}

const [openSignal, setOpenSignal] = createSignal(0);
const [startOpen, setStartOpen] = createSignal(true);
/** Expands the Outline section, for `outline.focus`. */
export function expandOutline(): void {
    setStartOpen(true);
    setOpenSignal((v) => v + 1);
}

function flatten(symbols: DocumentSymbol[], collapsed: Set<string>, depth = 0, parent = ''): OutlineRow[] {
    const rows: OutlineRow[] = [];
    for (const [index, symbol] of symbols.entries()) {
        const id = `${parent}/${index}:${symbol.name}`;
        const hasChildren = (symbol.children?.length ?? 0) > 0;
        rows.push({ symbol, depth, id, hasChildren });
        if (hasChildren && !collapsed.has(id)) rows.push(...flatten(symbol.children ?? [], collapsed, depth + 1, id));
    }
    return rows;
}

function loadSymbols(editor: monaco.editor.ICodeEditor | undefined, set: (symbols: DocumentSymbol[] | undefined) => void) {
    const model = editor?.getModel();
    const client = model ? clientList().find((c) => c.owns(model) && c.provider('documentSymbolProvider', 'textDocument/documentSymbol') !== undefined) : undefined;
    if (!model || !client) {
        set(undefined);
        return;
    }
    void documentSymbols(client.name, model).then((symbols) => {
        if (editor?.getModel() === model) set(symbols ?? []);
    });
}

function useSymbols() {
    const [symbols, setSymbols] = createSignal<DocumentSymbol[] | undefined>();
    const [cursor, setCursor] = createSignal<monaco.IPosition | undefined>();
    createEffect(() => {
        const editor = activeCodeEditor();
        for (const client of clientList()) client.state();
        const refresh = debounce(() => loadSymbols(editor, setSymbols), 400);
        loadSymbols(editor, setSymbols);
        setCursor(editor?.getPosition() ?? undefined);
        const subscriptions = [editor?.onDidChangeModelContent(refresh), editor?.onDidChangeModel(() => loadSymbols(editor, setSymbols)), editor?.onDidChangeCursorPosition((e) => setCursor(e.position))];
        onCleanup(() => {
            refresh.cancel();
            for (const subscription of subscriptions) subscription?.dispose();
        });
    });
    return { symbols, cursor };
}

function OutlineTree() {
    const { symbols, cursor } = useSymbols();
    const [collapsed, setCollapsed] = createSignal(new Set<string>());
    const rows = createMemo(() => flatten(symbols() ?? [], collapsed()));
    const active = createMemo(() => {
        const position = cursor();
        if (!position) return undefined;
        return rows().findLast((row) => monaco.Range.containsPosition(toRange(row.symbol.range), position))?.id;
    });
    let list!: HTMLDivElement;
    createEffect(
        on(active, (id) => {
            const index = rows().findIndex((r) => r.id === id);
            const row = list?.children[index] as HTMLElement | undefined;
            row?.scrollIntoView({ block: 'nearest' });
        }),
    );
    const toggle = (id: string) => {
        const next = new Set(collapsed());
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setCollapsed(next);
    };
    const reveal = (symbol: DocumentSymbol) => {
        const editor = activeCodeEditor();
        if (!editor) return;
        const range = toRange(symbol.selectionRange);
        editor.setSelection(range);
        editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Smooth);
        editor.focus();
    };
    return (
        <Show when={symbols() !== undefined && rows().length > 0} fallback={<EmptyState>{symbols() === undefined ? 'The active editor cannot provide outline information.' : 'No symbols found in document.'}</EmptyState>}>
            <div class="list outline-list" ref={list} tabIndex={0}>
                <For each={rows()}>
                    {(row) => (
                        <div class="list-row outline-row" classList={{ selected: row.id === active() }} style={{ 'padding-left': `${row.depth * 8 + 4}px` }} onClick={() => reveal(row.symbol)} title={row.symbol.detail}>
                            <span
                                class="outline-twistie"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (row.hasChildren) toggle(row.id);
                                }}
                            >
                                <Show when={row.hasChildren}>
                                    <Codicon name={collapsed().has(row.id) ? 'chevron-right' : 'chevron-down'} />
                                </Show>
                            </span>
                            <Codicon class={`outline-icon ${symbolIcon(row.symbol.kind)}`} name={symbolIcon(row.symbol.kind)} />
                            <span class="outline-name">{row.symbol.name}</span>
                            <Show when={row.symbol.detail}>
                                <span class="outline-detail">{row.symbol.detail}</span>
                            </Show>
                        </div>
                    )}
                </For>
            </div>
        </Show>
    );
}

export function OutlineSection() {
    return (
        <Show keyed when={openSignal() + 1}>
            <ViewSection title="Outline" open={startOpen()} onToggle={setStartOpen}>
                <OutlineTree />
            </ViewSection>
        </Show>
    );
}
