import * as monaco from 'monaco-editor';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices.js';
import { IUndoRedoService } from 'monaco-editor/platform/undoRedo/common/undoRedo.js';
import { setting } from '../lib/settings';
import { stepsToDrop } from './undoLimit';

function trim(model: monaco.editor.ITextModel): void {
    const limit = setting<number>('editor.undoHistorySize');
    if (!(limit > 0)) return;
    const service = StandaloneServices.get(IUndoRedoService);
    const stack = service._editStacks?.get(service.getUriComparisonKey(model.uri));
    if (!stack || stack.locked || stack._past.length <= limit) return;
    const drop = stepsToDrop(stack._past, limit);
    if (drop === 0) return;
    stack._past.splice(0, drop);
    stack.versionId += 1;
}

/**
 * Applies `editor.undoHistorySize`. Monaco keeps every undo step of an open file and has no limit of its own, so
 * after each change the oldest steps over the limit are dropped from the file's stack.
 */
export function installUndoHistoryLimit(): void {
    monaco.editor.onDidCreateModel((model) => {
        model.onDidChangeContent(() => trim(model));
    });
}
