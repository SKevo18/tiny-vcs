import { createSignal, For, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { executeCommand } from '@/lib/commands';
import { keybindingFor } from '@/lib/keybindings';
import { loadState, saveState } from '@/lib/storage';
import { Codicon } from '@/workbench/ui';
import { focusedSession, sessions } from './manager';

interface ToolbarButton {
    icon: string;
    title: string;
    command: string;
    kind: string;
}

const [offset, setOffset] = createSignal(0);

function buttons(): ToolbarButton[] {
    const session = focusedSession();
    const stopped = session?.state() === 'stopped';
    const attach = session?.isAttach ?? false;
    return [
        stopped ? { icon: 'debug-continue', title: 'Continue', command: 'workbench.action.debug.continue', kind: 'continue' } : { icon: 'debug-pause', title: 'Pause', command: 'workbench.action.debug.pause', kind: 'pause' },
        { icon: 'debug-step-over', title: 'Step Over', command: 'workbench.action.debug.stepOver', kind: 'step' },
        { icon: 'debug-step-into', title: 'Step Into', command: 'workbench.action.debug.stepInto', kind: 'step' },
        { icon: 'debug-step-out', title: 'Step Out', command: 'workbench.action.debug.stepOut', kind: 'step' },
        { icon: 'debug-restart', title: 'Restart', command: 'workbench.action.debug.restart', kind: 'restart' },
        attach ? { icon: 'debug-disconnect', title: 'Disconnect', command: 'workbench.action.debug.disconnect', kind: 'stop' } : { icon: 'debug-stop', title: 'Stop', command: 'workbench.action.debug.stop', kind: 'stop' },
    ];
}

function startDrag(event: PointerEvent) {
    event.preventDefault();
    const startX = event.clientX;
    const startOffset = offset();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => {
        const limit = window.innerWidth / 2 - 120;
        setOffset(Math.max(-limit, Math.min(limit, startOffset + e.clientX - startX)));
    };
    const up = () => {
        target.removeEventListener('pointermove', move);
        saveState('debug.toolbarOffset', offset());
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up, { once: true });
}

/** The floating Continue, Step and Stop toolbar shown while a session runs. */
export function DebugToolbar() {
    onMount(async () => setOffset(await loadState('debug.toolbarOffset', 0)));
    const stepDisabled = () => focusedSession()?.state() !== 'stopped';
    return (
        <Show when={sessions().length > 0}>
            <Portal mount={document.body}>
                <div class="debug-toolbar" style={{ transform: `translateX(calc(-50% + ${offset()}px))` }}>
                    <div class="debug-toolbar-drag" title="Drag to move" onPointerDown={startDrag}>
                        <Codicon name="gripper" />
                    </div>
                    <For each={buttons()}>
                        {(button) => {
                            const disabled = () => button.kind === 'step' && stepDisabled();
                            const keys = keybindingFor(button.command);
                            return (
                                <button
                                    type="button"
                                    class={`action-button debug-toolbar-button ${button.kind}`}
                                    disabled={disabled()}
                                    title={keys ? `${button.title} (${keys})` : button.title}
                                    onClick={() => void executeCommand(button.command)}
                                >
                                    <Codicon name={button.icon} />
                                </button>
                            );
                        }}
                    </For>
                </div>
            </Portal>
        </Show>
    );
}
