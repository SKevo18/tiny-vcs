import { describe, expect, test } from 'bun:test';
import type * as monaco from 'monaco-editor';
import { applyContributions, registerEditorContribution } from './contributions';

describe('registerEditorContribution', () => {
    test('attaches to open and later editors, and detaches from each exactly once', () => {
        const first = {} as monaco.editor.ICodeEditor;
        const second = {} as monaco.editor.ICodeEditor;
        const attached = new Set<monaco.editor.ICodeEditor>();
        let detached = 0;
        const closeFirst = applyContributions(first);
        const dispose = registerEditorContribution((editor) => {
            attached.add(editor);
            return () => {
                attached.delete(editor);
                detached++;
            };
        });
        expect(attached.has(first)).toBe(true);
        const closeSecond = applyContributions(second);
        expect(attached.has(second)).toBe(true);
        dispose();
        expect(attached.size).toBe(0);
        closeFirst();
        closeSecond();
        expect(detached).toBe(2);
    });
});
