import * as monaco from 'monaco-editor';
import { call } from '../../../lib/rpc';
import type { CommandDto, TextEditDto, WorkspaceEditDto } from '../dto';
import { runCommandDto } from './commands';
import type { HostConnection } from './connection';
import { modelFor, toMonacoRange } from './documents';
import { liveConnections } from './hosts';

function pathOf(uri: string): string {
    return monaco.Uri.parse(uri).fsPath;
}

/** Snippet syntax in plain workspace edits is reduced to its placeholder text. */
function plainText(edit: TextEditDto): string {
    return edit.snippet ? edit.newText.replaceAll(/\$\{\d+:([^}]*)\}/g, '$1').replaceAll(/\$\{?\d+\}?/g, '') : edit.newText;
}

async function applyText(uri: string, edits: TextEditDto[]) {
    const model = await modelFor(uri);
    model.pushStackElement();
    model.pushEditOperations([], edits.map((e) => ({ range: toMonacoRange(e.range), text: plainText(e), forceMoveMarkers: true })), () => null);
    model.pushStackElement();
}

/**
 * Applies an extension's WorkspaceEdit. Text edits go to documents, opening closed files as unsaved
 * documents like VS Code. File operations run on disk in order.
 */
export async function applyWorkspaceEdit(dto: WorkspaceEditDto): Promise<boolean> {
    let pending: { uri: string; edits: TextEditDto[] } | undefined;
    const flush = async () => {
        if (pending) await applyText(pending.uri, pending.edits);
        pending = undefined;
    };
    for (const entry of dto.entries) {
        if (entry.kind === 'text') {
            if (pending && pending.uri !== entry.uri) await flush();
            pending ??= { uri: entry.uri, edits: [] };
            pending.edits.push(entry.edit);
            continue;
        }
        await flush();
        if (entry.kind === 'create') {
            const exists = (await call<unknown>('fs.stat', { path: pathOf(entry.uri) })) !== null;
            if (exists && entry.ignoreIfExists) continue;
            if (exists && !entry.overwrite) return false;
            await call('exthost.writeBinary', { path: pathOf(entry.uri), base64: entry.contents ?? '' });
        } else if (entry.kind === 'delete') {
            const exists = (await call<unknown>('fs.stat', { path: pathOf(entry.uri) })) !== null;
            if (!exists && entry.ignoreIfNotExists) continue;
            await call('fs.delete', { path: pathOf(entry.uri), useTrash: true });
        } else {
            await call('fs.rename', { from: pathOf(entry.from), to: pathOf(entry.to) });
        }
    }
    await flush();
    return true;
}

/** Opens the files a rename touches, because Monaco applies text edits to open models only. */
export async function preloadEditTargets(dto: WorkspaceEditDto): Promise<void> {
    const uris = new Set(dto.entries.flatMap((e) => (e.kind === 'text' && e.uri.startsWith('file:') ? [e.uri] : [])));
    await Promise.all([...uris].map((uri) => modelFor(uri)));
}

export const APPLY_EDIT_COMMAND = 'tiny-vsc.exthost.applyEdit';

/** The Monaco command code actions with edits run. It applies the edit, then runs the action's command. */
export function registerApplyEditCommand(): void {
    monaco.editor.registerCommand(APPLY_EDIT_COMMAND, async (_accessor, connectionId: number, edit: WorkspaceEditDto, then?: CommandDto) => {
        await applyWorkspaceEdit(edit);
        const connection = liveConnections().find((c) => c.id === connectionId);
        if (connection && then) await runCommandDto(connection, then);
    });
}

export function installEdits(connection: HostConnection): void {
    connection.rpc.handle('$applyWorkspaceEdit', applyWorkspaceEdit);
}
