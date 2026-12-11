import '../styles/layout.css';
import { Show } from 'solid-js';
import { EditorArea } from '../editor/EditorArea';
import { setting } from '../lib/settings';
import { ContextMenuHost } from './contextmenu';
import { DialogHost } from './dialog';
import { isLocationVisible, LAYOUT_DEFAULTS, layout, panelPosition, setLayout, sidebarOnRight } from './layout';
import { StatusBar, TitleBar, Toasts } from './Parts';
import { QuickInput } from './QuickInputWidget';
import { Sash } from './Sash';
import { PanelPart, SideBarPart } from './ViewParts';

const MIN_SIDEBAR = 170;
const MIN_PANEL = 80;

/** A side bar on one side of the editor. Flex order puts the left one first, so moving it does not remount it. */
function SidePart(props: { location: 'sidebar' | 'auxiliarybar'; side: 'left' | 'right' }) {
    const key = () => (props.location === 'sidebar' ? 'sidebarWidth' : 'auxiliaryBarWidth');
    const left = () => props.side === 'left';
    let start = 0;
    return (
        <Show when={isLocationVisible(props.location)}>
            <div class="sidebar-container" classList={{ [props.side]: true, auxiliarybar: props.location === 'auxiliarybar' }} style={{ width: `${layout()[key()]}px`, order: left() ? 0 : 4 }}>
                <SideBarPart location={props.location} />
            </div>
            <Sash
                orientation="vertical"
                style={{ order: left() ? 1 : 3 }}
                onStart={() => (start = layout()[key()])}
                onDrag={(delta) => setLayout({ [key()]: Math.max(MIN_SIDEBAR, Math.min(window.innerWidth * 0.7, start + (left() ? delta : -delta))) })}
                onReset={() => setLayout({ [key()]: LAYOUT_DEFAULTS[key()] })}
            />
        </Show>
    );
}

/** The editor area with the panel docked at the bottom, top, left or right. */
function EditorColumn() {
    let column: HTMLDivElement | undefined;
    let start = 0;
    const panelShown = () => isLocationVisible('panel');
    const vertical = () => panelPosition() === 'left' || panelPosition() === 'right';
    const grows = () => panelPosition() === 'top' || panelPosition() === 'left';
    const resize = (delta: number) => {
        const signed = grows() ? delta : -delta;
        if (vertical()) setLayout({ panelWidth: Math.max(MIN_PANEL * 2, Math.min((column?.clientWidth ?? 1200) - 200, start + signed)) });
        else setLayout({ panelHeight: Math.max(MIN_PANEL, Math.min((column?.clientHeight ?? 800) - 100, start + signed)) });
    };
    const size = () => {
        if (layout().panelMaximized) return undefined;
        return vertical() ? { width: `${layout().panelWidth}px` } : { height: `${layout().panelHeight}px` };
    };
    return (
        <div class={`editor-column panel-${panelPosition()}`} ref={column}>
            <Show when={!(panelShown() && layout().panelMaximized)}>
                <EditorArea />
            </Show>
            <Show when={panelShown()}>
                <Show when={!layout().panelMaximized}>
                    <Sash
                        orientation={vertical() ? 'vertical' : 'horizontal'}
                        onStart={() => (start = vertical() ? layout().panelWidth : layout().panelHeight)}
                        onDrag={resize}
                        onReset={() => setLayout(vertical() ? { panelWidth: LAYOUT_DEFAULTS.panelWidth } : { panelHeight: LAYOUT_DEFAULTS.panelHeight })}
                    />
                </Show>
                <div class="panel-container" classList={{ maximized: layout().panelMaximized }} style={size()}>
                    <PanelPart />
                </div>
            </Show>
        </div>
    );
}

export function Workbench() {
    const primarySide = () => (sidebarOnRight() ? 'right' : 'left');
    return (
        <div class="workbench" classList={{ 'zen-mode': layout().zenMode }}>
            <Show when={!layout().zenMode}>
                <TitleBar />
            </Show>
            <div class="workbench-main">
                <SidePart location="sidebar" side={primarySide()} />
                <EditorColumn />
                <SidePart location="auxiliarybar" side={primarySide() === 'left' ? 'right' : 'left'} />
            </div>
            <Show when={setting<boolean>('workbench.statusBar.visible') && !layout().zenMode}>
                <StatusBar />
            </Show>
            <QuickInput />
            <ContextMenuHost />
            <DialogHost />
            <Toasts />
        </div>
    );
}
