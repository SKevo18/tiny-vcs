import type { ActivateDto, ContentChangeDto, DocumentDto, ExtensionInfo, InitData } from '../dto';
import { Rpc, type Transport } from '../protocol';
import { createApi, type ExtensionHandle, type ExtensionRegistry } from './api';
import { installCommandHandlers } from './commands';
import { documents } from './documents';
import { installEditorHandlers } from './editors';
import { EventEmitter } from './events';
import { connectHost, rpc } from './host';
import { installLanguageHandlers } from './languages';
import { installQuickInputHandlers } from './quickinput';
import { installTreeHandlers } from './tree';
import { installUiHandlers } from './ui';
import { ExtensionMode } from './ui-types';
import { setWindowsPaths, Uri } from './uri';
import { installWorkspaceHandlers } from './workspace';

export interface ExtensionModule {
    activate?(context: unknown): unknown;
    deactivate?(): unknown;
}

/** Loads an extension's entry point in the host's environment, handing it the `vscode` module. */
export type Loader = (extension: ExtensionInfo, vscode: Record<string, unknown>) => Promise<ExtensionModule>;

interface Running extends ExtensionHandle {
    module?: ExtensionModule;
    subscriptions: { dispose(): unknown }[];
}

const extensions = new Map<string, Running>();

const registry: ExtensionRegistry = {
    all: () => [...extensions.values()],
    activate: async (id) => {
        await rpc().request('$activateExtension', id);
        return extensions.get(id.toLowerCase())?.exports;
    },
};

function memento(scope: 'global' | 'workspace', id: string, initial: Record<string, unknown>) {
    const data = new Map(Object.entries(initial));
    return {
        get: <T>(key: string, defaultValue?: T): T | undefined => (data.has(key) ? structuredClone(data.get(key) as T) : defaultValue),
        update: async (key: string, value: unknown) => {
            if (value === undefined) data.delete(key);
            else data.set(key, structuredClone(value));
            rpc().notify('$storageSet', scope, id, key, value ?? null);
        },
        keys: () => [...data.keys()],
        setKeysForSync: () => undefined,
    };
}

function secretStorage(id: string, initial: Record<string, string>) {
    const data = new Map(Object.entries(initial));
    const changed = new EventEmitter<{ key: string }>();
    return {
        get: async (key: string) => data.get(key),
        keys: async () => [...data.keys()],
        store: async (key: string, value: string) => {
            data.set(key, value);
            rpc().notify('$secretSet', id, key, value);
            changed.fire({ key });
        },
        delete: async (key: string) => {
            data.delete(key);
            rpc().notify('$secretSet', id, key, null);
            changed.fire({ key });
        },
        onDidChange: changed.event,
    };
}

function createContext(running: Running, dto: ActivateDto) {
    const { info } = running;
    const extensionUri = Uri.file(info.path);
    const collection = { replace: () => undefined, append: () => undefined, prepend: () => undefined, get: () => undefined, forEach: () => undefined, delete: () => undefined, clear: () => undefined, persistent: true, description: undefined, getScoped: () => collection };
    return {
        subscriptions: running.subscriptions,
        workspaceState: memento('workspace', info.id, dto.workspaceState),
        globalState: memento('global', info.id, dto.globalState),
        secrets: secretStorage(info.id, dto.secrets),
        extensionUri,
        extensionPath: info.path,
        asAbsolutePath: (relativePath: string) => Uri.joinPath(extensionUri, relativePath).fsPath,
        storageUri: dto.storagePath ? Uri.file(dto.storagePath) : undefined,
        storagePath: dto.storagePath,
        globalStorageUri: Uri.file(dto.globalStoragePath),
        globalStoragePath: dto.globalStoragePath,
        logUri: Uri.file(dto.logPath),
        logPath: dto.logPath,
        extensionMode: ExtensionMode.Production,
        extension: registry.all().find((e) => e.id === info.id) && { id: info.id, extensionUri, extensionPath: info.path, packageJSON: info.manifest, isActive: true, exports: undefined, extensionKind: 2 },
        environmentVariableCollection: collection,
        languageModelAccessInformation: { onDidChange: new EventEmitter<void>().event, canSendRequest: () => undefined },
    };
}

async function activate(loader: Loader, dto: ActivateDto): Promise<void> {
    let running = extensions.get(dto.id);
    if (!running) {
        running = { id: dto.id, info: dto.info, exports: undefined, isActive: false, subscriptions: [] };
        extensions.set(dto.id, running);
    }
    if (running.isActive) return;
    const vscode = createApi(running.info, registry);
    try {
        const module = await loader(running.info, vscode);
        running.module = module;
        running.exports = await module.activate?.(createContext(running, dto));
    } catch (err) {
        // The window shows only the message, so the stack goes to the Extension Host channel for diagnosis.
        console.error(`activating ${dto.id} failed`, err);
        throw err;
    }
    running.isActive = true;
}

async function deactivateAll(): Promise<void> {
    for (const running of extensions.values()) {
        if (!running.isActive) continue;
        try {
            await running.module?.deactivate?.();
            for (const disposable of running.subscriptions.splice(0)) disposable.dispose();
        } catch (err) {
            // The host is going away, so a failing deactivate only gets logged.
            console.error(`deactivating ${running.id} failed`, err);
        }
        running.isActive = false;
    }
}

function installDocumentHandlers(host: Rpc) {
    host.handle('$docOpen', (dto: DocumentDto) => void documents.open(dto));
    host.handle('$docClose', (uri: string) => documents.close(uri));
    host.handle('$docChange', (uri: string, changes: ContentChangeDto[], version: number, isDirty: boolean, undo?: 'undo' | 'redo') => documents.change(uri, changes, version, isDirty, undo));
    host.handle('$docLanguage', (uri: string, languageId: string) => documents.setLanguage(uri, languageId));
    host.handle('$docSaved', (uri: string, version: number) => documents.saved(uri, version));
    host.handle('$docDirty', (uri: string, isDirty: boolean) => documents.setDirty(uri, isDirty));
}

function forwardConsole(host: Rpc) {
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
        const original = console[level].bind(console);
        console[level] = (...args: unknown[]) => {
            original(...args);
            const text = args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : typeof a === 'string' ? a : safeJson(a))).join(' ');
            host.notify('$log', level, text);
        };
    }
}

function safeJson(value: unknown): string {
    try {
        return JSON.stringify(value) ?? String(value);
    } catch {
        return String(value);
    }
}

/** Starts the runtime on a transport. The window sends `$init`, then `$activate` per extension. */
export function startExtensionHost(transport: Transport, loader: Loader): Rpc {
    const host = new Rpc(transport);
    host.handle('$init', (init: InitData) => {
        connectHost(host, init);
        setWindowsPaths(init.platform === 'windows');
        for (const info of init.extensions) extensions.set(info.id, { id: info.id, info, exports: undefined, isActive: false, subscriptions: [] });
        installCommandHandlers();
        installEditorHandlers();
        installLanguageHandlers();
        installQuickInputHandlers();
        installTreeHandlers();
        installUiHandlers();
        installWorkspaceHandlers();
        installDocumentHandlers(host);
        forwardConsole(host);
    });
    host.handle('$activate', (dto: ActivateDto) => activate(loader, dto));
    host.handle('$deactivate', deactivateAll);
    host.notify('$ready');
    return host;
}
