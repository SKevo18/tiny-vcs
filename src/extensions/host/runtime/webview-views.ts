import type { ExtensionInfo } from '../dto';
import { CancellationTokenSource, Disposable, EventEmitter } from './events';
import { rpc } from './host';
import { Webview } from './webview';
import type { WebviewViewInfoDto } from './webview-dto';

/** VS Code's `WebviewViewProvider`. */
export interface WebviewViewProvider {
    resolveWebviewView(view: WebviewView, context: { readonly state: unknown }, token: unknown): void | PromiseLike<void>;
}

export interface WebviewViewOptions {
    readonly webviewOptions?: { readonly retainContextWhenHidden?: boolean };
}

interface Registration {
    extension: ExtensionInfo;
    provider: WebviewViewProvider;
}

const providers = new Map<string, Registration>();
const views = new Map<string, WebviewView>();
let handlersInstalled = false;

/** VS Code's `WebviewView`, a webview in a view the extension declared with `"type": "webview"`. */
export class WebviewView {
    readonly viewType: string;
    readonly webview: Webview;
    readonly #visibility = new EventEmitter<void>();
    readonly #disposed = new EventEmitter<void>();
    readonly onDidChangeVisibility = this.#visibility.event;
    readonly onDidDispose = this.#disposed.event;
    #info: WebviewViewInfoDto;
    #visible = true;

    constructor(viewType: string, webview: Webview, title: string | undefined) {
        this.viewType = viewType;
        this.webview = webview;
        this.#info = { title };
    }

    get title(): string | undefined {
        return this.#info.title;
    }

    set title(value: string | undefined) {
        this.#setInfo({ title: value });
    }

    get description(): string | undefined {
        return this.#info.description;
    }

    set description(value: string | undefined) {
        this.#setInfo({ description: value });
    }

    get badge(): { value: number; tooltip: string } | undefined {
        return this.#info.badge;
    }

    set badge(value: { value: number; tooltip: string } | undefined) {
        this.#setInfo({ badge: value ? { value: value.value, tooltip: value.tooltip } : undefined });
    }

    get visible(): boolean {
        return this.#visible;
    }

    show(preserveFocus?: boolean): void {
        rpc().notify('$webviewViewShow', this.viewType, preserveFocus === true);
    }

    #setInfo(change: WebviewViewInfoDto) {
        this.#info = { ...this.#info, ...change };
        rpc().notify('$webviewViewSetInfo', this.webview.id, this.#info);
    }

    acceptVisibility(visible: boolean): void {
        if (this.#visible === visible) return;
        this.#visible = visible;
        this.#visibility.fire();
    }

    acceptDispose(): void {
        this.#disposed.fire();
        this.#disposed.dispose();
        this.#visibility.dispose();
        this.webview.dispose();
    }
}

async function resolve(viewType: string, webviewId: string, title: string | undefined, state: unknown): Promise<boolean> {
    const registration = providers.get(viewType);
    if (!registration) return false;
    const view = new WebviewView(viewType, new Webview(webviewId, registration.extension, {}), title);
    views.set(webviewId, view);
    await registration.provider.resolveWebviewView(view, { state: state ?? undefined }, new CancellationTokenSource().token);
    return true;
}

function installHandlers() {
    if (handlersInstalled) return;
    handlersInstalled = true;
    rpc().handle('$resolveWebviewView', resolve);
    rpc().handle('$webviewViewVisibility', (webviewId: string, visible: boolean) => views.get(webviewId)?.acceptVisibility(visible));
    rpc().handle('$webviewViewDisposed', (webviewId: string) => {
        views.get(webviewId)?.acceptDispose();
        views.delete(webviewId);
    });
}

/** VS Code's `window.registerWebviewViewProvider`. The window resolves the view when it first shows. */
export function registerWebviewViewProvider(extension: ExtensionInfo, viewType: string, provider: WebviewViewProvider, options?: WebviewViewOptions): Disposable {
    if (providers.has(viewType)) throw new Error(`View provider for '${viewType}' already registered`);
    installHandlers();
    providers.set(viewType, { extension, provider });
    rpc().notify('$registerWebviewViewProvider', viewType, extension.id, options?.webviewOptions?.retainContextWhenHidden === true);
    return new Disposable(() => {
        providers.delete(viewType);
        rpc().notify('$unregisterWebviewViewProvider', viewType);
    });
}
