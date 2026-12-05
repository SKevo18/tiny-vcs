import type { InputBoxOptionsDto, QuickPickItemDto, QuickPickOptionsDto } from '../dto';
import { type CancellationToken, EventEmitter } from './events';
import { rpc } from './host';
import { ThemeIcon } from './types';
import { QuickPickItemKind } from './ui-types';

export interface QuickPickItem {
    label: string;
    kind?: QuickPickItemKind;
    description?: string;
    detail?: string;
    picked?: boolean;
    alwaysShow?: boolean;
    iconPath?: unknown;
}

type MessageItem = string | { title: string; isCloseAffordance?: boolean };

export async function showMessage(extensionId: string, severity: 'info' | 'warning' | 'error', message: string, rest: unknown[]): Promise<MessageItem | undefined> {
    const first = rest[0];
    const options = first && typeof first === 'object' && !('title' in first) ? (first as { modal?: boolean; detail?: string }) : {};
    const items = (first === options ? rest.slice(1) : rest).filter((item): item is MessageItem => typeof item === 'string' || (typeof item === 'object' && item !== null && 'title' in item));
    const titles = items.map((item) => (typeof item === 'string' ? item : item.title));
    const index = await rpc().request<number | null>('$showMessage', severity, message, { modal: options.modal === true, detail: options.detail, extensionId }, titles);
    if (index === null || index === undefined) return options.modal ? items.find((i) => typeof i === 'object' && i.isCloseAffordance) : undefined;
    return items[index];
}

function toItemDto(item: string | QuickPickItem): QuickPickItemDto {
    if (typeof item === 'string') return { label: item };
    return {
        label: item.label,
        description: item.description,
        detail: item.detail,
        picked: item.picked,
        alwaysShow: item.alwaysShow,
        separator: item.kind === QuickPickItemKind.Separator,
        icon: item.iconPath instanceof ThemeIcon ? item.iconPath.id : undefined,
    };
}

interface PickOptions {
    title?: string;
    placeHolder?: string;
    canPickMany?: boolean;
    matchOnDescription?: boolean;
    matchOnDetail?: boolean;
}

export async function showQuickPick<T extends string | QuickPickItem>(itemsOrPromise: readonly T[] | Promise<readonly T[]>, options: PickOptions = {}, token?: CancellationToken): Promise<T | T[] | undefined> {
    const items = await itemsOrPromise;
    if (token?.isCancellationRequested) return undefined;
    const dto: QuickPickOptionsDto = { title: options.title, placeHolder: options.placeHolder, canPickMany: options.canPickMany, matchOnDescription: options.matchOnDescription, matchOnDetail: options.matchOnDetail };
    const request = rpc().request<number[] | null>('$showQuickPick', items.map(toItemDto), dto);
    token?.onCancellationRequested(() => rpc().notify('$closeQuickInput'));
    const picked = await request;
    if (!picked) return undefined;
    return options.canPickMany ? picked.map((i) => items[i]) : items[picked[0]];
}

interface InputOptions {
    title?: string;
    prompt?: string;
    placeHolder?: string;
    value?: string;
    valueSelection?: [number, number];
    password?: boolean;
    validateInput?: (value: string) => string | { message: string } | undefined | null | Promise<string | { message: string } | undefined | null>;
}

/** Shows the input box. The window cannot call back while typing, so validation runs on accept and re-opens the box. */
export async function showInputBox(options: InputOptions = {}, token?: CancellationToken): Promise<string | undefined> {
    let value = options.value;
    let validationMessage: string | undefined;
    token?.onCancellationRequested(() => rpc().notify('$closeQuickInput'));
    for (;;) {
        const dto: InputBoxOptionsDto = { title: options.title, prompt: options.prompt, placeHolder: options.placeHolder, value, valueSelection: value === options.value ? options.valueSelection : undefined, password: options.password, validationMessage };
        const result = await rpc().request<string | null>('$showInputBox', dto);
        if (result === null || result === undefined || token?.isCancellationRequested) return undefined;
        const problem = await options.validateInput?.(result);
        if (!problem) return result;
        validationMessage = typeof problem === 'string' ? problem : problem.message;
        value = result;
    }
}

let nextQuickPick = 1;
const openPicks = new Map<number, { acceptEvent(kind: 'value' | 'active' | 'accept' | 'hide', payload: string | number[] | undefined): void }>();

/** VS Code's `createQuickPick`, with the parts Tiny VSC's picker supports. */
export class QuickPick<T extends QuickPickItem> {
    readonly #handle = nextQuickPick++;
    readonly #onDidChangeValue = new EventEmitter<string>();
    readonly #onDidAccept = new EventEmitter<void>();
    readonly #onDidHide = new EventEmitter<void>();
    readonly #onDidChangeSelection = new EventEmitter<readonly T[]>();
    readonly #onDidChangeActive = new EventEmitter<readonly T[]>();
    readonly onDidChangeValue = this.#onDidChangeValue.event;
    readonly onDidAccept = this.#onDidAccept.event;
    readonly onDidHide = this.#onDidHide.event;
    readonly onDidChangeSelection = this.#onDidChangeSelection.event;
    readonly onDidChangeActive = this.#onDidChangeActive.event;
    readonly onDidTriggerButton = new EventEmitter<unknown>().event;
    readonly onDidTriggerItemButton = new EventEmitter<unknown>().event;
    value = '';
    placeholder: string | undefined;
    title: string | undefined;
    step: number | undefined;
    totalSteps: number | undefined;
    enabled = true;
    ignoreFocusOut = false;
    canSelectMany = false;
    matchOnDescription = false;
    matchOnDetail = false;
    keepScrollPosition = false;
    sortByLabel = true;
    buttons: readonly unknown[] = [];
    activeItems: readonly T[] = [];
    selectedItems: readonly T[] = [];
    #items: readonly T[] = [];
    #busy = false;
    #shown = false;

    get items(): readonly T[] {
        return this.#items;
    }

    set items(items: readonly T[]) {
        this.#items = items;
        if (this.#shown) rpc().notify('$quickPickItems', this.#handle, items.map(toItemDto), this.#busy);
    }

    get busy(): boolean {
        return this.#busy;
    }

    set busy(busy: boolean) {
        this.#busy = busy;
        if (this.#shown) rpc().notify('$quickPickItems', this.#handle, this.#items.map(toItemDto), busy);
    }

    show(): void {
        if (this.#shown) return;
        this.#shown = true;
        openPicks.set(this.#handle, this);
        const options: QuickPickOptionsDto = { title: this.title, placeHolder: this.placeholder, canPickMany: this.canSelectMany, matchOnDescription: this.matchOnDescription, matchOnDetail: this.matchOnDetail, value: this.value };
        rpc().notify('$quickPickShow', this.#handle, this.#items.map(toItemDto), this.#busy, options);
    }

    hide(): void {
        if (this.#shown) rpc().notify('$closeQuickInput');
    }

    dispose(): void {
        this.hide();
        this.#onDidAccept.dispose();
        this.#onDidChangeValue.dispose();
    }

    acceptEvent(kind: 'value' | 'active' | 'accept' | 'hide', payload: string | number[] | undefined): void {
        if (kind === 'value' && typeof payload === 'string') {
            this.value = payload;
            this.#onDidChangeValue.fire(payload);
        } else if (kind === 'active' && Array.isArray(payload)) {
            this.activeItems = payload.map((i) => this.#items[i]).filter(Boolean);
            this.#onDidChangeActive.fire(this.activeItems);
        } else if (kind === 'accept' && Array.isArray(payload)) {
            this.selectedItems = payload.map((i) => this.#items[i]).filter(Boolean);
            this.#onDidChangeSelection.fire(this.selectedItems);
            this.#onDidAccept.fire();
        } else if (kind === 'hide') {
            this.#shown = false;
            openPicks.delete(this.#handle);
            this.#onDidHide.fire();
        }
    }
}

/** VS Code's `createInputBox`. Accepting fires `onDidAccept` and the box stays open until `hide()`. */
export class InputBox {
    readonly #onDidAccept = new EventEmitter<void>();
    readonly #onDidHide = new EventEmitter<void>();
    readonly #onDidChangeValue = new EventEmitter<string>();
    readonly onDidAccept = this.#onDidAccept.event;
    readonly onDidHide = this.#onDidHide.event;
    readonly onDidChangeValue = this.#onDidChangeValue.event;
    readonly onDidTriggerButton = new EventEmitter<unknown>().event;
    value = '';
    placeholder: string | undefined;
    prompt: string | undefined;
    title: string | undefined;
    password = false;
    busy = false;
    enabled = true;
    ignoreFocusOut = false;
    validationMessage: string | undefined;
    valueSelection: [number, number] | undefined;
    buttons: readonly unknown[] = [];
    step: number | undefined;
    totalSteps: number | undefined;
    #open = false;

    show(): void {
        if (this.#open) return;
        this.#open = true;
        void this.#loop();
    }

    async #loop() {
        while (this.#open) {
            const dto: InputBoxOptionsDto = { title: this.title, prompt: this.prompt, placeHolder: this.placeholder, value: this.value, valueSelection: this.valueSelection, password: this.password, validationMessage: this.validationMessage };
            const result = await rpc().request<string | null>('$showInputBox', dto);
            if (result === null || result === undefined) break;
            if (result !== this.value) {
                this.value = result;
                this.#onDidChangeValue.fire(result);
            }
            this.#onDidAccept.fire();
            await Promise.resolve();
        }
        if (this.#open) this.#open = false;
        this.#onDidHide.fire();
    }

    hide(): void {
        if (!this.#open) return;
        this.#open = false;
        rpc().notify('$closeQuickInput');
    }

    dispose(): void {
        this.hide();
    }
}

export function installQuickInputHandlers(): void {
    rpc().handle('$quickPickEvent', (handle: number, kind: 'value' | 'active' | 'accept' | 'hide', payload?: string | number[]) => openPicks.get(handle)?.acceptEvent(kind, payload));
}
