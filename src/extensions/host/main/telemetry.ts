import { openFile } from '../../../editor/editors';
import { registerCommand } from '../../../lib/commands';
import { join } from '../../../lib/paths';
import { appInfo } from '../../../lib/platform';
import { call } from '../../../lib/rpc';
import { setting } from '../../../lib/settings';
import { registerSettings } from '../../../lib/settings-schema';
import { notify } from '../../../workbench/notifications';
import type { HostConnection } from './connection';
import { appendHostLog } from './log';

const SETTING = 'telemetry.logExtensionEvents';

interface TelemetryEventDto {
    time: string;
    extension: string;
    kind: 'usage' | 'error';
    event: string;
    data: unknown;
}

function logPath(): string {
    return join(appInfo().dataDir, 'logs', 'telemetry.log');
}

let writes: Promise<void> = Promise.resolve();

/** Appends events one after another, so lines from concurrent extensions never interleave. */
function append(event: TelemetryEventDto) {
    const line = `${JSON.stringify({ time: event.time, extension: event.extension, kind: event.kind, event: event.event, data: event.data })}\n`;
    writes = writes.then(() => call<void>('fs.appendFile', { path: logPath(), content: line })).catch((err: unknown) => appendHostLog(`cannot write the telemetry log: ${String(err)}`));
}

async function openLog() {
    const exists = await call<unknown>('fs.stat', { path: logPath() });
    if (exists) return openFile(logPath());
    notify.info(setting<boolean>(SETTING) ? 'No extension has logged a telemetry event yet.' : `Extension telemetry is not logged. Turn on ${SETTING} to write it to ${logPath()}.`);
}

/** Declares the telemetry log setting and its command. Runs once. */
export function registerTelemetryLog(): void {
    registerSettings({
        [SETTING]: {
            type: 'boolean',
            default: false,
            description:
                'Write the telemetry events extensions try to send to <data dir>/logs/telemetry.log, one JSON line each. Tiny VSC never sends telemetry anywhere, and extensions are always told that telemetry is off.',
        },
    });
    registerCommand({ id: 'tiny-vsc.openTelemetryLog', title: 'Open Extension Telemetry Log', category: 'Developer', run: () => void openLog() });
}

export function installTelemetry(connection: HostConnection): void {
    connection.rpc.handle('$telemetryLog', (event: TelemetryEventDto) => {
        if (setting<boolean>(SETTING) === true) append(event);
    });
}
