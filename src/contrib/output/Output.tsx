import * as monaco from 'monaco-editor';
import { createEffect, onCleanup, onMount, Show } from 'solid-js';
import { editorOptions } from '../../editor/options';
import { EmptyState } from '../../workbench/ui';
import { activeChannel, channelModel, scrollLock } from './channels';

function isAtBottom(editor: monaco.editor.IStandaloneCodeEditor): boolean {
    const model = editor.getModel();
    if (!model) return true;
    const visible = editor.getVisibleRanges().at(-1);
    return !visible || visible.endLineNumber >= model.getLineCount() - 1;
}

export function OutputView() {
    let host!: HTMLDivElement;
    let editor: monaco.editor.IStandaloneCodeEditor | undefined;
    onMount(() => {
        const base = editorOptions();
        editor = monaco.editor.create(host, {
            fontFamily: base.fontFamily,
            fontSize: base.fontSize,
            fontLigatures: false,
            readOnly: true,
            domReadOnly: true,
            minimap: { enabled: false },
            lineNumbers: 'off',
            glyphMargin: false,
            folding: false,
            lineDecorationsWidth: 8,
            wordWrap: 'on',
            renderLineHighlight: 'none',
            scrollBeyondLastLine: false,
            automaticLayout: true,
            fixedOverflowWidgets: true,
            overviewRulerLanes: 0,
            guides: { indentation: false },
            unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
            scrollbar: { verticalScrollbarSize: 14, horizontalScrollbarSize: 12, useShadows: false },
            stickyScroll: { enabled: false },
            contextmenu: true,
        });
        let follow = true;
        const instance = editor;
        instance.onDidScrollChange(() => {
            follow = isAtBottom(instance);
        });
        instance.onDidChangeModelContent(() => {
            const model = instance.getModel();
            if (model && follow && !scrollLock()) instance.revealLine(model.getLineCount());
        });
        createEffect(() => {
            const channel = activeChannel();
            const model = channel ? channelModel(channel) : null;
            instance.setModel(model);
            follow = true;
            if (model) instance.revealLine(model.getLineCount());
        });
    });
    onCleanup(() => editor?.dispose());
    return (
        <div class="output-view">
            <Show when={!activeChannel()}>
                <EmptyState>No output yet.</EmptyState>
            </Show>
            <div class="output-editor" ref={host} classList={{ hidden: !activeChannel() }} />
        </div>
    );
}
