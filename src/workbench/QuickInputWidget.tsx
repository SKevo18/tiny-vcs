import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { type ActiveInput, type ActivePick, activeQuickInput, filterItems, finishQuickInput, type QuickPickItem, type QuickPickOptions } from './quickinput';
import { Codicon, FileIcon, IconLabel, KeybindingLabel, ProgressBar } from './ui';

function closeOnFocusLoss(container: () => HTMLElement | undefined) {
    return (event: FocusEvent) => {
        const next = event.relatedTarget as Node | null;
        if (next && container()?.contains(next)) return;
        queueMicrotask(() => {
            if (!container()?.contains(document.activeElement)) finishQuickInput(undefined);
        });
    };
}

/** State and keyboard handling of an open quick pick. */
function createPickController(options: QuickPickOptions<QuickPickItem>) {
    const [value, setValue] = createSignal(options.value ?? '');
    const [items, setItems] = createSignal<QuickPickItem[]>([]);
    const [activeIndex, setActiveIndex] = createSignal(options.activeIndex ?? 0);
    const [busy, setBusy] = createSignal(false);
    const [picked, setPicked] = createSignal(new Set<QuickPickItem>());
    let request = 0;

    const refresh = async (query: string) => {
        const id = ++request;
        if (Array.isArray(options.items)) {
            setItems(filterItems(options.items, query, options.matchOnDescription));
        } else {
            setBusy(true);
            try {
                const result = await options.items(query);
                if (id !== request) return;
                setItems(result);
            } catch (err) {
                // A failing provider shows an empty list and leaves the picker usable.
                console.error('quick pick provider failed', err);
                if (id === request) setItems([]);
            } finally {
                if (id === request) setBusy(false);
            }
        }
        setActiveIndex(Math.min(options.activeIndex ?? 0, Math.max(0, items().length - 1)));
        if (options.canPickMany) setPicked(new Set(items().filter((i) => i.picked)));
    };

    const accept = async (item: QuickPickItem | undefined) => {
        if ((await options.onAccept?.(item, value())) === false) return;
        // The accepted item can open another picker, like a command from the palette that asks for a folder. That one stays.
        if (activeQuickInput()?.options !== options) return;
        if (options.canPickMany) finishQuickInput([...picked()]);
        else finishQuickInput(item ? [item] : undefined);
    };

    const move = (delta: number) => {
        const count = items().length;
        if (count > 0) setActiveIndex((i) => (i + delta + count) % count);
    };

    const toggle = (item: QuickPickItem | undefined) => {
        if (!item) return;
        const next = new Set(picked());
        if (next.has(item)) next.delete(item);
        else next.add(item);
        setPicked(next);
    };

    const keyActions: Record<string, (event: KeyboardEvent) => boolean> = {
        ArrowDown: () => (move(1), true),
        ArrowUp: () => (move(-1), true),
        PageDown: () => (move(10), true),
        PageUp: () => (move(-10), true),
        Tab: (event) => Boolean(options.quickNavigate) && (move(event.shiftKey ? -1 : 1), true),
        Enter: () => (void accept(items()[activeIndex()]), true),
        Escape: () => (finishQuickInput(undefined), true),
        ' ': (event) => Boolean(options.canPickMany && event.ctrlKey) && (toggle(items()[activeIndex()]), true),
    };

    const onKeyDown = (event: KeyboardEvent) => {
        if (keyActions[event.key]?.(event)) {
            event.preventDefault();
            event.stopPropagation();
        }
    };

    createEffect(
        on(value, (v) => {
            options.onValueChange?.(v);
            void refresh(v);
        }),
    );
    createEffect(on([items, activeIndex], ([list, index]) => options.onActive?.(list[index])));

    return { value, setValue, items, activeIndex, setActiveIndex, busy, picked, setPicked, refresh, accept, toggle, onKeyDown };
}

type PickController = ReturnType<typeof createPickController>;

function PickRow(props: { item: QuickPickItem; index: number; controller: PickController; canPickMany: boolean }) {
    const c = props.controller;
    return (
        <div
            class="quick-input-item"
            classList={{ active: props.index === c.activeIndex(), 'has-detail': Boolean(props.item.detail), 'has-separator': Boolean(props.item.separator) }}
            data-index={props.index}
            role="option"
            aria-selected={props.index === c.activeIndex()}
            onMouseMove={() => c.setActiveIndex(props.index)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => (props.canPickMany ? c.toggle(props.item) : void c.accept(props.item))}
        >
            <Show when={props.canPickMany}>
                <input type="checkbox" tabIndex={-1} checked={c.picked().has(props.item)} onClick={(e) => e.stopPropagation()} onChange={() => c.toggle(props.item)} />
            </Show>
            <Show when={props.item.fileIcon}>{(name) => <FileIcon name={name()} />}</Show>
            <Show when={props.item.icon}>{(icon) => <Codicon name={icon().replace(/~spin$/, '')} spin={icon().endsWith('~spin')} class="quick-input-icon" />}</Show>
            <div class="quick-input-texts">
                <div class="quick-input-row">
                    <span class="quick-input-label">
                        <IconLabel text={props.item.label} positions={props.item.labelHighlights} />
                    </span>
                    <Show when={props.item.description}>
                        {(description) => (
                            <span class="quick-input-description">
                                <IconLabel text={description()} positions={props.item.descriptionHighlights} />
                            </span>
                        )}
                    </Show>
                </div>
                <Show when={props.item.detail}>
                    <div class="quick-input-detail">
                        <IconLabel text={props.item.detail ?? ''} />
                    </div>
                </Show>
            </div>
            <Show when={props.item.separator}>{(label) => <span class="quick-input-separator">{label()}</span>}</Show>
            <KeybindingLabel keys={props.item.keybinding} />
            <Show when={props.item.buttons?.length}>
                <div class="quick-input-buttons">
                    <For each={props.item.buttons}>
                        {(button) => (
                            <button
                                type="button"
                                class="action-button"
                                title={button.tooltip}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    button.run();
                                    void c.refresh(c.value());
                                }}
                            >
                                <Codicon name={button.icon} />
                            </button>
                        )}
                    </For>
                </div>
            </Show>
        </div>
    );
}

function PickWidget(props: { state: ActivePick }) {
    const options = props.state.options;
    const c = createPickController(options);
    let container: HTMLDivElement | undefined;
    let input!: HTMLInputElement;
    let list: HTMLDivElement | undefined;

    createEffect(on(c.activeIndex, (index) => list?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' })));

    onMount(() => {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        if (!options.quickNavigate) return;
        const onKeyUp = (event: KeyboardEvent) => {
            if (event.key === 'Control' || event.key === 'Meta') void c.accept(c.items()[c.activeIndex()]);
        };
        window.addEventListener('keyup', onKeyUp, true);
        onCleanup(() => window.removeEventListener('keyup', onKeyUp, true));
    });

    return (
        <div class="quick-input" ref={container} onFocusOut={closeOnFocusLoss(() => container)} data-context="quickInputVisible">
            <Show when={options.title}>
                <div class="quick-input-title">{options.title}</div>
            </Show>
            <div class="quick-input-header">
                <Show when={options.canPickMany}>
                    <input
                        type="checkbox"
                        class="quick-input-check-all"
                        checked={c.picked().size > 0 && c.picked().size === c.items().length}
                        onChange={(e) => c.setPicked(e.currentTarget.checked ? new Set(c.items()) : new Set<QuickPickItem>())}
                    />
                </Show>
                <input
                    ref={input}
                    class="quick-input-box"
                    value={c.value()}
                    placeholder={options.placeholder ?? ''}
                    spellcheck={false}
                    autocomplete="off"
                    onInput={(e) => c.setValue(e.currentTarget.value)}
                    onKeyDown={c.onKeyDown}
                />
                <Show when={options.canPickMany}>
                    <button type="button" class="button" onClick={() => void c.accept(undefined)}>
                        OK
                    </button>
                </Show>
            </div>
            <ProgressBar active={c.busy()} />
            <div class="quick-input-list" ref={list} role="listbox">
                <For each={c.items().slice(0, 300)}>{(item, index) => <PickRow item={item} index={index()} controller={c} canPickMany={Boolean(options.canPickMany)} />}</For>
                <Show when={!c.busy() && c.items().length === 0}>
                    <div class="quick-input-empty">No matching results</div>
                </Show>
            </div>
        </div>
    );
}

function InputWidget(props: { state: ActiveInput }) {
    const options = props.state.options;
    const [value, setValue] = createSignal(options.value ?? '');
    const error = () => options.validate?.(value());
    let container: HTMLDivElement | undefined;
    let input!: HTMLInputElement;

    onMount(() => {
        input.focus();
        const [start, end] = options.valueSelection ?? [0, input.value.length];
        input.setSelectionRange(start, end);
    });

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Enter') {
            if (!error()) finishQuickInput(value());
        } else if (event.key === 'Escape') {
            finishQuickInput(undefined);
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    };

    return (
        <div class="quick-input" ref={container} onFocusOut={closeOnFocusLoss(() => container)}>
            <Show when={options.title}>
                <div class="quick-input-title">{options.title}</div>
            </Show>
            <div class="quick-input-header">
                <input
                    ref={input}
                    class="quick-input-box"
                    classList={{ invalid: Boolean(error()) }}
                    type={options.password ? 'password' : 'text'}
                    value={value()}
                    placeholder={options.placeholder ?? ''}
                    spellcheck={false}
                    autocomplete="off"
                    onInput={(e) => setValue(e.currentTarget.value)}
                    onKeyDown={onKeyDown}
                />
            </div>
            <div class="quick-input-message" classList={{ error: Boolean(error()) }}>
                {error() ?? `${options.prompt ?? ''}${options.prompt ? ' ' : ''}(Press 'Enter' to confirm or 'Escape' to cancel)`}
            </div>
        </div>
    );
}

export function QuickInput() {
    return (
        <Show when={activeQuickInput()} keyed>
            {(state) => (state.kind === 'pick' ? <PickWidget state={state} /> : <InputWidget state={state} />)}
        </Show>
    );
}
