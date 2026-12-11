import type { ExtensionInfo } from '../dto';
import { CancellationTokenSource, Disposable, EventEmitter } from './events';
import { rpc } from './host';
import { ViewColumn } from './ui-types';
import { Uri } from './uri';
import { optionsDto, Webview, type WebviewOptions } from './webview';
import type { PanelIconDto, PanelViewStateDto, WebviewOptionsDto } from './webview-dto';
import { openTextDocument } from './workspace';

/** VS Code's `WebviewPanelOptions`. */
export interface WebviewPanelOptions {
    readonly enableFindWidget?: boolean;
    readonly retainContextWhenHidden?: boolean;
}

type ShowOptions = number | { readonly viewColumn: number; readonly preserveFocus?: boolean } | undefined;
type IconPath = Uri | { readonly light: Uri; readonly dark: Uri } | undefined;

interface Serializer {
    deserializeWebviewPanel(panel: WebviewPanel, state: unknown): PromiseLike<void>;
}

interface CustomDocument {
    readonly uri: Uri;
    dispose(): void;
}

/** A `CustomTextEditorProvider`, or a `CustomReadonlyEditorProvider` that opens its own documents. */
interface CustomEditorProvider {
    resolveCustomTextEditor?(document: unknown, panel: WebviewPanel, token: unknown): void | PromiseLike<void>;
    openCustomDocument?(uri: Uri, context: { backupId?: string; untitledDocumentData?: Uint8Array }, token: unknown): CustomDocument | PromiseLike<CustomDocument>;
    resolveCustomEditor?(document: CustomDocument, panel: WebviewPanel, token: unknown): void | PromiseLike<void>;
}

interface CustomEditorOptions {
    readonly webviewOptions?: WebviewPanelOptions;
}

const panels = new Map<string, WebviewPanel>();
const serializers = new Map<string, { extension: ExtensionInfo; serializer: Serializer }>();
const customEditors = new Map<string, { extension: ExtensionInfo; provider: CustomEditorProvider; options: CustomEditorOptions }>();
let handlersInstalled = false;

function iconDto(icon: IconPath): PanelIconDto | undefined {
    if (!icon) return undefined;
    const source = (uri: Uri) => (uri.scheme === 'file' ? uri.fsPath : uri.toString());
    return Uri.isUri(icon) ? { light: source(icon), dark: source(icon) } : { light: source(icon.light), dark: source(icon.dark) };
}

/** VS Code's `WebviewPanel`, a webview in an editor tab. */
export class WebviewPanel {
    readonly viewType: string;
    readonly webview: Webview;
    readonly options: WebviewPanelOptions;
    readonly #viewState = new EventEmitter<{ webviewPanel: WebviewPanel }>();
    readonly #disposed = new EventEmitter<void>();
    readonly onDidChangeViewState = this.#viewState.event;
    readonly onDidDispose = this.#disposed.event;
    #title: string;
    #iconPath: IconPath;
    #state: PanelViewStateDto;
    #isDisposed = false;

    constructor(webview: Webview, viewType: string, title: string, options: WebviewPanelOptions, viewColumn: number) {
        this.webview = webview;
        this.viewType = viewType;
        this.#title = title;
        this.options = options;
        this.#state = { active: true, visible: true, viewColumn: viewColumn > 0 ? viewColumn : ViewColumn.One };
    }

    get title(): string {
        return this.#title;
    }

    set title(value: string) {
        this.#title = value;
        if (!this.#isDisposed) rpc().notify('$webviewPanelSetTitle', this.webview.id, value);
    }

    get iconPath(): IconPath {
        return this.#iconPath;
    }

    set iconPath(value: IconPath) {
        this.#iconPath = value;
        if (!this.#isDisposed) rpc().notify('$webviewPanelSetIcon', this.webview.id, iconDto(value) ?? null);
    }

    get viewColumn(): number {
        return this.#state.viewColumn;
    }

    get active(): boolean {
        return this.#state.active;
    }

    get visible(): boolean {
        return this.#state.visible;
    }

    reveal(viewColumn?: number, preserveFocus?: boolean): void {
        if (!this.#isDisposed) rpc().notify('$webviewPanelReveal', this.webview.id, viewColumn ?? null, preserveFocus === true);
    }

    dispose(): void {
        if (this.#isDisposed) return;
        rpc().notify('$webviewPanelDispose', this.webview.id);
        this.acceptDispose();
    }

    acceptViewState(state: PanelViewStateDto): void {
        const previous = this.#state;
        this.#state = state;
        if (previous.active !== state.active || previous.visible !== state.visible || previous.viewColumn !== state.viewColumn) this.#viewState.fire({ webviewPanel: this });
    }

    acceptDispose(): void {
        if (this.#isDisposed) return;
        this.#isDisposed = true;
        panels.delete(this.webview.id);
        this.#disposed.fire();
        this.#disposed.dispose();
        this.#viewState.dispose();
        this.webview.dispose();
    }
}

function installHandlers() {
    if (handlersInstalled) return;
    handlersInstalled = true;
    rpc().handle('$webviewPanelViewState', (id: string, state: PanelViewStateDto) => panels.get(id)?.acceptViewState(state));
    rpc().handle('$webviewPanelDisposed', (id: string) => panels.get(id)?.acceptDispose());
    rpc().handle('$deserializeWebviewPanel', deserialize);
    rpc().handle('$resolveCustomEditor', resolveCustomEditor);
}

function openPanel(extension: ExtensionInfo, id: string, viewType: string, title: string, showOptions: ShowOptions, options: WebviewPanelOptions & WebviewOptions, resource?: string): WebviewPanel {
    installHandlers();
    const viewColumn = (typeof showOptions === 'number' ? showOptions : showOptions?.viewColumn) ?? ViewColumn.Active;
    const preserveFocus = typeof showOptions === 'object' && showOptions.preserveFocus === true;
    const panel = new WebviewPanel(new Webview(id, extension, options), viewType, title, options, viewColumn);
    panels.set(id, panel);
    rpc().notify('$createWebviewPanel', {
        id,
        extensionId: extension.id,
        viewType,
        title,
        viewColumn,
        preserveFocus,
        retainContextWhenHidden: options.retainContextWhenHidden === true,
        options: optionsDto(extension, options),
        resource,
    });
    return panel;
}

/** VS Code's `window.createWebviewPanel`. */
export function createWebviewPanel(extension: ExtensionInfo, viewType: string, title: string, showOptions: ShowOptions, options: WebviewPanelOptions & WebviewOptions = {}): WebviewPanel {
    return openPanel(extension, crypto.randomUUID(), viewType, title, showOptions, options);
}

/** VS Code's `window.registerWebviewPanelSerializer`. The window asks it to restore the panels of its type after a reload. */
export function registerWebviewPanelSerializer(extension: ExtensionInfo, viewType: string, serializer: Serializer): Disposable {
    if (serializers.has(viewType)) throw new Error(`A webview panel serializer for '${viewType}' is already registered`);
    installHandlers();
    serializers.set(viewType, { extension, serializer });
    rpc().notify('$registerWebviewPanelSerializer', viewType);
    return new Disposable(() => serializers.delete(viewType));
}

async function deserialize(id: string, viewType: string, title: string, state: unknown, viewColumn: number, options: WebviewOptionsDto & { retainContextWhenHidden: boolean }): Promise<boolean> {
    const entry = serializers.get(viewType);
    if (!entry) return false;
    const webviewOptions = {
        enableScripts: options.enableScripts,
        enableForms: options.enableForms,
        enableCommandUris: options.enableCommandUris,
        localResourceRoots: options.roots.map((root) => Uri.file(root)),
        retainContextWhenHidden: options.retainContextWhenHidden,
    };
    const panel = openPanel(entry.extension, id, viewType, title, { viewColumn, preserveFocus: true }, webviewOptions);
    await entry.serializer.deserializeWebviewPanel(panel, state);
    return true;
}

/** VS Code's `window.registerCustomEditorProvider`. Files matching the extension's `customEditors` selectors open in its webview. */
export function registerCustomEditorProvider(extension: ExtensionInfo, viewType: string, provider: CustomEditorProvider, options: CustomEditorOptions = {}): Disposable {
    if (customEditors.has(viewType)) throw new Error(`A custom editor provider for '${viewType}' is already registered`);
    installHandlers();
    customEditors.set(viewType, { extension, provider, options });
    rpc().notify('$registerCustomEditorProvider', viewType);
    return new Disposable(() => {
        customEditors.delete(viewType);
        rpc().notify('$unregisterCustomEditorProvider', viewType);
    });
}

async function resolveCustomEditor(id: string, viewType: string, resource: string, title: string, viewColumn: number): Promise<boolean> {
    const entry = customEditors.get(viewType);
    if (!entry) return false;
    const uri = Uri.parse(resource);
    const token = new CancellationTokenSource().token;
    const panel = openPanel(entry.extension, id, viewType, title, viewColumn, entry.options.webviewOptions ?? {}, resource);
    const { provider } = entry;
    if (provider.resolveCustomTextEditor) {
        await provider.resolveCustomTextEditor(await openTextDocument(uri), panel, token);
    } else if (provider.openCustomDocument && provider.resolveCustomEditor) {
        const document = await provider.openCustomDocument(uri, {}, token);
        panel.onDidDispose(() => document.dispose());
        await provider.resolveCustomEditor(document, panel, token);
    }
    return true;
}
