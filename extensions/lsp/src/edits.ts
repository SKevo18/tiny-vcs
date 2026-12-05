import * as monaco from 'monaco-editor';
import { acquireDocument, getDocument, releaseDocument } from '@/editor/documents';
import { pathFromUri } from '@/lib/paths';
import { call } from '@/lib/rpc';
import { toRange } from './convert';
import type { ResourceOperation, TextDocumentEdit, TextEdit, WorkspaceEdit } from './protocol';

/** Applies text edits to a document. The edits use positions of the unchanged text, like LSP. */
export function applyTextEdits(model: monaco.editor.ITextModel, edits: TextEdit[]): void {
    if (edits.length === 0) return;
    const operations = edits.map((e) => ({ range: monaco.Range.lift(toRange(e.range)), text: e.newText, forceMoveMarkers: true }));
    model.pushStackElement();
    model.pushEditOperations([], operations, () => null);
    model.pushStackElement();
}

async function editFile(uri: string, edits: TextEdit[]) {
    const path = pathFromUri(uri);
    const loaded = getDocument(path);
    if (loaded) {
        applyTextEdits(loaded.model, edits);
        return;
    }
    const doc = await acquireDocument(path);
    try {
        applyTextEdits(doc.model, edits);
    } finally {
        // A changed document stays loaded while it is dirty, so autosave or Save All writes it.
        releaseDocument(path);
    }
}

async function applyResourceOperation(op: ResourceOperation) {
    if (op.kind === 'create') {
        const exists = (await call<unknown>('fs.stat', { path: pathFromUri(op.uri) })) !== null;
        if (exists && (op.options?.ignoreIfExists || !op.options?.overwrite)) return;
        await call('fs.writeFile', { path: pathFromUri(op.uri), content: '' });
    } else if (op.kind === 'rename') {
        await call('fs.rename', { from: pathFromUri(op.oldUri), to: pathFromUri(op.newUri) });
    } else {
        await call('fs.delete', { path: pathFromUri(op.uri) });
    }
}

/** Applies a WorkspaceEdit across files. Files that are not open are loaded first. */
export async function applyWorkspaceEdit(edit: WorkspaceEdit): Promise<boolean> {
    if (edit.documentChanges) {
        for (const change of edit.documentChanges) {
            if ('kind' in change) await applyResourceOperation(change);
            else await editFile((change as TextDocumentEdit).textDocument.uri, (change as TextDocumentEdit).edits);
        }
        return true;
    }
    for (const [uri, edits] of Object.entries(edit.changes ?? {})) await editFile(uri, edits);
    return true;
}

/** Converts a WorkspaceEdit for Monaco's rename and code action UI. */
export function toMonacoWorkspaceEdit(edit: WorkspaceEdit): monaco.languages.WorkspaceEdit {
    const edits: monaco.languages.IWorkspaceTextEdit[] = [];
    const push = (uri: string, list: TextEdit[], version?: number | null) => {
        const resource = monaco.Uri.file(pathFromUri(uri));
        for (const e of list) edits.push({ resource, versionId: version ?? undefined, textEdit: { range: toRange(e.range), text: e.newText } });
    };
    for (const change of edit.documentChanges ?? []) if (!('kind' in change)) push(change.textDocument.uri, change.edits, change.textDocument.version);
    for (const [uri, list] of Object.entries(edit.changes ?? {})) push(uri, list);
    return { edits };
}

/** True when every file the edit touches is loaded, so Monaco can apply it with undo support. */
export function editTargetsLoaded(edit: WorkspaceEdit): boolean {
    if (edit.documentChanges?.some((c) => 'kind' in c)) return false;
    const uris = [...(edit.documentChanges ?? []).map((c) => (c as TextDocumentEdit).textDocument.uri), ...Object.keys(edit.changes ?? {})];
    return uris.every((uri) => monaco.editor.getModel(monaco.Uri.file(pathFromUri(uri))) !== null);
}
