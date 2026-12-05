import { call } from './rpc';

export interface AppInfo {
    version: string;
    platform: 'macos' | 'linux' | 'windows';
    arch: string;
    home: string | null;
    configDir: string;
    dataDir: string;
    pathSeparator: string;
    /** Changes every time the core starts. */
    runId: string;
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);
export const isWindows = /Windows/.test(navigator.userAgent);

let info: AppInfo | undefined;

export async function loadAppInfo(): Promise<AppInfo> {
    info ??= await call<AppInfo>('app.info');
    return info;
}

/** App facts loaded at startup by {@link loadAppInfo}. */
export function appInfo(): AppInfo {
    if (!info) throw new Error('appInfo() called before loadAppInfo()');
    return info;
}
