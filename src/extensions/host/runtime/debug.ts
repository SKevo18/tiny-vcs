import type { ExtensionInfo } from '../dto';
import type { AdapterDescriptorDto, BreakpointDto, BreakpointsChangeDto, DebugConfigurationDto, DebugSessionDto, DebugSnapshotDto, StackItemDto, StartDebuggingOptionsDto, TrackerEventDto } from './debug-dto';
import { Breakpoint, type DebugAdapter, DebugAdapterExecutable, DebugAdapterInlineImplementation, DebugAdapterNamedPipeServer, DebugAdapterServer, DebugConfigurationProviderTriggerKind, DebugStackFrame, DebugThread, FunctionBreakpoint, SourceBreakpoint } from './debug-types';
import { CancellationTokenNone, type CancellationToken, Disposable, EventEmitter } from './events';
import { reportIgnored, rpc } from './host';
import { Location, Position } from './types';
import { Uri } from './uri';
import { getWorkspaceFolder, type WorkspaceFolder } from './workspace';

type Result<T> = T | undefined | null | Promise<T | undefined | null>;

interface DebugConfigurationProvider {
    provideDebugConfigurations?(folder: WorkspaceFolder | undefined, token: CancellationToken): Result<DebugConfigurationDto[]>;
    resolveDebugConfiguration?(folder: WorkspaceFolder | undefined, config: DebugConfigurationDto, token: CancellationToken): Result<DebugConfigurationDto>;
    resolveDebugConfigurationWithSubstitutedVariables?(folder: WorkspaceFolder | undefined, config: DebugConfigurationDto, token: CancellationToken): Result<DebugConfigurationDto>;
}

type Descriptor = DebugAdapterExecutable | DebugAdapterServer | DebugAdapterNamedPipeServer | DebugAdapterInlineImplementation;

interface DebugAdapterDescriptorFactory {
    createDebugAdapterDescriptor(session: DebugSession, executable: DebugAdapterExecutable | undefined): Result<Descriptor>;
}

interface DebugAdapterTracker {
    onWillStartSession?(): void;
    onWillReceiveMessage?(message: unknown): void;
    onDidSendMessage?(message: unknown): void;
    onWillStopSession?(): void;
    onError?(error: Error): void;
    onExit?(code: number | undefined, signal: string | undefined): void;
}

interface DebugAdapterTrackerFactory {
    createDebugAdapterTracker(session: DebugSession): Result<DebugAdapterTracker>;
}

interface DebugSessionOptions {
    parentSession?: DebugSession;
    lifecycleManagedByParent?: boolean;
    consoleMode?: number;
    noDebug?: boolean;
    compact?: boolean;
    suppressDebugToolbar?: boolean;
    suppressDebugStatusbar?: boolean;
    suppressDebugView?: boolean;
    suppressSaveBeforeStart?: boolean;
}

export class DebugSession {
    readonly id: string;
    readonly type: string;
    readonly parentSession: DebugSession | undefined;
    readonly workspaceFolder: WorkspaceFolder | undefined;
    readonly configuration: DebugConfigurationDto;
    name: string;

    constructor(dto: DebugSessionDto, parent: DebugSession | undefined) {
        this.id = dto.id;
        this.type = dto.type;
        this.name = dto.name;
        this.parentSession = parent;
        this.workspaceFolder = dto.folderUri ? getWorkspaceFolder(Uri.parse(dto.folderUri)) : undefined;
        this.configuration = dto.configuration;
    }

    customRequest(command: string, args?: unknown): Promise<unknown> {
        return rpc().request('$debugCustomRequest', this.id, command, args);
    }

    async getDebugProtocolBreakpoint(breakpoint: Breakpoint): Promise<unknown> {
        return (await rpc().request('$debugProtocolBreakpoint', this.id, breakpoint.id)) ?? undefined;
    }
}

const configProviders = new Map<number, DebugConfigurationProvider>();
const descriptorFactories = new Map<number, DebugAdapterDescriptorFactory>();
const trackerFactories = new Map<number, DebugAdapterTrackerFactory>();
const sessions = new Map<string, DebugSession>();
const breakpoints = new Map<string, Breakpoint>();
const inlineAdapters = new Map<string, { adapter: DebugAdapter; subscription: Disposable }>();
const trackers = new Map<string, DebugAdapterTracker[]>();
let nextHandle = 1;
let activeSession: DebugSession | undefined;
let activeStackItem: DebugThread | DebugStackFrame | undefined;

const didChangeActiveSession = new EventEmitter<DebugSession | undefined>();
const didStartSession = new EventEmitter<DebugSession>();
const didTerminateSession = new EventEmitter<DebugSession>();
const didReceiveCustomEvent = new EventEmitter<{ session: DebugSession; event: string; body: unknown }>();
const didChangeBreakpoints = new EventEmitter<{ added: readonly Breakpoint[]; removed: readonly Breakpoint[]; changed: readonly Breakpoint[] }>();
const didChangeActiveStackItem = new EventEmitter<DebugThread | DebugStackFrame | undefined>();

function sessionOf(dto: DebugSessionDto): DebugSession {
    let session = sessions.get(dto.id);
    if (!session) {
        session = new DebugSession(dto, dto.parentId ? sessions.get(dto.parentId) : undefined);
        sessions.set(dto.id, session);
    }
    return session;
}

function folderOf(uri: string | null | undefined): WorkspaceFolder | undefined {
    return uri ? getWorkspaceFolder(Uri.parse(uri)) : undefined;
}

/** Copies a value the way the window will see it, so extensions can not hand over functions or cycles by accident. */
function plain<T>(value: T): T {
    return value === undefined || value === null ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function fromBreakpointDto(dto: BreakpointDto): Breakpoint {
    const breakpoint =
        dto.kind === 'source'
            ? new SourceBreakpoint(new Location(Uri.file(dto.path), new Position(dto.line - 1, 0)), dto.enabled, dto.condition, dto.hitCondition, dto.logMessage)
            : new FunctionBreakpoint(dto.functionName, dto.enabled, dto.condition, dto.hitCondition, dto.logMessage);
    return Breakpoint.withId(breakpoint, dto.id);
}

/** The window's form of a breakpoint. Undefined for kinds Tiny VSC has no UI for, which stay in this host only. */
function toBreakpointDto(breakpoint: Breakpoint): BreakpointDto | undefined {
    const fields = { id: breakpoint.id, enabled: breakpoint.enabled, condition: breakpoint.condition, hitCondition: breakpoint.hitCondition, logMessage: breakpoint.logMessage };
    if (breakpoint instanceof FunctionBreakpoint) return { ...fields, kind: 'function', functionName: breakpoint.functionName };
    if (!(breakpoint instanceof SourceBreakpoint) || breakpoint.location.uri.scheme !== 'file') return undefined;
    const { uri, range } = breakpoint.location;
    return { ...fields, kind: 'source', path: uri.fsPath, line: range.start.line + 1 };
}

function applyBreakpointChange(change: BreakpointsChangeDto): void {
    const added = change.added.filter((dto) => !breakpoints.has(dto.id)).map(fromBreakpointDto);
    const removed = change.removed.flatMap((dto) => {
        const existing = breakpoints.get(dto.id);
        breakpoints.delete(dto.id);
        return existing ? [existing] : [];
    });
    const changed = change.changed.map(fromBreakpointDto);
    for (const breakpoint of [...added, ...changed]) breakpoints.set(breakpoint.id, breakpoint);
    if (added.length || removed.length || changed.length) didChangeBreakpoints.fire({ added, removed, changed });
}

function stackItemOf(dto: StackItemDto | null): DebugThread | DebugStackFrame | undefined {
    const session = dto && sessions.get(dto.sessionId);
    if (!dto || !session) return undefined;
    return dto.frameId === undefined ? new DebugThread(session, dto.threadId) : new DebugStackFrame(session, dto.threadId, dto.frameId);
}

function toDescriptorDto(descriptor: Descriptor, sessionId: string): AdapterDescriptorDto {
    if (descriptor instanceof DebugAdapterExecutable) return { kind: 'executable', command: descriptor.command, args: descriptor.args, cwd: descriptor.options?.cwd, env: descriptor.options?.env };
    if (descriptor instanceof DebugAdapterServer) return { kind: 'server', port: descriptor.port, host: descriptor.host };
    if (descriptor instanceof DebugAdapterNamedPipeServer) return { kind: 'pipe', path: descriptor.path };
    const adapter = descriptor.implementation;
    const subscription = adapter.onDidSendMessage((message) => rpc().notify('$debugInlineMessage', sessionId, message));
    inlineAdapters.set(sessionId, { adapter, subscription });
    return { kind: 'inline' };
}

function disposeInline(sessionId: string): void {
    const inline = inlineAdapters.get(sessionId);
    inlineAdapters.delete(sessionId);
    inline?.subscription.dispose();
    inline?.adapter.dispose();
}

function track(sessionId: string, event: TrackerEventDto, payload: unknown): void {
    for (const tracker of trackers.get(sessionId) ?? []) {
        if (event === 'willStart') tracker.onWillStartSession?.();
        else if (event === 'willReceive') tracker.onWillReceiveMessage?.(payload);
        else if (event === 'didSend') tracker.onDidSendMessage?.(payload);
        else if (event === 'willStop') tracker.onWillStopSession?.();
        else if (event === 'error') tracker.onError?.(new Error(String(payload)));
        else tracker.onExit?.(typeof payload === 'number' ? payload : undefined, undefined);
    }
    if (event === 'exit') trackers.delete(sessionId);
}

async function resolveWith(handle: number, folderUri: string | null, config: DebugConfigurationDto, substituted: boolean): Promise<{ config?: DebugConfigurationDto | null }> {
    const provider = configProviders.get(handle);
    const folder = folderOf(folderUri);
    const result = substituted ? await provider?.resolveDebugConfigurationWithSubstitutedVariables?.(folder, config, CancellationTokenNone) : await provider?.resolveDebugConfiguration?.(folder, config, CancellationTokenNone);
    return { config: plain(result) };
}

async function createTrackers(handles: number[], dto: DebugSessionDto): Promise<boolean> {
    const session = sessionOf(dto);
    const created = await Promise.all(handles.map(async (handle) => (await trackerFactories.get(handle)?.createDebugAdapterTracker(session)) ?? undefined));
    const list = created.filter((t): t is DebugAdapterTracker => t !== undefined);
    if (list.length) trackers.set(dto.id, [...(trackers.get(dto.id) ?? []), ...list]);
    return list.length > 0;
}

function installRequestHandlers(): void {
    const host = rpc();
    host.handle('$debugProvideConfigurations', async (handle: number, folderUri: string | null) => plain((await configProviders.get(handle)?.provideDebugConfigurations?.(folderOf(folderUri), CancellationTokenNone)) ?? []));
    host.handle('$debugResolveConfiguration', (handle: number, folderUri: string | null, config: DebugConfigurationDto) => resolveWith(handle, folderUri, config, false));
    host.handle('$debugResolveSubstituted', (handle: number, folderUri: string | null, config: DebugConfigurationDto) => resolveWith(handle, folderUri, config, true));
    host.handle('$debugCreateDescriptor', async (handle: number, dto: DebugSessionDto, executable: AdapterDescriptorDto | null) => {
        const fallback = executable?.kind === 'executable' ? new DebugAdapterExecutable(executable.command, executable.args, { cwd: executable.cwd, env: executable.env }) : undefined;
        const descriptor = await descriptorFactories.get(handle)?.createDebugAdapterDescriptor(sessionOf(dto), fallback);
        return descriptor ? toDescriptorDto(descriptor, dto.id) : null;
    });
    host.handle('$debugCreateTrackers', createTrackers);
    host.handle('$debugInlineSend', (sessionId: string, message: unknown) => inlineAdapters.get(sessionId)?.adapter.handleMessage(message));
    host.handle('$debugInlineDispose', disposeInline);
    host.handle('$debugTracker', track);
}

function installEventHandlers(): void {
    const host = rpc();
    host.handle('$debugSessionStarted', (dto: DebugSessionDto) => didStartSession.fire(sessionOf(dto)));
    host.handle('$debugSessionTerminated', (dto: DebugSessionDto) => {
        const session = sessions.get(dto.id);
        disposeInline(dto.id);
        trackers.delete(dto.id);
        if (!session) return;
        sessions.delete(dto.id);
        didTerminateSession.fire(session);
    });
    host.handle('$debugActiveSession', (dto: DebugSessionDto | null) => {
        const next = dto ? sessionOf(dto) : undefined;
        if (next === activeSession) return;
        activeSession = next;
        didChangeActiveSession.fire(next);
    });
    host.handle('$debugCustomEvent', (dto: DebugSessionDto, event: string, body: unknown) => didReceiveCustomEvent.fire({ session: sessionOf(dto), event, body }));
    host.handle('$debugBreakpoints', applyBreakpointChange);
    host.handle('$debugStackItem', (dto: StackItemDto | null) => {
        activeStackItem = stackItemOf(dto);
        didChangeActiveStackItem.fire(activeStackItem);
    });
}

let initialized = false;

/** Installs the handlers and loads the window's debug state the first time an extension gets the namespace. */
function ensureInitialized(): void {
    if (initialized) return;
    initialized = true;
    installRequestHandlers();
    installEventHandlers();
    void rpc()
        .request<DebugSnapshotDto>('$debugInit')
        .then((snapshot) => {
            for (const dto of snapshot.sessions) sessionOf(dto);
            for (const dto of snapshot.breakpoints) if (!breakpoints.has(dto.id)) breakpoints.set(dto.id, fromBreakpointDto(dto));
            activeSession = snapshot.activeSessionId ? sessions.get(snapshot.activeSessionId) : undefined;
            activeStackItem = stackItemOf(snapshot.stackItem ?? null);
        });
}

function register<T>(map: Map<number, T>, value: T, method: string, ...params: unknown[]): Disposable {
    const handle = nextHandle++;
    map.set(handle, value);
    rpc().notify(`$debugRegister${method}`, handle, ...params);
    return new Disposable(() => {
        if (!map.delete(handle)) return;
        rpc().notify(`$debugUnregister${method}`, handle);
    });
}

function registerConfigurationProvider(type: string, provider: DebugConfigurationProvider, triggerKind = DebugConfigurationProviderTriggerKind.Initial): Disposable {
    const handle = nextHandle++;
    configProviders.set(handle, provider);
    rpc().notify('$debugRegisterConfigProvider', {
        handle,
        type,
        triggerKind,
        provides: typeof provider.provideDebugConfigurations === 'function',
        resolves: typeof provider.resolveDebugConfiguration === 'function',
        resolvesSubstituted: typeof provider.resolveDebugConfigurationWithSubstitutedVariables === 'function',
    });
    return new Disposable(() => {
        if (configProviders.delete(handle)) rpc().notify('$debugUnregisterConfigProvider', handle);
    });
}

function startOptions(options: DebugSession | DebugSessionOptions | undefined): StartDebuggingOptionsDto {
    if (options instanceof DebugSession) return { parentSessionId: options.id };
    if (!options) return {};
    const { parentSession, consoleMode: _consoleMode, suppressDebugStatusbar: _statusbar, ...rest } = options;
    return { ...rest, parentSessionId: parentSession?.id };
}

function changeBreakpoints(extensionId: string, list: readonly Breakpoint[], add: boolean): void {
    const dtos = list.flatMap((b) => toBreakpointDto(b) ?? []);
    if (dtos.length < list.length) reportIgnored(extensionId, 'debug.addBreakpoints (data and non-file breakpoints)');
    for (const breakpoint of list) {
        if (add) breakpoints.set(breakpoint.id, breakpoint);
        else breakpoints.delete(breakpoint.id);
    }
    if (list.length) didChangeBreakpoints.fire(add ? { added: list, removed: [], changed: [] } : { added: [], removed: list, changed: [] });
    if (dtos.length && add) rpc().notify('$debugAddBreakpoints', dtos);
    if (dtos.length && !add) rpc().notify('$debugRemoveBreakpoints', dtos.map((d) => d.id));
}

function asDebugSourceUri(source: { name?: string; path?: string; sourceReference?: number }, session?: DebugSession): Uri {
    if (source.sourceReference && source.sourceReference > 0) {
        const query = new URLSearchParams({ ref: String(source.sourceReference), ...(session ? { session: session.id } : {}) });
        return Uri.from({ scheme: 'debug', path: source.path ?? source.name ?? '', query: query.toString() });
    }
    const path = source.path ?? '';
    return /^[a-z][\w+.-]+:/i.test(path) && !/^[a-z]:[\\/]/i.test(path) ? Uri.parse(path) : Uri.file(path);
}

const debugConsole = {
    append: (value: string) => rpc().notify('$debugConsoleAppend', value),
    appendLine: (value: string) => rpc().notify('$debugConsoleAppend', `${value}\n`),
};

/** The `vscode.debug` namespace of one extension. The state behind it is shared by every extension in the host. */
export function createDebugApi(extension: ExtensionInfo): Record<string, unknown> {
    ensureInitialized();
    const ignored = (api: string) => () => {
        reportIgnored(extension.id, `debug.${api}`);
        return new Disposable(() => undefined);
    };
    return {
        get activeDebugSession() {
            return activeSession;
        },
        activeDebugConsole: debugConsole,
        get breakpoints() {
            return [...breakpoints.values()];
        },
        get activeStackItem() {
            return activeStackItem;
        },
        onDidChangeActiveDebugSession: didChangeActiveSession.event,
        onDidStartDebugSession: didStartSession.event,
        onDidReceiveDebugSessionCustomEvent: didReceiveCustomEvent.event,
        onDidTerminateDebugSession: didTerminateSession.event,
        onDidChangeBreakpoints: didChangeBreakpoints.event,
        onDidChangeActiveStackItem: didChangeActiveStackItem.event,
        registerDebugConfigurationProvider: registerConfigurationProvider,
        registerDebugAdapterDescriptorFactory: (type: string, factory: DebugAdapterDescriptorFactory) => register(descriptorFactories, factory, 'DescriptorFactory', type),
        registerDebugAdapterTrackerFactory: (type: string, factory: DebugAdapterTrackerFactory) => register(trackerFactories, factory, 'TrackerFactory', type),
        startDebugging: (folder: WorkspaceFolder | undefined, nameOrConfig: string | DebugConfigurationDto, options?: DebugSession | DebugSessionOptions) =>
            rpc().request<boolean>('$debugStart', folder?.uri.toString(), typeof nameOrConfig === 'string' ? nameOrConfig : plain(nameOrConfig), startOptions(options)),
        stopDebugging: (session?: DebugSession) => rpc().request<void>('$debugStop', session?.id),
        addBreakpoints: (list: readonly Breakpoint[]) => changeBreakpoints(extension.id, list, true),
        removeBreakpoints: (list: readonly Breakpoint[]) => changeBreakpoints(extension.id, list, false),
        asDebugSourceUri,
        registerDebugVisualizationProvider: ignored('registerDebugVisualizationProvider'),
        registerDebugVisualizationTreeProvider: ignored('registerDebugVisualizationTreeProvider'),
    };
}
