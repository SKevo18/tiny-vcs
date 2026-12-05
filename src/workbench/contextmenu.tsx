import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import './contextmenu.css';
import { Codicon, FileIcon, KeybindingLabel } from './ui';

export interface MenuItem {
    label?: string;
    icon?: string;
    /** File name whose Seti icon is shown in front of the label. */
    fileIcon?: string;
    /** Tooltip of the item. */
    title?: string;
    keybinding?: string;
    disabled?: boolean;
    checked?: boolean;
    separator?: boolean;
    run?: () => unknown;
    submenu?: MenuItem[];
}

interface OpenMenu {
    x: number;
    y: number;
    items: MenuItem[];
    /** Element focused when the menu opened. Commands run after focus is back there, so Select All finds its text field. */
    returnFocus?: HTMLElement;
}

const [menu, setMenu] = createSignal<OpenMenu | undefined>();

/** Opens a context menu at the mouse position. Separators between hidden groups collapse. */
export function showContextMenu(event: MouseEvent, items: MenuItem[]): void {
    event.preventDefault();
    event.stopPropagation();
    showMenuAt(event.clientX, event.clientY, items);
}

/** Opens a menu at a fixed position, like below a menu bar button. */
export function showMenuAt(x: number, y: number, items: MenuItem[]): void {
    const cleaned = items.filter((item, i, all) => !item.separator || (i > 0 && i < all.length - 1 && !all[i - 1].separator));
    const focused = document.activeElement;
    setMenu({ x, y, items: cleaned, returnFocus: focused instanceof HTMLElement && focused !== document.body ? focused : undefined });
}

function MenuList(props: { items: MenuItem[]; x: number; y: number; onDone: (restoreFocus: boolean) => void }) {
    let element!: HTMLDivElement;
    const [position, setPosition] = createSignal({ x: props.x, y: props.y });
    const [submenu, setSubmenu] = createSignal<{ items: MenuItem[]; x: number; y: number } | undefined>();
    onMount(() => {
        const rect = element.getBoundingClientRect();
        setPosition({
            x: Math.min(props.x, window.innerWidth - rect.width - 4),
            y: Math.min(props.y, window.innerHeight - rect.height - 4),
        });
        element.focus();
    });
    return (
        <>
            <div
                class="context-menu"
                ref={element}
                tabIndex={-1}
                style={{ left: `${position().x}px`, top: `${position().y}px` }}
                onContextMenu={(e) => e.preventDefault()}
                onKeyDown={(e) => {
                    if (e.key === 'Escape') props.onDone(true);
                }}
            >
                <For each={props.items}>
                    {(item) =>
                        item.separator ? (
                            <div class="context-menu-separator" />
                        ) : (
                            <div
                                class="context-menu-item"
                                classList={{ disabled: item.disabled ?? false, open: submenu()?.items === item.submenu && Boolean(item.submenu) }}
                                title={item.title}
                                onMouseEnter={(e) => {
                                    if (!item.submenu) return setSubmenu(undefined);
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    setSubmenu({ items: item.submenu, x: rect.right, y: rect.top - 4 });
                                }}
                                onClick={(e) => {
                                    if (item.submenu && !item.disabled) {
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        setSubmenu({ items: item.submenu, x: rect.right, y: rect.top - 4 });
                                        return;
                                    }
                                    if (item.disabled) return;
                                    props.onDone(true);
                                    void item.run?.();
                                }}
                            >
                                <span class="context-menu-check">
                                    <Show when={item.checked} fallback={<Show when={item.icon}>{(icon) => <Codicon name={icon()} />}</Show>}>
                                        <Codicon name="check" />
                                    </Show>
                                </span>
                                <Show when={item.fileIcon}>{(name) => <FileIcon name={name()} class="context-menu-file-icon" />}</Show>
                                <span class="context-menu-label">{item.label}</span>
                                <KeybindingLabel keys={item.keybinding} />
                                <Show when={item.submenu}>
                                    <Codicon name="chevron-right" class="context-menu-submenu-indicator" />
                                </Show>
                            </div>
                        )
                    }
                </For>
            </div>
            <Show when={submenu()} keyed>
                {(sub) => <MenuList items={sub.items} x={sub.x} y={sub.y} onDone={props.onDone} />}
            </Show>
        </>
    );
}

export function ContextMenuHost() {
    const close = (restoreFocus = false) => {
        const target = restoreFocus ? menu()?.returnFocus : undefined;
        setMenu(undefined);
        if (target?.isConnected) target.focus();
    };
    onMount(() => {
        const onPointer = (e: MouseEvent) => {
            if (!(e.target as Element).closest('.context-menu')) close();
        };
        const onBlur = () => close();
        window.addEventListener('mousedown', onPointer, true);
        window.addEventListener('blur', onBlur);
        onCleanup(() => {
            window.removeEventListener('mousedown', onPointer, true);
            window.removeEventListener('blur', onBlur);
        });
    });
    return <Show when={menu()} keyed>{(open) => <MenuList items={open.items} x={open.x} y={open.y} onDone={close} />}</Show>;
}
