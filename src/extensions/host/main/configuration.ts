import * as jsonc from 'jsonc-parser';
import { bus } from '../../../lib/bus';
import { join } from '../../../lib/paths';
import { call } from '../../../lib/rpc';
import { updateSetting, userSettingsFile } from '../../../lib/settings';
import { SETTINGS } from '../../../lib/settings-schema';
import { workspaceRoot } from '../../../workspace';
import type { ConfigurationDto } from '../dto';
import type { HostConnection } from './connection';

async function readObject(path: string): Promise<Record<string, unknown>> {
    try {
        const { content } = await call<{ content: string }>('fs.readFile', { path });
        const value: unknown = jsonc.parse(content, [], { allowTrailingComma: true });
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    } catch (err) {
        // A missing settings file is an empty layer.
        console.debug(`no settings at ${path}`, err);
        return {};
    }
}

/** The layers of settings a host resolves `getConfiguration` from. */
export async function configurationSnapshot(): Promise<ConfigurationDto> {
    const defaults = Object.fromEntries(Object.entries(SETTINGS).map(([key, schema]) => [key, schema.default]));
    const root = workspaceRoot();
    const user = userSettingsFile() ? await readObject(userSettingsFile()) : {};
    const workspace = root ? { ...(await readObject(join(root, '.vscode', 'settings.json'))), ...(await readObject(join(root, '.tiny-vsc', 'settings.json'))) } : {};
    return { defaults, user, workspace };
}

export function installConfiguration(connection: HostConnection): void {
    connection.rpc.handle('$updateConfiguration', (key: string, value: unknown, target: 'user' | 'workspace') => updateSetting(key, value ?? undefined, target));
}

/** Sends new settings to every host when a settings file changes. */
export function watchConfiguration(hosts: () => readonly HostConnection[]): void {
    bus.configChanged.on(() => {
        void configurationSnapshot().then((snapshot) => {
            for (const host of hosts()) host.rpc.notify('$acceptConfiguration', snapshot);
        });
    });
}
