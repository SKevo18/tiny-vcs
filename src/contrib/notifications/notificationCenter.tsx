import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { registerCommands } from '@/lib/commands';
import { fromNow } from '@/lib/format';
import { clearNotifications, type Notification, notificationHistory } from '@/workbench/notifications';
import { Button, Codicon, Toolbar } from '@/workbench/ui';

const SEVERITY_ICONS: Record<Notification['severity'], string> = { info: 'info', warning: 'warning', error: 'error' };

const [open, setOpen] = createSignal(false);
const [hidden, setHidden] = createSignal<ReadonlySet<number>>(new Set());

const visible = () => notificationHistory().filter((n) => !hidden().has(n.id));

function dismissOne(id: number) {
    const next = new Set(hidden()).add(id);
    if (notificationHistory().every((n) => next.has(n.id))) {
        clearAll();
        return;
    }
    setHidden(next);
}

function clearAll() {
    clearNotifications();
    setHidden(new Set<number>());
}

function NotificationItem(props: { notification: Notification }) {
    return (
        <div class={`nc-item ${props.notification.severity}`}>
            <Codicon name={SEVERITY_ICONS[props.notification.severity]} class="nc-icon" />
            <div class="nc-texts">
                <div class="nc-message selectable">{props.notification.message}</div>
                <Show when={props.notification.detail}>
                    <div class="nc-detail selectable">{props.notification.detail}</div>
                </Show>
                <div class="nc-footer">
                    <span class="nc-source">
                        <Show when={props.notification.source}>
                            <span>Source: {props.notification.source}</span>
                        </Show>
                        <span>{fromNow(props.notification.time / 1000)}</span>
                    </span>
                    <div class="nc-actions">
                        <For each={props.notification.actions}>
                            {(action) => (
                                <Button secondary={!action.primary} onClick={() => void action.run()}>
                                    {action.label}
                                </Button>
                            )}
                        </For>
                    </div>
                </div>
            </div>
            <button type="button" class="action-button nc-dismiss" title="Clear Notification" onClick={() => dismissOne(props.notification.id)}>
                <Codicon name="close" />
            </button>
        </div>
    );
}

function NotificationCenter() {
    let panel!: HTMLDivElement;
    onMount(() => {
        const outside = (event: MouseEvent) => {
            const target = event.target as Element | null;
            if (!target || panel.contains(target) || target.closest('.status-item')?.querySelector('.codicon-bell, .codicon-bell-dot')) return;
            setOpen(false);
        };
        const escape = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
        document.addEventListener('mousedown', outside, true);
        document.addEventListener('keydown', escape);
        onCleanup(() => {
            document.removeEventListener('mousedown', outside, true);
            document.removeEventListener('keydown', escape);
        });
    });
    return (
        <div class="notification-center" ref={panel} role="dialog" aria-label="Notifications">
            <div class="nc-header">
                <span class="nc-title">{visible().length > 0 ? 'Notifications' : 'No New Notifications'}</span>
                <Toolbar
                    actions={[
                        { icon: 'clear-all', title: 'Clear All Notifications', run: clearAll },
                        { icon: 'chevron-down', title: 'Hide Notifications', run: () => setOpen(false) },
                    ]}
                />
            </div>
            <div class="nc-list">
                <For each={visible()}>{(notification) => <NotificationItem notification={notification} />}</For>
            </div>
        </div>
    );
}

/** Notification center popup opened from the status bar bell. */
export function registerNotificationCenter(): void {
    const host = document.createElement('div');
    host.className = 'notification-center-host';
    document.body.append(host);
    render(() => <Show when={open()}>{<NotificationCenter />}</Show>, host);
    registerCommands([
        { id: 'notifications.showList', title: 'Toggle Notifications', category: 'Notifications', icon: 'bell', run: () => setOpen(!open()) },
        { id: 'notifications.hideList', title: 'Hide Notifications', category: 'Notifications', run: () => setOpen(false) },
        { id: 'notifications.clearAll', title: 'Clear All Notifications', category: 'Notifications', icon: 'clear-all', run: clearAll },
    ]);
}
