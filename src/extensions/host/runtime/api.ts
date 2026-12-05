import type { ExtensionInfo } from '../dto';
import * as commands from './commands';
import { fromRange } from './convert';
import { documents } from './documents';
import { editors, TextEditorEdit, type TextEditor, type TextEditorDecorationType } from './editors';
import { createDebugApi } from './debug';
import { debugTypes } from './debug-types';
import { createEnv, translate } from './env';
import { CancellationError, CancellationTokenSource, Disposable, EventEmitter } from './events';
import { type FileDecorationProvider, registerFileDecorationProvider } from './file-decorations';
import { initData, NotSupportedError, reportIgnored, rpc } from './host';
import * as languageTypes from './language-types';
import * as languages from './languages';
import { moreLanguageRegistrations } from './languages-api';
import * as quickinput from './quickinput';
import { createTreeView, registerTreeDataProvider, type TreeDataProvider, type TreeViewOptions } from './tree';
import * as types from './types';
import * as ui from './ui';
import * as uiTypes from './ui-types';
import { Uri } from './uri';
import * as workspace from './workspace';
import { createTabGroups } from './window-more';
import { createWebviewPanel, registerCustomEditorProvider, registerWebviewPanelSerializer } from './webview-panels';
import { registerWebviewViewProvider } from './webview-views';
import { chatTypes, createChatNamespace, createLmNamespace } from './chat';
import { commentTypes, createCommentsNamespace } from './comments';
import { createNotebooksNamespace, notebookTypes } from './notebooks';
import { createTasksNamespace, taskTypes } from './tasks';
import * as terminals from './terminals';
import { testTypes } from './test-types';
import { createTestsNamespace } from './tests';
import { createAuthenticationApi } from './authentication';
import { isStandIn, STAND_INS, standInExtension } from './builtin-extensions';
import { createScmApi } from './scm';
import { registerTextDocumentContentProvider } from './content-providers';
import { mergeLive } from './live-object';

type DropFirst<T extends unknown[]> = T extends [unknown, ...infer Rest] ? Rest : never;

const EVENT_NAME = /^on(Did|Will)[A-Z]/;
const REGISTER_NAME = /^register[A-Z]/;

/**
 * Wraps a namespace so reading a member Tiny VSC lacks gives a clear error instead of undefined. Unknown
 * `onDid` and `onWill` events never fire and unknown `register` calls are accepted and ignored, so an extension
 * still activates. Other members, classes included, throw `NotSupportedError`.
 */
export function guard<T extends object>(name: string, target: T, extensionId?: string): T {
    const never = new EventEmitter<never>().event;
    return new Proxy(target, {
        get(object, property, receiver) {
            if (typeof property === 'symbol' || property in object) return Reflect.get(object, property, receiver);
            if (property === 'then' || property === 'toJSON' || property === '__esModule' || property === 'default') return undefined;
            const api = name ? `${name}.${property}` : property;
            if (EVENT_NAME.test(property)) {
                if (extensionId) reportIgnored(extensionId, api);
                return never;
            }
            if (REGISTER_NAME.test(property)) return ignored(extensionId, api);
            throw new NotSupportedError(api);
        },
    });
}

/** Accepts a registration Tiny VSC cannot honor yet, so activation goes on, and records it for the Extensions view. */
function ignored(extensionId: string | undefined, api: string) {
    return () => {
        if (extensionId) reportIgnored(extensionId, api);
        return new Disposable(() => undefined);
    };
}

function ignoredAll(extensionId: string, namespace: string, names: string[]): Record<string, () => Disposable> {
    return Object.fromEntries(names.map((name) => [name, ignored(extensionId, `${namespace}.${name}`)]));
}

function commandsApi(extension: ExtensionInfo) {
    return guard('commands', {
        registerCommand: (id: string, callback: (...args: never[]) => unknown, thisArg?: unknown) => commands.registerCommand(extension.id, id, callback, thisArg),
        registerTextEditorCommand: (id: string, callback: (editor: TextEditor, edit: TextEditorEdit, ...args: unknown[]) => unknown, thisArg?: unknown) =>
            commands.registerCommand(extension.id, id, async (...args: never[]) => {
                const editor = editors.active;
                if (!editor) return;
                const builder = new TextEditorEdit();
                await callback.call(thisArg, editor, builder, ...(args as unknown[]));
                if (builder.edits.length) await editor.edit((b) => b.edits.push(...builder.edits));
            }),
        executeCommand: <T>(id: string, ...args: unknown[]) => commands.executeCommand<T>(id, ...args),
        getCommands: (filterInternal?: boolean) => commands.getCommands(filterInternal),
    });
}

let nextDecoration = 1;

function editorWindowApi() {
    return {
        get activeTextEditor() {
            return editors.active;
        },
        get visibleTextEditors() {
            return editors.visible;
        },
        onDidChangeActiveTextEditor: editors.onDidChangeActive.event,
        onDidChangeVisibleTextEditors: editors.onDidChangeVisible.event,
        onDidChangeTextEditorSelection: editors.onDidChangeSelection.event,
        onDidChangeTextEditorVisibleRanges: editors.onDidChangeVisibleRanges.event,
        onDidChangeTextEditorOptions: editors.onDidChangeOptions.event,
        onDidChangeTextEditorViewColumn: new EventEmitter<unknown>().event,
        showTextDocument: async (target: Uri | { uri: Uri }, columnOrOptions?: number | { viewColumn?: number; preserveFocus?: boolean; preview?: boolean; selection?: types.Range }, preserveFocus?: boolean) => {
            const uri = Uri.isUri(target) ? target : target.uri;
            const options = typeof columnOrOptions === 'object' ? columnOrOptions : { viewColumn: columnOrOptions, preserveFocus };
            const id = await rpc().request<string>('$showTextDocument', uri.toString(), { viewColumn: options.viewColumn, preserveFocus: options.preserveFocus, preview: options.preview, selection: options.selection ? fromRange(options.selection) : undefined });
            const editor = editors.get(id) ?? editors.visible.find((e) => e.document.uri.toString() === uri.toString());
            if (!editor) throw new Error(`Cannot show ${uri.toString()}`);
            return editor;
        },
        createTextEditorDecorationType: (options: Record<string, unknown>): TextEditorDecorationType => {
            const key = `ext-decoration-${nextDecoration++}`;
            rpc().notify('$createDecorationType', key, JSON.parse(JSON.stringify(options)));
            return { key, dispose: () => rpc().notify('$disposeDecorationType', key) };
        },
    };
}

function terminalApi() {
    terminals.startTerminals();
    const events = terminals.terminalEvents;
    return {
        get terminals() {
            return terminals.terminals();
        },
        get activeTerminal() {
            return terminals.activeTerminal();
        },
        onDidOpenTerminal: events.opened.event,
        onDidCloseTerminal: events.closed.event,
        onDidChangeActiveTerminal: events.activeChanged.event,
        onDidChangeTerminalState: events.stateChanged.event,
        onDidChangeTerminalShellIntegration: events.shellIntegrationChanged.event,
        onDidStartTerminalShellExecution: events.executionStarted.event,
        onDidEndTerminalShellExecution: events.executionEnded.event,
        createTerminal: terminals.createTerminal,
    };
}

async function showDialog(kind: 'open' | 'save', options: Record<string, unknown> = {}) {
    const defaultUri = Uri.isUri(options.defaultUri) ? options.defaultUri.fsPath : undefined;
    const result = await rpc().request<string[] | null>('$showFileDialog', kind, { ...options, defaultUri });
    if (!result) return undefined;
    return kind === 'save' ? Uri.file(result[0]) : result.map((p) => Uri.file(p));
}

function windowApi(extension: ExtensionInfo) {
    const never = new EventEmitter<never>().event;
    return guard('window', mergeLive(editorWindowApi(), terminalApi(), {
        showInformationMessage: (message: string, ...rest: unknown[]) => quickinput.showMessage(extension.id, 'info', message, rest),
        showWarningMessage: (message: string, ...rest: unknown[]) => quickinput.showMessage(extension.id, 'warning', message, rest),
        showErrorMessage: (message: string, ...rest: unknown[]) => quickinput.showMessage(extension.id, 'error', message, rest),
        showQuickPick: quickinput.showQuickPick,
        showInputBox: quickinput.showInputBox,
        createQuickPick: () => new quickinput.QuickPick(),
        createInputBox: () => new quickinput.InputBox(),
        showWorkspaceFolderPick: async (options?: { placeHolder?: string }) => {
            const folders = workspace.workspaceFolders() ?? [];
            const picked = await quickinput.showQuickPick(folders.map((f) => ({ label: f.name, description: f.uri.fsPath })), { placeHolder: options?.placeHolder });
            return folders.find((f) => !Array.isArray(picked) && f.name === picked?.label);
        },
        showOpenDialog: (options?: Record<string, unknown>) => showDialog('open', options),
        showSaveDialog: (options?: Record<string, unknown>) => showDialog('save', options),
        createOutputChannel: (name: string, options?: string | { log: true }) => (typeof options === 'object' && options.log ? new ui.LogOutputChannel(name) : new ui.OutputChannel(name)),
        createStatusBarItem: (idOrAlignment?: string | number, alignmentOrPriority?: number, priority?: number) =>
            typeof idOrAlignment === 'string' ? new ui.StatusBarItem(extension.id, idOrAlignment, alignmentOrPriority, priority) : new ui.StatusBarItem(extension.id, undefined, idOrAlignment, alignmentOrPriority),
        setStatusBarMessage: ui.setStatusBarMessage,
        withProgress: ui.withProgress(extension.id),
        withScmProgress: <R>(task: (progress: { report(): void }) => Promise<R>) => task({ report: () => undefined }),
        createTreeView: <T>(viewId: string, options: TreeViewOptions<T>) => createTreeView(extension.path, viewId, options),
        registerTreeDataProvider: <T>(viewId: string, provider: TreeDataProvider<T>) => registerTreeDataProvider(extension.path, viewId, provider),
        registerFileDecorationProvider: (provider: FileDecorationProvider) => registerFileDecorationProvider(provider),
        tabGroups: createTabGroups(extension.id),
        createWebviewPanel: (...args: DropFirst<Parameters<typeof createWebviewPanel>>) => createWebviewPanel(extension, ...args),
        registerWebviewViewProvider: (...args: DropFirst<Parameters<typeof registerWebviewViewProvider>>) => registerWebviewViewProvider(extension, ...args),
        registerWebviewPanelSerializer: (...args: DropFirst<Parameters<typeof registerWebviewPanelSerializer>>) => registerWebviewPanelSerializer(extension, ...args),
        registerCustomEditorProvider: (...args: DropFirst<Parameters<typeof registerCustomEditorProvider>>) => registerCustomEditorProvider(extension, ...args),
        activeNotebookEditor: undefined,
        visibleNotebookEditors: [],
        onDidChangeActiveNotebookEditor: never,
        onDidChangeVisibleNotebookEditors: never,
        onDidChangeNotebookEditorSelection: never,
        onDidChangeNotebookEditorVisibleRanges: never,
        state: { focused: true, active: true },
        onDidChangeWindowState: never,
        get activeColorTheme() {
            return { kind: initData().colorThemeKind };
        },
        onDidChangeActiveColorTheme: never,
        ...ignoredAll(extension.id, 'window', ['registerUriHandler', 'registerTerminalLinkProvider', 'registerTerminalProfileProvider']),
    }), extension.id);
}

const PROVIDERS: Record<string, string> = {
    registerCompletionItemProvider: 'completion',
    registerHoverProvider: 'hover',
    registerDefinitionProvider: 'definition',
    registerDeclarationProvider: 'declaration',
    registerTypeDefinitionProvider: 'typeDefinition',
    registerImplementationProvider: 'implementation',
    registerReferenceProvider: 'references',
    registerDocumentSymbolProvider: 'documentSymbol',
    registerDocumentHighlightProvider: 'documentHighlight',
    registerCodeActionsProvider: 'codeAction',
    registerCodeLensProvider: 'codeLens',
    registerDocumentFormattingEditProvider: 'formatting',
    registerDocumentRangeFormattingEditProvider: 'rangeFormatting',
    registerRenameProvider: 'rename',
    registerFoldingRangeProvider: 'foldingRange',
    registerInlayHintsProvider: 'inlayHints',
    registerDocumentLinkProvider: 'documentLink',
    registerColorProvider: 'documentColor',
    registerSelectionRangeProvider: 'selectionRange',
};

function providerRegistrations(): Record<string, (selector: languages.DocumentSelector, provider: object, ...rest: unknown[]) => Disposable> {
    const entries = Object.entries(PROVIDERS).map(([name, feature]) => [name, (selector: languages.DocumentSelector, provider: object, ...rest: unknown[]) => languages.registerProvider(feature, selector, provider, feature === 'completion' ? { triggerCharacters: rest } : rest[0])] as const);
    return Object.fromEntries(entries);
}

function languagesApi(extension: ExtensionInfo) {
    return guard('languages', {
        ...providerRegistrations(),
        registerSignatureHelpProvider: (selector: languages.DocumentSelector, provider: object, ...rest: unknown[]) => {
            const first = rest[0];
            const metadata = typeof first === 'object' && first !== null ? first : { triggerCharacters: rest, retriggerCharacters: [] };
            return languages.registerProvider('signatureHelp', selector, provider, metadata);
        },
        registerOnTypeFormattingEditProvider: (selector: languages.DocumentSelector, provider: object, first: string, ...more: string[]) => languages.registerProvider('onTypeFormatting', selector, provider, { triggerCharacters: [first, ...more] }),
        createDiagnosticCollection: (name?: string) => new languages.DiagnosticCollection(name),
        getDiagnostics: languages.getDiagnostics,
        onDidChangeDiagnostics: languages.onDidChangeDiagnostics,
        getLanguages: () => rpc().request<string[]>('$getLanguages'),
        setTextDocumentLanguage: async (document: { uri: Uri }, languageId: string) => {
            await rpc().request('$setTextDocumentLanguage', document.uri.toString(), languageId);
            return documents.get(document.uri.toString()) ?? document;
        },
        match: (selector: languages.DocumentSelector, document: { uri: Uri; languageId: string }) => languages.scoreSelector(selector, document),
        setLanguageConfiguration: (languageId: string, configuration: Record<string, unknown>) => {
            rpc().notify('$setLanguageConfiguration', languageId, JSON.parse(JSON.stringify(configuration, (_key, value: unknown) => (value instanceof RegExp ? { $regex: value.source, flags: value.flags } : value))));
            return new Disposable(() => undefined);
        },
        createLanguageStatusItem: (id: string, _selector: languages.DocumentSelector) => {
            const item = new ui.StatusBarItem(extension.id, `${extension.id}.${id}`, uiTypes.StatusBarAlignment.Right, 100);
            item.show();
            return Object.assign(item, { selector: _selector, severity: languageTypes.LanguageStatusSeverity.Information, detail: '', busy: false });
        },
        ...moreLanguageRegistrations(extension.id),
        ...ignoredAll(extension.id, 'languages', ['registerDocumentDropEditProvider', 'registerDocumentPasteEditProvider']),
    }, extension.id);
}

function workspaceApi(extension: ExtensionInfo) {
    const never = new EventEmitter<never>().event;
    return guard('workspace', {
        get workspaceFolders() {
            return workspace.workspaceFolders();
        },
        get rootPath() {
            return workspace.workspaceFolders()?.[0]?.uri.fsPath;
        },
        get name() {
            return workspace.workspaceFolders()?.[0]?.name;
        },
        get textDocuments() {
            return documents.all();
        },
        workspaceFile: undefined,
        isTrusted: true,
        notebookDocuments: [],
        onDidGrantWorkspaceTrust: never,
        getWorkspaceFolder: workspace.getWorkspaceFolder,
        asRelativePath: workspace.asRelativePath,
        getConfiguration: workspace.getConfiguration,
        onDidChangeConfiguration: workspace.onDidChangeConfiguration,
        onDidChangeWorkspaceFolders: workspace.onDidChangeWorkspaceFolders,
        fs: guard('workspace.fs', workspace.fs),
        openTextDocument: workspace.openTextDocument,
        applyEdit: workspace.applyEdit,
        saveAll: workspace.saveAll,
        findFiles: workspace.findFiles,
        createFileSystemWatcher: workspace.createFileSystemWatcher,
        onDidOpenTextDocument: documents.onDidOpen.event,
        onDidCloseTextDocument: documents.onDidClose.event,
        onDidChangeTextDocument: documents.onDidChange.event,
        onDidSaveTextDocument: documents.onDidSave.event,
        onWillSaveTextDocument: workspace.onWillSaveTextDocument,
        onDidCreateFiles: never,
        onDidDeleteFiles: never,
        onDidRenameFiles: never,
        onWillCreateFiles: never,
        onWillDeleteFiles: never,
        onWillRenameFiles: never,
        onDidOpenNotebookDocument: never,
        onDidCloseNotebookDocument: never,
        onDidChangeNotebookDocument: never,
        save: async (uri: Uri) => ((await rpc().request<boolean>('$saveDocument', uri.toString())) ? uri : undefined),
        updateWorkspaceFolders: () => {
            reportIgnored(extension.id, 'workspace.updateWorkspaceFolders');
            return false;
        },
        decode: async (content: Uint8Array) => new TextDecoder().decode(content),
        encode: async (text: string) => workspace.toExtensionBytes(new TextEncoder().encode(text)),
        registerTextDocumentContentProvider,
        ...ignoredAll(extension.id, 'workspace', ['registerFileSystemProvider', 'registerTaskProvider', 'registerNotebookSerializer']),
    }, extension.id);
}

export interface ExtensionHandle {
    id: string;
    info: ExtensionInfo;
    exports: unknown;
    isActive: boolean;
}

export interface ExtensionRegistry {
    all(): ExtensionHandle[];
    activate(id: string): Promise<unknown>;
}

function extensionObject(registry: ExtensionRegistry, handle: ExtensionHandle) {
    return {
        id: handle.info.manifest.publisher ? `${handle.info.manifest.publisher}.${handle.info.manifest.name}` : handle.id,
        extensionUri: Uri.file(handle.info.path),
        extensionPath: handle.info.path,
        packageJSON: handle.info.manifest,
        extensionKind: uiTypes.ExtensionKind.Workspace,
        get isActive() {
            return handle.isActive;
        },
        get exports() {
            return handle.exports;
        },
        activate: () => registry.activate(handle.id),
    };
}

function extensionsApi(registry: ExtensionRegistry, extensionId: string) {
    const installed = () => registry.all().map((h) => extensionObject(registry, h));
    const standIns = () => Object.keys(STAND_INS).filter((id) => !registry.all().some((h) => h.id === id)).map((id) => standInExtension(id, extensionId));
    return guard('extensions', {
        getExtension: (id: string) => {
            const key = id.toLowerCase();
            const handle = registry.all().find((h) => h.id === key);
            if (handle) return extensionObject(registry, handle);
            return isStandIn(key) ? standInExtension(key, extensionId) : undefined;
        },
        get all() {
            return [...installed(), ...standIns()];
        },
        onDidChange: new EventEmitter<void>().event,
    });
}

/** Builds the `vscode` module one extension sees. */
export function createApi(extension: ExtensionInfo, registry: ExtensionRegistry): Record<string, unknown> {
    const { workspaceEditEntries: _internal, ...publicTypes } = types;
    const api = {
        version: '1.100.0',
        commands: commandsApi(extension),
        window: windowApi(extension),
        workspace: workspaceApi(extension),
        languages: languagesApi(extension),
        env: guard('env', createEnv(extension.id), extension.id),
        extensions: extensionsApi(registry, extension.id),
        l10n: guard('l10n', { t: translate, bundle: undefined, uri: undefined }),
        debug: guard('debug', createDebugApi(extension)),
        tasks: guard('tasks', createTasksNamespace(), extension.id),
        scm: guard('scm', createScmApi(extension.id), extension.id),
        comments: guard('comments', createCommentsNamespace(extension.id), extension.id),
        authentication: guard('authentication', createAuthenticationApi(extension.id, extension.manifest.displayName), extension.id),
        notebooks: guard('notebooks', createNotebooksNamespace(extension.id), extension.id),
        tests: guard('tests', createTestsNamespace(extension.id), extension.id),
        chat: guard('chat', createChatNamespace(extension.id), extension.id),
        lm: guard('lm', createLmNamespace(extension.id), extension.id),
        Uri,
        Disposable,
        EventEmitter,
        CancellationTokenSource,
        CancellationError,
        ...publicTypes,
        ...languageTypes,
        ...uiTypes,
        ...debugTypes,
        ...taskTypes,
        ...testTypes,
        ...notebookTypes,
        ...commentTypes,
        ...chatTypes,
    };
    return guard('', api);
}
