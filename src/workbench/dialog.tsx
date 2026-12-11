import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Button, Codicon } from './ui';

export interface DialogOptions {
    message: string;
    detail?: string;
    severity?: 'info' | 'warning' | 'error';
    /** Button labels, primary first. Returns the clicked label, or undefined on cancel. */
    buttons: string[];
    cancel?: string;
    checkbox?: string;
}

export interface DialogResult {
    button: string | undefined;
    checked: boolean;
}

interface OpenDialog extends DialogOptions {
    resolve: (result: DialogResult) => void;
}

const [dialog, setDialog] = createSignal<OpenDialog | undefined>();

export function showDialog(options: DialogOptions): Promise<DialogResult> {
    const { promise, resolve } = Promise.withResolvers<DialogResult>();
    setDialog({ ...options, resolve });
    return promise;
}

/** Asks a yes/no question. Resolves true for the primary button. */
export async function confirm(message: string, detail?: string, primary = 'OK'): Promise<boolean> {
    const result = await showDialog({ message, detail, buttons: [primary], cancel: 'Cancel', severity: 'warning' });
    return result.button === primary;
}

function DialogBox(props: { dialog: OpenDialog }) {
    const [checked, setChecked] = createSignal(false);
    let box: HTMLDivElement | undefined;
    // Like VS Code, closing the dialog gives the focus back to where it was, such as the explorer.
    const returnFocus = document.activeElement;
    const finish = (button: string | undefined) => {
        setDialog(undefined);
        props.dialog.resolve({ button, checked: checked() });
    };
    // A modal dialog owns the keyboard. Enter picks the primary button, or the focused one, and Escape cancels.
    const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') return finish(undefined);
        const focused = document.activeElement;
        if (focused instanceof HTMLButtonElement && box?.contains(focused)) focused.click();
        else finish(props.dialog.buttons[0]);
    };
    onMount(() => {
        window.addEventListener('keydown', onKey, true);
        box?.querySelector<HTMLButtonElement>('.dialog-buttons .button')?.focus();
    });
    onCleanup(() => {
        window.removeEventListener('keydown', onKey, true);
        if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
    });
    const icon = () => ({ info: 'info', warning: 'warning', error: 'error' })[props.dialog.severity ?? 'info'];
    return (
        <div class="dialog-backdrop">
            <div class="dialog" role="dialog" aria-modal="true" ref={box}>
                <div class="dialog-body">
                    <Codicon name={icon()} class={`dialog-icon ${props.dialog.severity ?? 'info'}`} />
                    <div class="dialog-texts">
                        <div class="dialog-message">{props.dialog.message}</div>
                        <Show when={props.dialog.detail}>
                            <div class="dialog-detail">{props.dialog.detail}</div>
                        </Show>
                        <Show when={props.dialog.checkbox}>
                            <label class="dialog-checkbox">
                                <input type="checkbox" checked={checked()} onChange={(e) => setChecked(e.currentTarget.checked)} />
                                {props.dialog.checkbox}
                            </label>
                        </Show>
                    </div>
                </div>
                <div class="dialog-buttons">
                    <For each={props.dialog.buttons}>
                        {(label, index) => (
                            <Button secondary={index() > 0} onClick={() => finish(label)}>
                                {label}
                            </Button>
                        )}
                    </For>
                    <Show when={props.dialog.cancel}>
                        <Button secondary onClick={() => finish(undefined)}>
                            {props.dialog.cancel}
                        </Button>
                    </Show>
                </div>
            </div>
        </div>
    );
}

export function DialogHost() {
    return <Show when={dialog()} keyed>{(open) => <DialogBox dialog={open} />}</Show>;
}
