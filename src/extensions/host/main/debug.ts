import { appendHostLog } from './log';
import { errorMessage } from '../../../lib/format';
import type { Disposer } from '../../../lib/emitter';
import { pathFromUri } from '../../../lib/paths';
import type { AdapterDescriptorDto, BreakpointDto, ConfigProviderDto, DebugConfigurationDto, DebugSessionDto, DebugSnapshotDto, StartDebuggingOptionsDto, TrackerEventDto } from '../runtime/debug-dto';
import { fireActivationEvent } from './activation';
import type { HostConnection } from './connection';

/** What the extension hosts need from Tiny VSC's debugger. The Run and Debug extension implements it. */
export interface DebugBridge {
    start(folder: string | undefined, nameOrConfig: string | DebugConfigurationDto, options: StartDebuggingOptionsDto): Promise<boolean>;
    stop(sessionId: string | undefined): Promise<void>;
    customRequest(sessionId: string, command: string, args: unknown): Promise<unknown>;
    protocolBreakpoint(sessionId: string, breakpointId: string): unknown;
    addBreakpoints(list: BreakpointDto[]): void;
    removeBreakpoints(ids: string[]): void;
    appendConsole(text: string): void;
    snapshot(): DebugSnapshotDto;
}

/** A debug adapter an extension implements in its host. Messages are DAP objects. */
export interface InlineAdapter {
    send(message: unknown): void;
    onMessage(listener: (message: unknown) => void): void;
    /** Runs when the host of the adapter goes away. */
    onClose(listener: () => void): void;
    dispose(): void;
}

/** The trackers extensions created for one session, in every host that has some. */
export interface AdapterTracker {
    notify(event: TrackerEventDto, payload?: unknown): void;
}

/** The notifications the window sends to every host that uses `vscode.debug`. */
export type DebugHostNotification = '$debugSessionStarted' | '$debugSessionTerminated' | '$debugActiveSession' | '$debugCustomEvent' | '$debugBreakpoints' | '$debugStackItem';

interface Registration {
    connection: HostConnection;
    handle: number;
    type: string;
}

type ConfigProvider = Registration & ConfigProviderDto;

const configProviders: ConfigProvider[] = [];
const descriptorFactories: Registration[] = [];
const trackerFactories: Registration[] = [];
const subscribers = new Set<HostConnection>();
const inlineListeners = new Map<string, (message: unknown) => void>();
let bridge: DebugBridge | undefined;

/** Connects the Run and Debug extension. Returns the disposer that disconnects it. */
export function setDebugBridge(next: DebugBridge): Disposer {
    bridge = next;
    return () => {
        if (bridge === next) bridge = undefined;
    };
}

function requireBridge(): DebugBridge {
    if (!bridge) throw new Error('Run and Debug is not active in Tiny VSC.');
    return bridge;
}

/** Fires `onDebug`, the bare event and the event for a debug type, like VS Code before each debug step. */
export async function activateDebuggers(event: string, type?: string): Promise<void> {
    const events = ['onDebug', event, ...(type ? [`${event}:${type}`] : [])];
    await Promise.all(events.map(fireActivationEvent));
}

export function notifyDebugHosts(method: DebugHostNotification, ...params: unknown[]): void {
    for (const connection of subscribers) connection.rpc.notify(method, ...params);
}

/** Debug types an extension offers configurations for, with VS Code's trigger kind, 1 for initial and 2 for dynamic. */
export function configurationProviderTypes(triggerKind: number): string[] {
    return [...new Set(configProviders.filter((p) => p.provides && p.triggerKind === triggerKind).map((p) => p.type))];
}

/** Configurations the extensions' providers offer for a type. A failing provider only gets logged. */
export async function provideDebugConfigurations(type: string, folder: string | undefined, triggerKind: number): Promise<DebugConfigurationDto[]> {
    const providers = configProviders.filter((p) => p.type === type && p.provides && p.triggerKind === triggerKind);
    const results = await Promise.all(
        providers.map((p) =>
            p.connection.rpc.request<DebugConfigurationDto[] | null>('$debugProvideConfigurations', p.handle, folder).catch((err: unknown) => {
                appendHostLog(`[debug] provideDebugConfigurations for ${type} failed: ${errorMessage(err)}`);
                return null;
            }),
        ),
    );
    return results.flatMap((list) => list ?? []);
}

/**
 * Runs a configuration through the providers of its type and the `*` providers, one after the other. Resolves
 * undefined when one cancelled the launch and null when one asked to open launch.json instead.
 */
export async function resolveDebugConfiguration(folder: string | undefined, config: DebugConfigurationDto, substituted: boolean): Promise<DebugConfigurationDto | null | undefined> {
    const type = config.type;
    let current: DebugConfigurationDto | null | undefined = config;
    for (const provider of configProviders.filter((p) => p.type === type || p.type === '*')) {
        if (!(substituted ? provider.resolvesSubstituted : provider.resolves)) continue;
        const method = substituted ? '$debugResolveSubstituted' : '$debugResolveConfiguration';
        const reply: { config?: DebugConfigurationDto | null } = await provider.connection.rpc.request(method, provider.handle, folder, current);
        current = 'config' in reply ? reply.config : undefined;
        if (!current) return current;
    }
    return current;
}

export function hasDescriptorFactory(type: string): boolean {
    return descriptorFactories.some((f) => f.type === type);
}

function inlineAdapter(connection: HostConnection, sessionId: string): InlineAdapter {
    return {
        send: (message) => connection.rpc.notify('$debugInlineSend', sessionId, message),
        onMessage: (listener) => inlineListeners.set(sessionId, listener),
        onClose: (listener) => connection.onDispose(listener),
        dispose: () => {
            inlineListeners.delete(sessionId);
            connection.rpc.notify('$debugInlineDispose', sessionId);
        },
    };
}

/** Asks the descriptor factory of the session's type how to reach its adapter. Undefined when there is none or it declined. */
export async function createAdapterDescriptor(session: DebugSessionDto, executable: AdapterDescriptorDto | undefined): Promise<{ descriptor: AdapterDescriptorDto; inline?: InlineAdapter } | undefined> {
    const factory = descriptorFactories.findLast((f) => f.type === session.type);
    if (!factory) return undefined;
    const descriptor = await factory.connection.rpc.request<AdapterDescriptorDto | null>('$debugCreateDescriptor', factory.handle, session, executable);
    if (!descriptor) return undefined;
    return { descriptor, inline: descriptor.kind === 'inline' ? inlineAdapter(factory.connection, session.id) : undefined };
}

/** Creates the extensions' trackers for a session. Undefined when no extension tracks this type. */
export async function createAdapterTrackers(session: DebugSessionDto): Promise<AdapterTracker | undefined> {
    await activateDebuggers('onDebugAdapterProtocolTracker', session.type);
    const byConnection = Map.groupBy(
        trackerFactories.filter((f) => f.type === session.type || f.type === '*'),
        (f) => f.connection,
    );
    const created = await Promise.all(
        [...byConnection].map(async ([connection, factories]) => {
            const any = await connection.rpc.request<boolean>('$debugCreateTrackers', factories.map((f) => f.handle), session).catch((err: unknown) => {
                appendHostLog(`[debug] createDebugAdapterTracker failed: ${errorMessage(err)}`);
                return false;
            });
            return any ? connection : undefined;
        }),
    );
    const tracking = created.filter((c): c is HostConnection => c !== undefined);
    if (tracking.length === 0) return undefined;
    return {
        notify: (event, payload) => {
            for (const connection of tracking) connection.rpc.notify('$debugTracker', session.id, event, payload);
        },
    };
}

function removeOwned<T extends Registration>(list: T[], connection: HostConnection, handle?: number): void {
    for (let i = list.length - 1; i >= 0; i--) if (list[i].connection === connection && (handle === undefined || list[i].handle === handle)) list.splice(i, 1);
}

function installRegistrations(connection: HostConnection): void {
    const { rpc } = connection;
    rpc.handle('$debugRegisterConfigProvider', (dto: ConfigProviderDto) => void configProviders.push({ ...dto, connection }));
    rpc.handle('$debugUnregisterConfigProvider', (handle: number) => removeOwned(configProviders, connection, handle));
    rpc.handle('$debugRegisterDescriptorFactory', (handle: number, type: string) => void descriptorFactories.push({ connection, handle, type }));
    rpc.handle('$debugUnregisterDescriptorFactory', (handle: number) => removeOwned(descriptorFactories, connection, handle));
    rpc.handle('$debugRegisterTrackerFactory', (handle: number, type: string) => void trackerFactories.push({ connection, handle, type }));
    rpc.handle('$debugUnregisterTrackerFactory', (handle: number) => removeOwned(trackerFactories, connection, handle));
}

export function installDebug(connection: HostConnection): void {
    const { rpc } = connection;
    installRegistrations(connection);
    rpc.handle('$debugInit', (): DebugSnapshotDto => {
        subscribers.add(connection);
        return bridge?.snapshot() ?? { breakpoints: [], sessions: [] };
    });
    rpc.handle('$debugStart', (folderUri: string | null, nameOrConfig: string | DebugConfigurationDto, options: StartDebuggingOptionsDto) =>
        requireBridge().start(folderUri ? pathFromUri(folderUri) : undefined, nameOrConfig, options ?? {}),
    );
    rpc.handle('$debugStop', (sessionId: string | null) => requireBridge().stop(sessionId ?? undefined));
    rpc.handle('$debugCustomRequest', (sessionId: string, command: string, args: unknown) => requireBridge().customRequest(sessionId, command, args));
    rpc.handle('$debugProtocolBreakpoint', (sessionId: string, breakpointId: string) => requireBridge().protocolBreakpoint(sessionId, breakpointId));
    rpc.handle('$debugAddBreakpoints', (list: BreakpointDto[]) => requireBridge().addBreakpoints(list));
    rpc.handle('$debugRemoveBreakpoints', (ids: string[]) => requireBridge().removeBreakpoints(ids));
    rpc.handle('$debugConsoleAppend', (text: string) => requireBridge().appendConsole(text));
    rpc.handle('$debugInlineMessage', (sessionId: string, message: unknown) => inlineListeners.get(sessionId)?.(message));
    connection.onDispose(() => {
        subscribers.delete(connection);
        for (const list of [configProviders, descriptorFactories, trackerFactories]) removeOwned(list, connection);
    });
}
