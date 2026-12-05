import { type Event, EventEmitter } from './events';
import { rpc } from './host';
import { TelemetryTrustedValue } from './ui-types';
import { configurationValue } from './workspace';

/** The setting that writes extension telemetry events to a local file. Nothing is ever sent anywhere. */
export const TELEMETRY_LOG_SETTING = 'telemetry.logExtensionEvents';

export interface TelemetrySender {
    sendEventData(eventName: string, data?: Record<string, unknown>): void;
    sendErrorData(error: Error, data?: Record<string, unknown>): void;
    flush?(): void | PromiseLike<void>;
}

export interface TelemetryLogger {
    readonly onDidChangeEnableStates: Event<TelemetryLogger>;
    readonly isUsageEnabled: boolean;
    readonly isErrorsEnabled: boolean;
    logUsage(eventName: string, data?: Record<string, unknown>): void;
    logError(eventNameOrError: string | Error, data?: Record<string, unknown>): void;
    dispose(): void;
}

/** Turns telemetry data into plain JSON for the log. Trusted values are unwrapped and errors become plain objects. */
function toJson(value: unknown, seen: WeakSet<object>): unknown {
    if (value instanceof TelemetryTrustedValue) return toJson(value.value, seen);
    if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
    if (typeof value === 'function' || typeof value === 'symbol') return undefined;
    if (typeof value === 'bigint') return value.toString();
    if (!value || typeof value !== 'object') return value;
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (Array.isArray(value)) return value.map((item) => toJson(item, seen));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toJson(item, seen)]));
}

/**
 * VS Code's `env.createTelemetryLogger`. Extensions are told telemetry is off, and the sender, the extension's
 * own transport, is never called. With {@link TELEMETRY_LOG_SETTING} on, events go to a local log file instead.
 */
export function createTelemetryLogger(extensionId: string, _sender: TelemetrySender): TelemetryLogger {
    let disposed = false;
    const log = (kind: 'usage' | 'error', event: string, data: unknown) => {
        if (disposed || configurationValue(TELEMETRY_LOG_SETTING) !== true) return;
        rpc().notify('$telemetryLog', { time: new Date().toISOString(), extension: extensionId, kind, event, data: toJson(data, new WeakSet()) });
    };
    return {
        onDidChangeEnableStates: new EventEmitter<TelemetryLogger>().event,
        isUsageEnabled: false,
        isErrorsEnabled: false,
        logUsage: (eventName, data) => log('usage', eventName, data),
        logError: (eventNameOrError, data) => {
            if (typeof eventNameOrError === 'string') log('error', eventNameOrError, data);
            else log('error', eventNameOrError.name, { ...data, error: eventNameOrError });
        },
        dispose: () => {
            disposed = true;
        },
    };
}
