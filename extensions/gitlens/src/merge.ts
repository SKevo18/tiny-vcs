import * as monaco from 'monaco-editor';
import { activeCodeEditor, diffInput, openEditor } from '@/editor/editors';
import { debounce, type Disposer } from '@/lib/emitter';
import { basename } from '@/lib/paths';
import { setting } from '@/lib/settings';
import { themeColor } from '@/theme/theme';
import { applyEdits, lineReplaceEdit, pathOfModel } from './shared';

/** Line numbers of one conflict. `base` is the `|||||||` line of diff3 style conflicts. */
export interface Conflict {
    start: number;
    base?: number;
    separator: number;
    end: number;
    currentName: string;
    incomingName: string;
}

export type Resolution = 'current' | 'incoming' | 'both';

const START = '<<<<<<<';
const BASE = '|||||||';
const SEPARATOR = '=======';
const END = '>>>>>>>';

function hasMarkers(model: monaco.editor.ITextModel): boolean {
    return model.findNextMatch(`^${START}`, { lineNumber: 1, column: 1 }, true, true, null, false) !== null;
}

export function parseConflicts(model: monaco.editor.ITextModel): Conflict[] {
    if (!hasMarkers(model)) return [];
    const lines = model.getLinesContent();
    const conflicts: Conflict[] = [];
    let open: Partial<Conflict> | undefined;
    lines.forEach((text, i) => {
        const line = i + 1;
        if (text.startsWith(START)) {
            open = { start: line, currentName: text.slice(START.length).trim() };
        } else if (open && text.startsWith(BASE) && open.separator === undefined) {
            open.base = line;
        } else if (open && text.startsWith(SEPARATOR) && open.separator === undefined) {
            open.separator = line;
        } else if (open?.separator !== undefined && open.start !== undefined && text.startsWith(END)) {
            conflicts.push({ start: open.start, base: open.base, separator: open.separator, end: line, currentName: open.currentName ?? '', incomingName: text.slice(END.length).trim() });
            open = undefined;
        }
    });
    return conflicts;
}

function linesBetween(model: monaco.editor.ITextModel, from: number, to: number): string[] {
    const out: string[] = [];
    for (let line = from; line <= to; line += 1) out.push(model.getLineContent(line));
    return out;
}

export function currentLines(model: monaco.editor.ITextModel, c: Conflict): string[] {
    return linesBetween(model, c.start + 1, (c.base ?? c.separator) - 1);
}

export function incomingLines(model: monaco.editor.ITextModel, c: Conflict): string[] {
    return linesBetween(model, c.separator + 1, c.end - 1);
}

function resolvedLines(model: monaco.editor.ITextModel, c: Conflict, resolution: Resolution): string[] {
    if (resolution === 'current') return currentLines(model, c);
    if (resolution === 'incoming') return incomingLines(model, c);
    return [...currentLines(model, c), ...incomingLines(model, c)];
}

export function resolveConflicts(model: monaco.editor.ITextModel, conflicts: Conflict[], resolution: Resolution): void {
    if (conflicts.length === 0) return;
    applyEdits(
        model,
        conflicts.map((c) => lineReplaceEdit(model, c.start, c.end, resolvedLines(model, c, resolution))),
    );
}

export function conflictAt(model: monaco.editor.ITextModel, line: number): Conflict | undefined {
    return parseConflicts(model).find((c) => line >= c.start && line <= c.end);
}

export function compareConflict(model: monaco.editor.ITextModel, c: Conflict): Promise<void> {
    const name = basename(pathOfModel(model) ?? model.uri.path);
    const language = model.getLanguageId();
    return openEditor(
        diffInput(
            `${name}: Current Changes vs Incoming Changes`,
            { type: 'text', content: currentLines(model, c).join('\n'), language, name: `${name} (current)` },
            { type: 'text', content: incomingLines(model, c).join('\n'), language, name: `${name} (incoming)` },
            { description: `${c.currentName || 'Current'} vs ${c.incomingName || 'Incoming'}`, path: pathOfModel(model) },
        ),
    );
}

function lineDecoration(from: number, to: number, className: string): monaco.editor.IModelDeltaDecoration {
    return { range: new monaco.Range(from, 1, to, 1), options: { isWholeLine: true, className } };
}

function labelDecoration(model: monaco.editor.ITextModel, line: number, label: string): monaco.editor.IModelDeltaDecoration {
    const column = model.getLineMaxColumn(line);
    return { range: new monaco.Range(line, column, line, column), options: { showIfCollapsed: true, after: { content: label, inlineClassName: 'gitlens-merge-label' } } };
}

function conflictDecorations(model: monaco.editor.ITextModel, c: Conflict): monaco.editor.IModelDeltaDecoration[] {
    const out = [lineDecoration(c.start, c.start, 'gitlens-merge-current-header'), labelDecoration(model, c.start, ' (Current Change)')];
    const currentEnd = (c.base ?? c.separator) - 1;
    if (currentEnd > c.start) out.push(lineDecoration(c.start + 1, currentEnd, 'gitlens-merge-current'));
    if (c.base !== undefined) {
        out.push(lineDecoration(c.base, c.base, 'gitlens-merge-base-header'), labelDecoration(model, c.base, ' (Common Ancestor)'));
        if (c.separator - 1 > c.base) out.push(lineDecoration(c.base + 1, c.separator - 1, 'gitlens-merge-base'));
    }
    out.push(lineDecoration(c.separator, c.separator, 'gitlens-merge-separator'));
    if (c.end - 1 > c.separator) out.push(lineDecoration(c.separator + 1, c.end - 1, 'gitlens-merge-incoming'));
    out.push(lineDecoration(c.end, c.end, 'gitlens-merge-incoming-header'), labelDecoration(model, c.end, ' (Incoming Change)'));
    out.push({
        range: new monaco.Range(c.start, 1, c.end, 1),
        options: { overviewRuler: { color: themeColor('editorGutter.modifiedBackground'), position: monaco.editor.OverviewRulerLane.Full } },
    });
    return out;
}

/** Colors current and incoming blocks of conflict markers. */
export function mergeContribution(editor: monaco.editor.ICodeEditor): Disposer {
    const decorations = editor.createDecorationsCollection();
    const run = () => {
        const model = editor.getModel();
        if (!model || !setting<boolean>('merge-conflict.decorators.enabled')) return decorations.clear();
        decorations.set(parseConflicts(model).flatMap((c) => conflictDecorations(model, c)));
    };
    const update = debounce(run, 150);
    run();
    const subscriptions = [editor.onDidChangeModel(run), editor.onDidChangeModelContent(() => update())];
    return () => {
        update.cancel();
        for (const s of subscriptions) s.dispose();
        decorations.clear();
    };
}

function codeLensCommand(id: string, title: string, model: monaco.editor.ITextModel, line: number): monaco.languages.CodeLens {
    return { range: new monaco.Range(line, 1, line, 1), command: { id, title, arguments: [model.uri.toString(), line] } };
}

export function registerMergeCodeLens(): void {
    monaco.languages.registerCodeLensProvider('*', {
        provideCodeLenses(model) {
            if (!setting<boolean>('merge-conflict.codeLens.enabled')) return { lenses: [], dispose() {} };
            const lenses = parseConflicts(model).flatMap((c) => [
                codeLensCommand('merge-conflict.accept.current', 'Accept Current Change', model, c.start),
                codeLensCommand('merge-conflict.accept.incoming', 'Accept Incoming Change', model, c.start),
                codeLensCommand('merge-conflict.accept.both', 'Accept Both Changes', model, c.start),
                codeLensCommand('merge-conflict.compare', 'Compare Changes', model, c.start),
            ]);
            return { lenses, dispose() {} };
        },
    });
}

/** Model and line a merge command acts on, from code lens arguments or the active editor cursor. */
export function mergeTarget(uri?: unknown, line?: unknown): { model: monaco.editor.ITextModel; line: number } | undefined {
    if (typeof uri === 'string' && typeof line === 'number') {
        const model = monaco.editor.getModel(monaco.Uri.parse(uri));
        return model ? { model, line } : undefined;
    }
    const editor = activeCodeEditor();
    const model = editor?.getModel();
    const position = editor?.getPosition();
    return model && position ? { model, line: position.lineNumber } : undefined;
}

export function gotoConflict(delta: 1 | -1): void {
    const editor = activeCodeEditor();
    const model = editor?.getModel();
    const line = editor?.getPosition()?.lineNumber;
    if (!editor || !model || line === undefined) return;
    const conflicts = parseConflicts(model);
    if (conflicts.length === 0) return;
    const target =
        delta === 1 ? (conflicts.find((c) => c.start > line) ?? conflicts[0]) : (conflicts.findLast((c) => c.start < line && !(line >= c.start && line <= c.end)) ?? conflicts.at(-1));
    if (!target) return;
    editor.setPosition({ lineNumber: target.start, column: 1 });
    editor.revealLineInCenterIfOutsideViewport(target.start);
    editor.focus();
}
