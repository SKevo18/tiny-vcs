import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { dirtyDocuments, isUntitled, saveDocument, saveWithPrompt, type TextDocument } from '../editor/documents';
import { backupUntitled, dropUntitledBackups } from '../editor/editors';
import { registerCommand } from '../lib/commands';
import { basename } from '../lib/paths';
import { isTauri } from '../lib/rpc';
import { setting } from '../lib/settings';
import { flushState } from '../lib/storage';
import { workspaceRoot } from '../workspace';
import { showDialog } from './dialog';

/** Like VS Code, `onExit` keeps untitled files only when the app session ends, and a plain window close asks. */
function hotExitApplies(endsSession: boolean): boolean {
    const mode = setting<string>('files.hotExit');
    return mode === 'onExitAndWindowClose' || (mode === 'onExit' && endsSession);
}

async function askToSave(dirty: TextDocument[]): Promise<boolean> {
    const names = dirty.map((doc) => (isUntitled(doc.path) ? doc.path.slice('untitled:'.length) : basename(doc.path)));
    const single = dirty.length === 1;
    const result = await showDialog({
        message: single ? `Do you want to save the changes you made to ${names[0]}?` : `Do you want to save the changes to the following ${dirty.length} files?`,
        detail: single ? "Your changes will be lost if you don't save them." : names.join('\n'),
        buttons: [single ? 'Save' : 'Save All', "Don't Save"],
        cancel: 'Cancel',
        severity: 'warning',
    });
    if (result.button === "Don't Save") return true;
    if (result.button === undefined) return false;
    for (const doc of dirty) {
        if (!(await saveWithPrompt(doc.path, workspaceRoot() ?? undefined))) return false;
    }
    return true;
}

/**
 * Saves or discards unsaved documents before the window goes away. Resolves false when the user cancels.
 * Untitled files skip the question only when hot exit applies and their backup was written.
 */
export async function confirmUnsaved(endsSession: boolean): Promise<boolean> {
    const backedUp = hotExitApplies(endsSession) ? await backupUntitled() : new Set<string>();
    const pending = dirtyDocuments().filter((doc) => !backedUp.has(doc.path) && !(isUntitled(doc.path) && doc.model.getValueLength() === 0));
    if (setting<string>('files.autoSave') !== 'off') {
        for (const doc of pending) if (!isUntitled(doc.path)) await saveDocument(doc.path, 'auto');
    }
    const dirty = pending.filter((doc) => doc.dirty());
    if (dirty.length > 0 && !(await askToSave(dirty))) return false;
    if (backedUp.size === 0) {
        try {
            await dropUntitledBackups();
        } catch (err) {
            // A stale backup only brings back text the user already saved or discarded, so closing goes on.
            console.warn('cannot remove untitled backups', err);
        }
    }
    return true;
}

const closeParticipants: (() => Promise<unknown>)[] = [];

/** Runs work like stopping this window's language servers before the desktop window closes. */
export function onWillCloseWindow(participant: () => Promise<unknown>): void {
    closeParticipants.push(participant);
}

/** Guards window close and app quit against losing unsaved documents. */
export function installLifecycle(): void {
    registerCommand({ id: 'workbench.action.quit', title: 'Quit', run: () => (isTauri ? invoke('quit_app') : window.close()) });
    if (!isTauri) {
        window.addEventListener('beforeunload', (event) => {
            if (dirtyDocuments().length > 0) event.preventDefault();
        });
        return;
    }
    void getCurrentWindow().onCloseRequested(async (event) => {
        if (await confirmUnsaved(await invoke<boolean>('close_ends_session'))) {
            await Promise.allSettled([flushState(), ...closeParticipants.map((participant) => participant())]);
            return;
        }
        event.preventDefault();
        await invoke('cancel_quit');
    });
}
