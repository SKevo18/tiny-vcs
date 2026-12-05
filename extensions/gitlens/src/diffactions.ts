import type * as monaco from 'monaco-editor';
import type { EditorInput } from '@/editor/editors';
import { registerDiffEditorAction } from '@/editor/DiffEditor';
import { applyPatch, show } from '@ext/git/src/api';
import { runGit } from '@ext/git/src/repository';
import { notify } from '@/workbench/notifications';
import { loadIndex, reloadAllDirtyDiffs } from './dirtydiff';
import { buildPatch, computeHunks, type Hunk, hunkLines, modelLines } from './hunks';
import { applyEdits, fileRef, lineReplaceEdit } from './shared';

type DiffInput = Extract<EditorInput, { kind: 'diff' }>;

function touchesSelection(selections: monaco.Selection[], start: number, end: number): boolean {
    return selections.some((s) => s.startLineNumber <= end && s.endLineNumber >= start);
}

function isWorkingFileDiff(input: DiffInput): boolean {
    return input.repo !== undefined && input.modified.type === 'file';
}

async function stageSelectedRanges(input: DiffInput, editor: monaco.editor.IStandaloneDiffEditor): Promise<void> {
    const modifiedEditor = editor.getModifiedEditor();
    const model = modifiedEditor.getModel();
    const ref = fileRef(input.modified.type === 'file' ? input.modified.path : undefined);
    if (!model || !ref) return;
    const index = await loadIndex(ref);
    if (index === undefined) return;
    const old = index === 'untracked' ? { lines: [], eol: true } : index;
    const current = modelLines(model);
    const selections = modifiedEditor.getSelections() ?? [];
    const hunks = (computeHunks(old, current) ?? []).filter((h) => touchesSelection(selections, ...hunkLines(h)));
    if (hunks.length === 0) {
        notify.info('The selection contains no changes to stage.');
        return;
    }
    const patch = buildPatch(ref.rel, hunks, { old, new: current, newFile: index === 'untracked' });
    await runGit(ref.repo, 'Staging Selected Ranges', () => applyPatch(ref.repo.root, patch, { cached: true }));
    reloadAllDirtyDiffs();
    const original = input.original;
    const originalModel = editor.getOriginalEditor().getModel();
    if (original.type === 'git' && (original.rev === '' || original.rev === ':0') && originalModel) {
        const staged = await show(ref.repo.root, '', ref.rel);
        originalModel.setValue(staged.content);
    }
}

/** Converts a Monaco line change to a hunk between the original (old) and modified (new) side. */
function lineChangeHunk(change: monaco.editor.ILineChange, original: monaco.editor.ITextModel): Hunk {
    const oldLines: string[] = [];
    for (let line = change.originalStartLineNumber; change.originalEndLineNumber > 0 && line <= change.originalEndLineNumber; line += 1) oldLines.push(original.getLineContent(line));
    const deleted = change.modifiedEndLineNumber === 0;
    const newCount = deleted ? 0 : change.modifiedEndLineNumber - change.modifiedStartLineNumber + 1;
    return {
        oldStart: change.originalEndLineNumber === 0 ? change.originalStartLineNumber + 1 : change.originalStartLineNumber,
        oldLines,
        newStart: deleted ? change.modifiedStartLineNumber + 1 : change.modifiedStartLineNumber,
        newLines: new Array<string>(newCount).fill(''),
    };
}

function revertSelectedRanges(_input: DiffInput, editor: monaco.editor.IStandaloneDiffEditor): void {
    const modifiedEditor = editor.getModifiedEditor();
    const model = modifiedEditor.getModel();
    const original = editor.getOriginalEditor().getModel();
    if (!model || !original) return;
    const selections = modifiedEditor.getSelections() ?? [];
    const hunks = (editor.getLineChanges() ?? []).map((c) => lineChangeHunk(c, original)).filter((h) => touchesSelection(selections, ...hunkLines(h)));
    if (hunks.length === 0) {
        notify.info('The selection contains no changes to revert.');
        return;
    }
    applyEdits(
        model,
        hunks.map((h) => lineReplaceEdit(model, h.newStart, h.newStart + h.newLines.length - 1, h.oldLines)),
    );
}

export function registerDiffActions(): void {
    registerDiffEditorAction({ icon: 'discard', title: 'Revert Selected Ranges', when: isWorkingFileDiff, run: revertSelectedRanges });
    registerDiffEditorAction({ icon: 'add', title: 'Stage Selected Ranges', when: isWorkingFileDiff, run: stageSelectedRanges });
}
