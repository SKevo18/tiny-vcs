import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { createSignal } from 'solid-js';
import { showInputBox } from './workbench/quickinput';
import { basename } from './lib/paths';
import { call, isTauri } from './lib/rpc';
import { loadWorkspaceSettings, setting } from './lib/settings';
import { loadState, saveState } from './lib/storage';

export interface Workspace {
    root: string;
    name: string;
}

const [workspace, setWorkspace] = createSignal<Workspace | null>(null);
export { workspace };

export function workspaceRoot(): string | undefined {
    return workspace()?.root;
}

declare global {
    interface Window {
        __TINY_VSC_INIT__?: { folder?: string | null; openFiles?: boolean };
    }
}

const FOLDER_KEY = 'tiny-vsc.folder';
const MAX_RECENT = 30;

/** Globs excluded from quick open and the file index, from `files.exclude` and `search.exclude`. */
export function indexExcludes(): string[] {
    const excludes = { ...setting<Record<string, boolean>>('files.exclude'), ...setting<Record<string, boolean>>('search.exclude') };
    return Object.entries(excludes)
        .filter(([, enabled]) => enabled === true)
        .map(([glob]) => glob);
}

/** The first window the app opens. It reopens the last folder and adopts backups an empty window left. */
export function isMainWindow(): boolean {
    return !isTauri || getCurrentWebviewWindow().label === 'main';
}

/** Whether the shell opened this window for files, like files from Finder's Open With, which then open on their own. */
export function openedForFiles(): boolean {
    return window.__TINY_VSC_INIT__?.openFiles === true;
}

/**
 * Picks the folder for this window. A folder chosen earlier in the window wins, then the launch argument, then the
 * last one used. A window opened for files has no folder.
 */
export async function initialFolder(): Promise<string | null> {
    const chosen = sessionStorage.getItem(FOLDER_KEY);
    if (chosen !== null) return chosen || null;
    const launch = window.__TINY_VSC_INIT__?.folder;
    if (launch) return launch;
    return isMainWindow() && !openedForFiles() ? loadState<string | null>('lastWorkspace', null) : null;
}

export async function openWorkspace(path: string): Promise<void> {
    const { root } = await call<{ root: string }>('workspace.open', { root: path, index: { excludes: indexExcludes(), useIgnoreFiles: setting<boolean>('search.useIgnoreFiles') } });
    await loadWorkspaceSettings(root);
    setWorkspace({ root, name: basename(root) });
    saveState('lastWorkspace', root);
    const recent = await loadState<string[]>('recentWorkspaces', []);
    // The shell's Dock menu reads this list from the store too, so the key and its shape are shared with src-tauri.
    saveState('recentWorkspaces', [root, ...recent.filter((r) => r !== root)].slice(0, MAX_RECENT));
}

/** Rebuilds the file index, for example after `files.exclude` changed. */
export async function reindexWorkspace(): Promise<void> {
    const root = workspaceRoot();
    if (root) await call('index.build', { root, options: { excludes: indexExcludes(), useIgnoreFiles: setting<boolean>('search.useIgnoreFiles') } });
}

export function recentWorkspaces(): Promise<string[]> {
    return loadState<string[]>('recentWorkspaces', []);
}

/**
 * Switches this window to another folder. The window reloads so every service starts clean. A folder that another
 * window shows brings that window forward instead, like VS Code.
 */
export async function switchWorkspace(path: string | null): Promise<void> {
    if (path && isTauri && (await invoke<boolean>('focus_folder_window', { folder: path }))) return;
    sessionStorage.setItem(FOLDER_KEY, path ?? '');
    location.reload();
}

export async function pickFolder(): Promise<string | null> {
    if (isTauri) {
        const picked = await openDialog({ directory: true, multiple: false, title: 'Open Folder' });
        return typeof picked === 'string' ? picked : null;
    }
    return (await showInputBox({ prompt: 'Folder path', placeholder: '/path/to/project' })) ?? null;
}

export async function openFolderInNewWindow(path: string | null): Promise<void> {
    if (isTauri) {
        await invoke('open_window', { folder: path });
    } else {
        window.open(location.href, '_blank');
    }
}
