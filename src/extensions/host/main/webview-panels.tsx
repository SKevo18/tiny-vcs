import { createEffect, createRoot, createSignal, Show } from 'solid-js';
import { activateInput, closeEditor, editorState, moveEditor, openEditor, relabelWebviewInput, splitGroup } from '../../../editor/editors';
import { registerWebviewEditorHost, webviewInput, type WebviewInput } from '../../../editor/webviewEditors';
import { call } from '../../../lib/rpc';
import { loadState, saveState } from '../../../lib/storage';
import { notify } from '../../../workbench/notifications';
import { workspace } from '../../../workspace';
import { extensions } from '../../registry';
import type { CreatePanelDto, PanelIconDto, PanelViewStateDto, WebviewOptionsDto } from '../runtime/webview-dto';
import { fireActivationEvent } from './activation';
import type { HostConnection } from './connection';
import { createWebview, disposeWebview, focusWebview, webviewOptions, webviewState, WebviewSurface } from './webview';

interface PanelRecord {
    id: string;
    connection: HostConnection;
    extensionId: string;
    viewType: string;
    title: string;
    retain: boolean;
    resource?: string;
    viewState?: PanelViewStateDto;
}

/** A panel saved for its serializer to restore after a reload. */
interface SavedPanel {
    extensionId: string;
    viewType: string;
    title: string;
    state: unknown;
    viewColumn: number;
    retain: boolean;
    options: WebviewOptionsDto;
}

const panels = new Map<string, PanelRecord>();
/** Saved panels whose serializer has not restored them yet. They stay saved until it does. */
let pendingRestore: SavedPanel[] | undefined;
const restoringState = new Map<string, unknown>();
/** Bumped when panels open or close, so the view state effect sees them. */
const [panelsVersion, setPanelsVersion] = createSignal(0);

const inputId = (id: string) => `webview:${id}`;

function groupOf(id: string): { groupId: number; index: number } | undefined {
    const index = editorState.groups.findIndex((g) => g.inputs.some((i) => i.id === inputId(id)));
    return index === -1 ? undefined : { groupId: editorState.groups[index].id, index };
}

/** The editor group a `ViewColumn` names. `Beside` is the group right of the active one, created when missing. */
function groupForColumn(column: number): number {
    const active = editorState.groups.findIndex((g) => g.id === editorState.activeGroupId);
    if (column === -2) return editorState.groups[active + 1]?.id ?? splitGroup(editorState.activeGroupId, false);
    if (column < 1) return editorState.activeGroupId;
    return editorState.groups[column - 1]?.id ?? splitGroup(editorState.groups.at(-1)?.id, false);
}

function storageKey(): string {
    return `webviewPanels:${workspace()?.root ?? ''}`;
}

function persist() {
    if (!pendingRestore) return;
    const live = [...panels.values()].flatMap((panel): SavedPanel[] => {
        const options = webviewOptions(panel.id);
        if (!options || panel.resource) return [];
        const viewColumn = (groupOf(panel.id)?.index ?? 0) + 1;
        return [{ extensionId: panel.extensionId, viewType: panel.viewType, title: panel.title, state: webviewState(panel.id), viewColumn, retain: panel.retain, options }];
    });
    void saveState(storageKey(), [...pendingRestore, ...live]);
}

async function openPanel(connection: HostConnection, dto: CreatePanelDto) {
    const record: PanelRecord = { id: dto.id, connection, extensionId: dto.extensionId, viewType: dto.viewType, title: dto.title, retain: dto.retainContextWhenHidden, resource: dto.resource };
    panels.set(dto.id, record);
    setPanelsVersion((v) => v + 1);
    const owner = {
        onState: persist,
        onFocus: () => {
            const group = groupOf(dto.id);
            if (group && (editorState.activeGroupId !== group.groupId || editorState.groups[group.index].activeId !== inputId(dto.id))) activateInput(group.groupId, inputId(dto.id));
        },
    };
    createWebview(dto.id, connection, dto.options, dto.retainContextWhenHidden, owner, restoringState.get(dto.id));
    restoringState.delete(dto.id);
    await openEditor(webviewInput(dto.id, dto.viewType, dto.title, dto.resource), { groupId: groupForColumn(dto.viewColumn), preserveFocus: dto.preserveFocus });
    if (!dto.preserveFocus) focusWebview(dto.id);
    persist();
}

/** Closes a panel's tab. Closing the last tab disposes the panel through {@link closed}. */
function closePanel(id: string) {
    const group = groupOf(id);
    if (group) void closeEditor(group.groupId, inputId(id), true);
    else closed(id);
}

function closed(id: string) {
    const record = panels.get(id);
    if (!record) return;
    panels.delete(id);
    setPanelsVersion((v) => v + 1);
    disposeWebview(id);
    record.connection.rpc.notify('$webviewPanelDisposed', id);
    persist();
}

function reveal(id: string, column: number | null, preserveFocus: boolean) {
    const group = groupOf(id);
    if (!group) return;
    const target = column === null ? group.groupId : groupForColumn(column);
    if (target !== group.groupId) moveEditor(group.groupId, inputId(id), target, Number.MAX_SAFE_INTEGER);
    else activateInput(target, inputId(id));
    if (!preserveFocus) focusWebview(id);
}

async function iconUrls(icon: PanelIconDto): Promise<{ light: string; dark: string }> {
    const url = async (path: string) => {
        if (/^(https?|data):/.test(path)) return path;
        const mime = path.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
        return `data:${mime};base64,${await call<string>('fs.readBinary', { path })}`;
    };
    const [light, dark] = await Promise.all([url(icon.light), url(icon.dark)]);
    return { light, dark };
}

async function setIcon(id: string, icon: PanelIconDto | null) {
    const record = panels.get(id);
    if (!record) return;
    try {
        relabelWebviewInput(inputId(id), record.title, icon ? await iconUrls(icon) : undefined);
    } catch (err) {
        // A missing icon file leaves the tab with the default icon, as in VS Code.
        console.debug(`cannot load the icon of webview ${record.viewType}`, err);
    }
}

/** Restores the saved panels of `viewType` once its serializer registered. */
async function restore(connection: HostConnection, viewType: string) {
    const saved = (pendingRestore ?? []).filter((panel) => panel.viewType === viewType && connection.extensions.has(panel.extensionId));
    if (saved.length === 0) return;
    pendingRestore = pendingRestore?.filter((panel) => !saved.includes(panel));
    for (const panel of saved) {
        const id = crypto.randomUUID();
        restoringState.set(id, panel.state);
        try {
            await connection.rpc.request('$deserializeWebviewPanel', id, panel.viewType, panel.title, panel.state, panel.viewColumn, { ...panel.options, retainContextWhenHidden: panel.retain });
        } catch (err) {
            notify.error(err);
        }
        restoringState.delete(id);
    }
    persist();
}

/** Loads the panels saved by the last session and activates the extensions that restore them. */
async function loadSaved() {
    const saved = await loadState<SavedPanel[]>(storageKey(), []);
    pendingRestore = saved;
    createRoot(() =>
        createEffect(() => {
            const installed = new Set(extensions().map((e) => e.id));
            if (installed.size === 0 || !pendingRestore?.length) return;
            const types = new Set(pendingRestore.filter((panel) => installed.has(panel.extensionId)).map((panel) => panel.viewType));
            setTimeout(() => {
                for (const viewType of types) void fireActivationEvent(`onWebviewPanel:${viewType}`);
            });
        }),
    );
}

function trackViewState() {
    createRoot(() =>
        createEffect(() => {
            panelsVersion();
            for (const panel of panels.values()) {
                const group = groupOf(panel.id);
                if (!group) continue;
                const visible = editorState.groups[group.index].activeId === inputId(panel.id);
                const state = { visible, active: visible && editorState.activeGroupId === group.groupId, viewColumn: group.index + 1 };
                const previous = panel.viewState;
                if (previous?.visible === state.visible && previous.active === state.active && previous.viewColumn === state.viewColumn) continue;
                panel.viewState = state;
                panel.connection.rpc.notify('$webviewPanelViewState', panel.id, state);
            }
        }),
    );
}

function WebviewPanelEditor(props: { input: WebviewInput }) {
    return (
        <Show when={panels.has(props.input.webviewId)} fallback={<div class="empty-state">This webview is no longer available.</div>}>
            <WebviewSurface id={props.input.webviewId} />
        </Show>
    );
}

let started = false;

function start() {
    if (started) return;
    started = true;
    registerWebviewEditorHost({ component: WebviewPanelEditor, closed: (input) => closed(input.webviewId) });
    trackViewState();
    void loadSaved();
}

export function installWebviewPanels(connection: HostConnection): void {
    start();
    connection.rpc.handle('$createWebviewPanel', (dto: CreatePanelDto) => openPanel(connection, dto));
    connection.rpc.handle('$webviewPanelSetTitle', (id: string, title: string) => {
        const record = panels.get(id);
        if (!record) return;
        record.title = title;
        relabelWebviewInput(inputId(id), title, editorState.groups.flatMap((g) => g.inputs).find((i): i is WebviewInput => i.id === inputId(id) && i.kind === 'webview')?.icon);
        persist();
    });
    connection.rpc.handle('$webviewPanelSetIcon', setIcon);
    connection.rpc.handle('$webviewPanelReveal', reveal);
    connection.rpc.handle('$webviewPanelDispose', (id: string) => closePanel(id));
    connection.rpc.handle('$registerWebviewPanelSerializer', (viewType: string) => restore(connection, viewType));
    connection.onDispose(() => {
        for (const panel of [...panels.values()]) if (panel.connection === connection) closePanel(panel.id);
    });
}
