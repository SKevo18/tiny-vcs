import * as monaco from 'monaco-editor';
import { createEffect, on, onCleanup, onMount } from 'solid-js';
import { bus } from '../lib/bus';
import { applyContributions, setCursorInfo } from './contributions';
import { getDocument } from './documents';
import { type EditorInput, notifyActiveEditorChanged, pinEditor, registerCodeEditor, revealTick, setActiveGroup, takePendingFocus, takePendingSelection, trackCursor } from './editors';
import { editorOptions } from './options';

type FileInput = Extract<EditorInput, { kind: 'file' }>;

interface Props {
    groupId: number;
    input: FileInput | undefined;
    visible: boolean;
}

function publishCursor(editor: monaco.editor.ICodeEditor, path: string | undefined) {
    const model = editor.getModel();
    const position = editor.getPosition();
    if (!model || !position) return setCursorInfo(undefined);
    const selections = editor.getSelections() ?? [];
    const options = model.getOptions();
    setCursorInfo({
        line: position.lineNumber,
        column: position.column,
        selectedChars: selections.reduce((n, s) => n + model.getValueInRange(s).length, 0),
        selections: selections.length,
        tabSize: options.tabSize,
        insertSpaces: options.insertSpaces,
        eol: model.getEOL() === '\n' ? 'LF' : 'CRLF',
        languageId: model.getLanguageId(),
        encoding: path ? (getDocument(path)?.encoding ?? 'utf-8') : 'utf-8',
    });
}

/** Wires focus, cursor and settings tracking. Returns a cleanup function. */
function wire(editor: monaco.editor.IStandaloneCodeEditor, props: Props): () => void {
    const path = () => props.input?.path;
    const disposeContributions = applyContributions(editor);
    editor.onDidFocusEditorText(() => {
        setActiveGroup(props.groupId);
        publishCursor(editor, path());
    });
    editor.onDidChangeCursorSelection(() => {
        publishCursor(editor, path());
        const position = editor.getPosition();
        const current = path();
        if (current && position) trackCursor(current, position.lineNumber);
    });
    editor.onDidChangeModelContent(() => {
        if (props.input) pinEditor(props.groupId, props.input.id);
    });
    editor.onDidChangeModelOptions(() => publishCursor(editor, path()));
    editor.onDidChangeModelLanguage(() => {
        editor.updateOptions(editorOptions(editor.getModel()?.getLanguageId()));
        publishCursor(editor, path());
        notifyActiveEditorChanged();
    });
    const offConfig = bus.configChanged.on(() => editor.updateOptions(editorOptions(editor.getModel()?.getLanguageId())));
    return () => {
        offConfig();
        disposeContributions();
    };
}

function show(editor: monaco.editor.IStandaloneCodeEditor, input: FileInput, viewStates: Map<string, monaco.editor.ICodeEditorViewState | null>) {
    const doc = getDocument(input.path);
    if (!doc) {
        editor.setModel(null);
        return;
    }
    if (editor.getModel() !== doc.model) {
        editor.setModel(doc.model);
        editor.updateOptions({ ...editorOptions(doc.languageId()), readOnly: doc.readonly });
        const state = viewStates.get(input.path);
        if (state) editor.restoreViewState(state);
    }
    const selection = takePendingSelection(input.id);
    if (selection) {
        const range = new monaco.Range(selection.line, selection.column ?? 1, selection.endLine ?? selection.line, selection.endColumn ?? selection.column ?? 1);
        editor.setSelection(range);
        editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate);
    }
    if (takePendingFocus(input.id)) editor.focus();
}

/** One Monaco editor per editor group. Switching tabs swaps the model and restores the view state. */
export function CodeEditor(props: Props) {
    let container!: HTMLDivElement;
    let editor: monaco.editor.IStandaloneCodeEditor | undefined;
    const viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>();

    onMount(() => {
        const instance = monaco.editor.create(container, { ...editorOptions(), model: null });
        editor = instance;
        registerCodeEditor(props.groupId, instance);
        const unwire = wire(instance, props);
        onCleanup(() => {
            unwire();
            registerCodeEditor(props.groupId, undefined);
            instance.dispose();
        });
    });

    createEffect(
        on([() => props.input, revealTick], ([input], previous) => {
            if (!editor) return;
            const previousInput = previous?.[0];
            if (previousInput && previousInput !== input) viewStates.set(previousInput.path, editor.saveViewState());
            if (input) show(editor, input, viewStates);
            else editor.setModel(null);
            publishCursor(editor, input?.path);
            notifyActiveEditorChanged();
        }),
    );

    createEffect(() => {
        if (props.visible) editor?.layout();
    });

    return <div class="code-editor" ref={container} style={{ display: props.visible ? 'block' : 'none' }} />;
}
