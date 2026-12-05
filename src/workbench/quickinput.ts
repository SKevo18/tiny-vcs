import { createSignal } from 'solid-js';
import { matchesFuzzyIconAware } from '../lib/iconLabel';

export interface QuickPickButton {
    icon: string;
    tooltip: string;
    run: () => void;
}

export interface QuickPickItem {
    label: string;
    description?: string;
    detail?: string;
    /** Codicon name shown before the label. */
    icon?: string;
    /** File name whose Seti icon is shown before the label. */
    fileIcon?: string;
    labelHighlights?: number[];
    descriptionHighlights?: number[];
    keybinding?: string;
    /** Group header rendered above this item. */
    separator?: string;
    buttons?: QuickPickButton[];
    picked?: boolean;
    /** Kept when filtering removes everything else. */
    alwaysShow?: boolean;
}

export interface QuickPickOptions<T extends QuickPickItem> {
    title?: string;
    placeholder?: string;
    value?: string;
    /** Static items are fuzzy-filtered here. Functions receive the query and do their own filtering. */
    items: T[] | ((query: string) => T[] | Promise<T[]>);
    matchOnDescription?: boolean;
    canPickMany?: boolean;
    /** Called when the highlighted item changes, for previews. */
    onActive?: (item: T | undefined) => void;
    /** Return false to keep the picker open. */
    onAccept?: (item: T | undefined, value: string) => boolean | void | Promise<boolean | void>;
    onValueChange?: (value: string) => void;
    /** Accept the active item when the modifier key used to open the picker is released. */
    quickNavigate?: boolean;
    activeIndex?: number;
}

export interface InputBoxOptions {
    title?: string;
    prompt?: string;
    placeholder?: string;
    value?: string;
    /** Selects this range of the initial value, like the name part of a file name. */
    valueSelection?: [number, number];
    password?: boolean;
    validate?: (value: string) => string | undefined;
}

export interface ActivePick {
    kind: 'pick';
    options: QuickPickOptions<QuickPickItem>;
    resolve: (items: QuickPickItem[] | undefined) => void;
}

export interface ActiveInput {
    kind: 'input';
    options: InputBoxOptions;
    resolve: (value: string | undefined) => void;
}

const [active, setActive] = createSignal<ActivePick | ActiveInput | undefined>();
export { active as activeQuickInput };

function close() {
    const current = active();
    setActive(undefined);
    current?.resolve(undefined);
}

export function closeQuickInput(): void {
    close();
}

function erase<T extends QuickPickItem>(options: QuickPickOptions<T>): QuickPickOptions<QuickPickItem> {
    // Type erasure for storage. The component only hands back items it received from these options.
    return options as unknown as QuickPickOptions<QuickPickItem>;
}

export function showQuickPick<T extends QuickPickItem>(options: QuickPickOptions<T>): Promise<T | undefined> {
    const { promise, resolve } = Promise.withResolvers<T | undefined>();
    close();
    setActive({ kind: 'pick', options: erase(options), resolve: (items) => resolve(items?.[0] as T | undefined) });
    return promise;
}

export function showQuickPickMany<T extends QuickPickItem>(options: QuickPickOptions<T>): Promise<T[] | undefined> {
    const { promise, resolve } = Promise.withResolvers<T[] | undefined>();
    close();
    setActive({ kind: 'pick', options: { ...erase(options), canPickMany: true }, resolve: (items) => resolve(items as T[] | undefined) });
    return promise;
}

export function showInputBox(options: InputBoxOptions): Promise<string | undefined> {
    const { promise, resolve } = Promise.withResolvers<string | undefined>();
    close();
    setActive({ kind: 'input', options, resolve });
    return promise;
}

/** Called by the component when the user accepts or cancels. */
export function finishQuickInput(result: QuickPickItem[] | string | undefined): void {
    const current = active();
    setActive(undefined);
    if (!current) return;
    if (current.kind === 'pick') current.resolve(result as QuickPickItem[] | undefined);
    else current.resolve(result as string | undefined);
}

/** Fuzzy-filters items by label (and description), sorted by score. */
export function filterItems<T extends QuickPickItem>(items: T[], query: string, matchOnDescription = false): T[] {
    const trimmed = query.trim();
    if (!trimmed) return items.map((item) => ({ ...item, labelHighlights: undefined, descriptionHighlights: undefined }));
    const scored: { item: T; score: number }[] = [];
    for (const item of items) {
        const label = matchesFuzzyIconAware(trimmed, item.label);
        const description = matchOnDescription && item.description ? matchesFuzzyIconAware(trimmed, item.description) : undefined;
        if (!label && !description) {
            if (item.alwaysShow) scored.push({ item, score: -1000 });
            continue;
        }
        scored.push({
            item: { ...item, labelHighlights: label?.positions, descriptionHighlights: label ? undefined : description?.positions, separator: undefined },
            score: Math.max(label?.score ?? -1000, (description?.score ?? -1000) - 5),
        });
    }
    return scored.toSorted((a, b) => b.score - a.score).map((s) => s.item);
}

export interface QuickAccessProvider {
    prefix: string;
    placeholder: string;
    /** One line shown in the `?` help list. */
    help: string;
    provide(query: string): QuickPickItem[] | Promise<QuickPickItem[]>;
    accept(item: QuickPickItem, query: string): void;
    activate?(item: QuickPickItem | undefined, query: string): void;
}

const providers: QuickAccessProvider[] = [];

export function registerQuickAccess(provider: QuickAccessProvider): void {
    providers.push(provider);
    providers.sort((a, b) => b.prefix.length - a.prefix.length);
}

export function quickAccessProviders(): QuickAccessProvider[] {
    return providers;
}

function providerFor(value: string): QuickAccessProvider | undefined {
    return providers.find((p) => value.startsWith(p.prefix));
}

/** Opens the quick access picker (Cmd+P). The prefix of the typed text picks the provider. */
export function openQuickAccess(value = ''): void {
    let current = providerFor(value);
    void showQuickPick({
        value,
        placeholder: current?.placeholder,
        items: (query) => {
            current = providerFor(query);
            return current ? current.provide(query.slice(current.prefix.length)) : [];
        },
        onActive: (item) => current?.activate?.(item, ''),
        onAccept: (item, query) => {
            const provider = providerFor(query);
            if (item && provider) provider.accept(item, query.slice(provider.prefix.length));
        },
    });
}
