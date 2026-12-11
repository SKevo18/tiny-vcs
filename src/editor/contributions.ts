import type * as monaco from 'monaco-editor';
import { createSignal } from 'solid-js';
import { debounce, type Disposer } from '../lib/emitter';

/**
 * Attaches behavior to every code editor, such as inline blame or change markers in the gutter.
 * The contribution watches `editor.onDidChangeModel` itself and returns a disposer.
 */
export type EditorContribution = (editor: monaco.editor.ICodeEditor) => Disposer;

const contributions = new Set<EditorContribution>();
/** Live editors with the disposer of each contribution applied to them. */
const applied = new Map<monaco.editor.ICodeEditor, Map<EditorContribution, Disposer>>();

/** Applies the contribution to every open editor and every later one. The disposer detaches it everywhere. */
export function registerEditorContribution(contribution: EditorContribution): Disposer {
    contributions.add(contribution);
    for (const [editor, own] of applied) own.set(contribution, contribution(editor));
    return () => {
        contributions.delete(contribution);
        for (const own of applied.values()) {
            own.get(contribution)?.();
            own.delete(contribution);
        }
    };
}

export function applyContributions(editor: monaco.editor.ICodeEditor): Disposer {
    const own = new Map([...contributions].map((contribution) => [contribution, contribution(editor)]));
    applied.set(editor, own);
    return () => {
        applied.delete(editor);
        for (const dispose of own.values()) dispose();
    };
}

/**
 * Registers per-model state for features that pin markers to lines, like bookmarks and breakpoints.
 * `sync` runs debounced after edits and once more before the model goes away, `render` runs once now.
 */
export function trackLineMarkers<S>(
    tracked: Map<monaco.editor.ITextModel, S>,
    model: monaco.editor.ITextModel,
    state: S,
    hooks: { sync: (model: monaco.editor.ITextModel, state: S) => void; render: (model: monaco.editor.ITextModel, state: S) => void },
): void {
    tracked.set(model, state);
    const sync = debounce(() => hooks.sync(model, state), 300);
    model.onDidChangeContent(() => sync());
    model.onWillDispose(() => {
        sync.flush();
        tracked.delete(model);
    });
    hooks.render(model, state);
}

export interface CursorInfo {
    line: number;
    column: number;
    selectedChars: number;
    selections: number;
    tabSize: number;
    insertSpaces: boolean;
    eol: string;
    languageId: string;
    encoding: string;
}

const [cursor, setCursor] = createSignal<CursorInfo | undefined>();
export { cursor as cursorInfo, setCursor as setCursorInfo };
