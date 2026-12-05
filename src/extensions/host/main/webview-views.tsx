import { type Accessor, createEffect, createSignal, onMount, Show } from 'solid-js';
import { whenSignal } from '../../../lib/context';
import { executeCommand, getCommand } from '../../../lib/commands';
import { loadState, saveState } from '../../../lib/storage';
import { notify } from '../../../workbench/notifications';
import { workspace } from '../../../workspace';
import { ViewSection } from '../../../workbench/ui';
import type { WebviewViewInfoDto } from '../runtime/webview-dto';
import { fireActivationEvent } from './activation';
import type { HostConnection } from './connection';
import { createWebview, disposeWebview, focusWebview, WebviewSurface } from './webview';

interface Provider {
    connection: HostConnection;
    extensionId: string;
    retain: boolean;
}

interface LiveView {
    webviewId: string;
    connection: HostConnection;
    info: Accessor<WebviewViewInfoDto>;
    setInfo: (info: WebviewViewInfoDto) => void;
}

const [providers, setProviders] = createSignal<ReadonlyMap<string, Provider>>(new Map());
const [live, setLive] = createSignal<ReadonlyMap<string, LiveView>>(new Map());
/** The last `setState` of each view, handed to the next `resolveWebviewView` after the view hid or the window reloaded. */
let savedState: Map<string, unknown> | undefined;

function stateKey(): string {
    return `webviewViewState:${workspace()?.root ?? ''}`;
}

async function loadSavedState(): Promise<Map<string, unknown>> {
    savedState ??= new Map(Object.entries(await loadState<Record<string, unknown>>(stateKey(), {})));
    return savedState;
}

function saveViewState(viewType: string, value: unknown) {
    savedState?.set(viewType, value);
    if (savedState) void saveState(stateKey(), Object.fromEntries(savedState));
}

function without<T>(map: ReadonlyMap<string, T>, key: string): ReadonlyMap<string, T> {
    const next = new Map(map);
    next.delete(key);
    return next;
}

function dropView(viewType: string) {
    const view = live().get(viewType);
    if (!view) return;
    setLive((map) => without(map, viewType));
    disposeWebview(view.webviewId);
    view.connection.rpc.notify('$webviewViewDisposed', view.webviewId);
}

/** Asks the extension to fill a view that is showing. A view without retained context gets a new webview each time it shows. */
async function resolveView(viewType: string, provider: Provider, title: string) {
    const webviewId = crypto.randomUUID();
    const [info, setInfo] = createSignal<WebviewViewInfoDto>({});
    const state = (await loadSavedState()).get(viewType);
    if (live().has(viewType)) return;
    const owner = {
        onState: (value: unknown) => saveViewState(viewType, value),
        onVisible: (visible: boolean) => {
            provider.connection.rpc.notify('$webviewViewVisibility', webviewId, visible);
            if (!visible && !provider.retain) queueMicrotask(() => live().get(viewType)?.webviewId === webviewId && dropView(viewType));
        },
    };
    createWebview(webviewId, provider.connection, { enableScripts: false, enableForms: false, enableCommandUris: false, roots: [] }, provider.retain, owner, state);
    setLive((map) => new Map(map).set(viewType, { webviewId, connection: provider.connection, info, setInfo }));
    try {
        await provider.connection.rpc.request('$resolveWebviewView', viewType, webviewId, title, state);
    } catch (err) {
        notify.error(err);
    }
}

function liveByWebview(webviewId: string): LiveView | undefined {
    return [...live().values()].find((view) => view.webviewId === webviewId);
}

export function installWebviewViews(connection: HostConnection): void {
    connection.rpc.handle('$registerWebviewViewProvider', (viewType: string, extensionId: string, retain: boolean) => setProviders((map) => new Map(map).set(viewType, { connection, extensionId, retain })));
    connection.rpc.handle('$unregisterWebviewViewProvider', (viewType: string) => {
        setProviders((map) => without(map, viewType));
        dropView(viewType);
    });
    connection.rpc.handle('$webviewViewSetInfo', (webviewId: string, info: WebviewViewInfoDto) => liveByWebview(webviewId)?.setInfo(info));
    connection.rpc.handle('$webviewViewShow', async (viewType: string, preserveFocus: boolean) => {
        if (getCommand(`${viewType}.focus`)) await executeCommand(`${viewType}.focus`);
        const view = live().get(viewType);
        if (view && !preserveFocus) focusWebview(view.webviewId);
    });
    connection.onDispose(() => {
        for (const [viewType, view] of live()) if (view.connection === connection) dropView(viewType);
        setProviders((map) => new Map([...map].filter(([, provider]) => provider.connection !== connection)));
    });
}

/** The body of an open webview view. It resolves the view while it is mounted and has no webview, so when the view shows. */
function WebviewViewBody(props: { viewId: string; title: string }) {
    const view = () => live().get(props.viewId);
    createEffect(() => {
        const provider = providers().get(props.viewId);
        if (provider && !view()) void resolveView(props.viewId, provider, props.title);
    });
    return <div class="webview-view">{view() ? <WebviewSurface id={view()?.webviewId ?? ''} /> : null}</div>;
}

/** A view an extension declared with `"type": "webview"` and fills through `registerWebviewViewProvider`. */
export function ExtensionWebviewView(props: { viewId: string; title: string; when?: string }) {
    const visible = whenSignal(props.when);
    const info = () => live().get(props.viewId)?.info() ?? {};
    const title = () => {
        const text = info().title ?? props.title;
        return info().description ? `${text} ${info().description}` : text;
    };
    onMount(() => void fireActivationEvent(`onView:${props.viewId}`));
    return (
        <Show when={visible()}>
            <ViewSection id={`ext.${props.viewId}`} title={title()} badge={info().badge?.value} grow>
                <Show when={providers().get(props.viewId)}>
                    <WebviewViewBody viewId={props.viewId} title={props.title} />
                </Show>
            </ViewSection>
        </Show>
    );
}
