import { describe, expect, test } from 'bun:test';
import { affects, ConfigurationModel } from './configuration';
import { DocumentStore, TextDocument } from './documents';
import { Position, Range } from './types';

const dto = (text: string) => ({ uri: 'file:///tmp/a.txt', languageId: 'plaintext', version: 1, text, eol: '\n' as const, isDirty: false });

describe('TextDocument', () => {
    test('lines, offsets and positions with CRLF', () => {
        const doc = new TextDocument(dto('ab\r\ncd\nef'));
        expect(doc.lineCount).toBe(3);
        expect(doc.lineAt(0).text).toBe('ab');
        expect(doc.lineAt(1).rangeIncludingLineBreak.end).toEqual(new Position(2, 0));
        expect(doc.offsetAt(new Position(1, 1))).toBe(5);
        expect(doc.positionAt(5)).toEqual(new Position(1, 1));
        expect(doc.getText(new Range(0, 1, 1, 1))).toBe('b\r\nc');
        expect(doc.validatePosition(new Position(9, 9))).toEqual(new Position(2, 2));
    });

    test('word ranges use the default word pattern', () => {
        const doc = new TextDocument(dto('let fooBar = 1.5;'));
        expect(doc.getText(doc.getWordRangeAtPosition(new Position(0, 6)))).toBe('fooBar');
        expect(doc.getWordRangeAtPosition(new Position(0, 11))).toBeUndefined();
    });

    test('applies content changes in order like the mirror model', () => {
        const store = new DocumentStore();
        const events: string[] = [];
        store.onDidChange.event((e) => events.push(e.document.getText()));
        store.open(dto('hello world'));
        store.change('file:///tmp/a.txt', [{ range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } }, rangeOffset: 6, rangeLength: 5, text: 'there\nfriend' }], 2, true);
        store.change('file:///tmp/a.txt', [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, rangeOffset: 0, rangeLength: 5, text: 'hi' }], 3, true);
        const doc = store.get('file:///tmp/a.txt');
        expect(doc?.getText()).toBe('hi there\nfriend');
        expect(doc?.version).toBe(3);
        expect(doc?.lineCount).toBe(2);
        expect(events).toEqual(['hello there\nfriend', 'hi there\nfriend']);
    });
});

describe('ConfigurationModel', () => {
    const model = new ConfigurationModel({
        defaults: { 'editor.tabSize': 4, 'fixture.greeting': 'Hello', 'fixture.list': [1] },
        user: { 'editor.tabSize': 2, editor: { fontSize: 13 }, '[python]': { 'editor.tabSize': 8 } },
        workspace: { 'fixture.greeting': 'Hi' },
    });

    test('workspace beats user beats defaults, language sections win for that language', () => {
        expect(model.get('editor.tabSize')).toBe(2);
        expect(model.get('editor.tabSize', 'python')).toBe(8);
        expect(model.get('fixture.greeting')).toBe('Hi');
        expect(model.get('editor')).toEqual({ tabSize: 2, fontSize: 13 });
        expect(model.inspect('fixture.greeting')).toMatchObject({ defaultValue: 'Hello', workspaceValue: 'Hi' });
    });

    test('change detection names changed keys and affectsConfiguration matches sections', () => {
        const next = new ConfigurationModel({ defaults: { 'editor.tabSize': 4 }, user: { 'editor.tabSize': 3 }, workspace: {} });
        const changed = next.changedKeys(new ConfigurationModel({ defaults: { 'editor.tabSize': 4 }, user: {}, workspace: {} }));
        expect(changed).toEqual(['editor.tabSize']);
        expect(affects(changed, 'editor')).toBe(true);
        expect(affects(changed, 'editor.tabSize')).toBe(true);
        expect(affects(changed, 'files')).toBe(false);
    });

    test('ignores prototype keys in settings files', () => {
        const hostile = new ConfigurationModel({ defaults: {}, user: { '__proto__.polluted': true }, workspace: {} });
        expect(hostile.get('polluted')).toBeUndefined();
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });
});
