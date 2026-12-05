import { describe, expect, test } from 'bun:test';
import { evaluateWhen, setContext } from './context';
import { chordFromEvent, chordLabel, chordsFromEvent, keybindingFor, parseChord, parseKeybindingsJson, registerDefaultKeybindings, setUserKeybindings } from './keybindings';

function keyEvent(init: Partial<KeyboardEvent>): KeyboardEvent {
    return { key: '', code: '', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...init } as KeyboardEvent;
}

describe('parseChord', () => {
    test('normalizes modifier order and aliases', () => {
        expect(parseChord('shift+cmd+P')).toBe('shift+meta+p');
        expect(parseChord('option+ctrl+esc')).toBe('ctrl+alt+escape');
    });

    test('understands scan code keys like the user keybinding alt+[Period]', () => {
        expect(parseChord('alt+[Period]')).toBe('alt+.');
        expect(parseChord('ctrl+[KeyA]')).toBe('ctrl+[keya]');
    });

    test('rejects modifier-only bindings', () => {
        expect(parseChord('ctrl+cmd')).toBeUndefined();
    });

    test('matches letters by the keyboard layout and other keys by position', () => {
        expect(chordFromEvent(keyEvent({ key: 'π', code: 'KeyP', altKey: true }))).toBe('alt+p');
        expect(chordFromEvent(keyEvent({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeUndefined();
        expect(chordFromEvent(keyEvent({ key: 'Enter', code: 'Enter', shiftKey: true }))).toBe('shift+enter');
        expect(chordFromEvent(keyEvent({ key: '+', code: 'Digit1', metaKey: true }))).toBe('meta+1');
    });

    test('on a QWERTZ keyboard the key labelled Z is cmd+z, and [KeyY] still names its position', () => {
        expect(chordsFromEvent(keyEvent({ key: 'z', code: 'KeyY', metaKey: true }))).toEqual(['meta+z', 'meta+[keyy]']);
        expect(chordsFromEvent(keyEvent({ key: 'Z', code: 'KeyY', metaKey: true, shiftKey: true }))[0]).toBe('shift+meta+z');
        expect(chordLabel('meta+[keyy]')).toMatch(/Y$/);
    });
});

describe('parseKeybindingsJson', () => {
    test('reads VS Code keybindings.json with comments and removals', () => {
        const rules = parseKeybindingsJson(`// comment
[
    { "key": "cmd+y", "command": "editor.action.formatDocument" },
    { "key": "shift+alt+f", "command": "-editor.action.formatDocument", },
    { "nonsense": true },
]`);
        expect(rules.map((r) => r.command)).toEqual(['editor.action.formatDocument', '-editor.action.formatDocument']);
    });
});

describe('keybindingFor', () => {
    test('labels a command with its primary default key and prefers the user binding', () => {
        setUserKeybindings([]);
        expect(keybindingFor('workbench.action.showCommands')).toBe(chordLabel(parseChord('mod+shift+p') ?? ''));
        setUserKeybindings([{ key: 'ctrl+alt+p', command: 'workbench.action.showCommands' }]);
        expect(keybindingFor('workbench.action.showCommands')).toBe(chordLabel('ctrl+alt+p'));
        setUserKeybindings([]);
    });
});

describe('registerDefaultKeybindings', () => {
    test('a disposed registration loses its keys while other registrations keep theirs', () => {
        const removed = registerDefaultKeybindings([{ key: 'ctrl+alt+shift+f9', command: 'test.removed' }]);
        const kept = registerDefaultKeybindings([{ key: 'ctrl+alt+shift+f10', command: 'test.kept' }]);
        expect(keybindingFor('test.removed')).toBe(chordLabel(parseChord('ctrl+alt+shift+f9') ?? ''));
        removed();
        expect(keybindingFor('test.removed')).toBeUndefined();
        expect(keybindingFor('test.kept')).toBe(chordLabel(parseChord('ctrl+alt+shift+f10') ?? ''));
        kept();
    });
});

describe('evaluateWhen', () => {
    test('supports negation, comparison, regex and precedence', () => {
        setContext('editorTextFocus', true);
        setContext('editorLangId', 'go');
        setContext('resourceFilename', 'main_test.go');
        expect(evaluateWhen('editorTextFocus && !terminalFocus')).toBe(true);
        expect(evaluateWhen("editorLangId == 'go' && resourceFilename =~ /_test\\.go$/")).toBe(true);
        expect(evaluateWhen('terminalFocus || editorLangId != go')).toBe(false);
        expect(evaluateWhen('!(terminalFocus || inputFocus) && editorTextFocus')).toBe(true);
        expect(evaluateWhen(undefined)).toBe(true);
    });
});
