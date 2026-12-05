import { EventEmitter } from './events';
import { initData, rpc } from './host';
import { createTelemetryLogger, type TelemetrySender } from './telemetry';
import { LogLevel, UIKind } from './ui-types';
import type { Uri } from './uri';

/** VS Code's `env` for one extension. Telemetry is always off and never fires a change, the user wants none. */
export function createEnv(extensionId: string) {
    const init = initData();
    const never = new EventEmitter<never>().event;
    return {
        appName: init.appName,
        appRoot: init.appRoot,
        appHost: init.uiKind === UIKind.Desktop ? 'desktop' : 'web',
        uriScheme: 'tiny-vsc',
        language: init.language,
        machineId: init.machineId,
        sessionId: init.sessionId,
        shell: init.shell,
        uiKind: init.uiKind,
        remoteName: undefined,
        remoteAuthority: undefined,
        isNewAppInstall: false,
        isTelemetryEnabled: false,
        isAppPortable: false,
        logLevel: LogLevel.Info,
        onDidChangeTelemetryEnabled: never,
        createTelemetryLogger: (sender: TelemetrySender) => createTelemetryLogger(extensionId, sender),
        onDidChangeShell: never,
        onDidChangeLogLevel: never,
        clipboard: {
            readText: () => rpc().request<string>('$clipboardRead'),
            writeText: (value: string) => rpc().request<void>('$clipboardWrite', value),
        },
        openExternal: (target: Uri) => rpc().request<boolean>('$openExternal', target.toString()),
        asExternalUri: async (target: Uri) => target,
    };
}

type L10nArgs = unknown[] | Record<string, unknown>;

/** VS Code's `l10n.t`. Tiny VSC has no translations, so it only fills `{0}` and `{name}` placeholders. */
export function translate(first: string | { message: string; args?: L10nArgs }, ...rest: unknown[]): string {
    const message = typeof first === 'string' ? first : first.message;
    const only = rest[0];
    const named = rest.length === 1 && typeof only === 'object' && only !== null && !Array.isArray(only);
    const values: L10nArgs = typeof first === 'string' ? (named ? (only as Record<string, unknown>) : rest) : (first.args ?? []);
    return message.replaceAll(/\{([^}]+)\}/g, (match, key: string) => {
        const value = Array.isArray(values) ? values[Number(key)] : values[key];
        return value === undefined ? match : String(value);
    });
}
