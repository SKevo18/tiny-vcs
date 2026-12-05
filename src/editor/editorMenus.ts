import * as monaco from 'monaco-editor';
import { MenuId, MenuRegistry } from 'monaco-editor/platform/actions/common/actions.js';
import { ContextKeyExpr } from 'monaco-editor/platform/contextkey/common/contextkey.js';
import { copyToClipboard } from '../lib/clipboard';
import { executeCommand, registerCommands } from '../lib/commands';
import { type Disposer, DisposerBag } from '../lib/emitter';
import { menuItems, registerMenuItems, resourceContext } from '../lib/menus';
import { relative } from '../lib/paths';
import { showContextMenu } from '../workbench/contextmenu';
import { workspaceRoot } from '../workspace';
import { registerEditorContribution } from './contributions';
import { allDocuments, isUntitled } from './documents';
import { activeCodeEditor } from './editors';
import { type LineRange, pathWithRange, selectionRange } from './lineRange';

/** VS Code's menu of the line numbers, whose commands get `{ lineNumber, uri }`. */
export const LINE_NUMBER_MENU = 'editor/lineNumber/context';

export interface EditorCopyAsItem {
    command: string;
    title: string;
    /** Items are grouped by name and sorted by `order` inside a group. */
    group: string;
    order?: number;
    /** A `when` clause over Monaco's context keys, which name the language `editorLangId`. */
    when?: string;
}

/** Adds a command to the editor context menu's Copy As submenu. Monaco runs it with the editor's model URI. */
export function registerEditorCopyAs(item: EditorCopyAsItem): Disposer {
    const id = `tiny-vsc.copyAs.${item.command}`;
    const command = monaco.editor.registerCommand(id, (_accessor, uri: unknown) => void executeCommand(item.command, uri));
    const entry = MenuRegistry.appendMenuItem(MenuId.EditorContextCopy, { command: { id, title: item.title }, group: item.group, order: item.order, when: ContextKeyExpr.deserialize(item.when) });
    return () => {
        entry.dispose();
        command.dispose();
    };
}

/** What an editor command acts on, like Copy As from the editor or the line numbers. */
export interface EditorTarget {
    editor: monaco.editor.ICodeEditor;
    model: monaco.editor.ITextModel;
    /** Path of the file, undefined for documents without one. */
    path: string | undefined;
    /** The selection, or the clicked line when the line numbers menu ran the command outside the selection. */
    range: LineRange;
}

interface LineNumberArg {
    lineNumber: number;
    uri: monaco.Uri;
}

function isLineNumberArg(arg: unknown): arg is LineNumberArg {
    return typeof arg === 'object' && arg !== null && 'lineNumber' in arg && typeof arg.lineNumber === 'number' && 'uri' in arg && monaco.Uri.isUri(arg.uri);
}

function editorFor(uri: monaco.Uri | undefined): monaco.editor.ICodeEditor | undefined {
    if (!uri) return activeCodeEditor();
    const showing = monaco.editor.getEditors().filter((e) => e.getModel()?.uri.toString() === uri.toString());
    return showing.find((e) => e.hasWidgetFocus()) ?? showing.find((e) => e === activeCodeEditor()) ?? showing[0];
}

/**
 * The editor and range a command argument names: `{ lineNumber, uri }` from the line numbers menu, the model URI
 * from the editor context menu, or nothing for the active editor.
 */
export function editorTarget(arg?: unknown): EditorTarget | undefined {
    const line = isLineNumberArg(arg) ? arg : undefined;
    const editor = editorFor(line?.uri ?? (monaco.Uri.isUri(arg) ? arg : undefined));
    const model = editor?.getModel();
    if (!editor || !model) return undefined;
    const selection = editor.getSelection();
    const selected = selection ? selectionRange(selection, (n) => model.getLineMaxColumn(n)) : { startLine: 1, endLine: 1 };
    const insideSelection = line && selection && !selection.isEmpty() && selected.startLine <= line.lineNumber && line.lineNumber <= selected.endLine;
    const range = line && !insideSelection ? { startLine: line.lineNumber, endLine: line.lineNumber } : selected;
    return { editor, model, path: allDocuments().find((d) => d.model === model)?.path, range };
}

/** Shows `editor/lineNumber/context` when the line numbers are right-clicked. Monaco itself shows no menu there. */
function lineNumberMenu(editor: monaco.editor.ICodeEditor): Disposer {
    const listener = editor.onContextMenu((e) => {
        const model = editor.getModel();
        const lineNumber = e.target.position?.lineNumber;
        if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS || !model || !lineNumber) return;
        const path = allDocuments().find((d) => d.model === model)?.path;
        const items = menuItems(LINE_NUMBER_MENU, path ? resourceContext(path, false) : {}, [{ lineNumber, uri: model.uri }]);
        if (items.length > 0) showContextMenu(e.event.browserEvent, items);
    });
    return () => listener.dispose();
}

function copyRelativePathWithRange(arg?: unknown): void {
    const target = editorTarget(arg);
    if (!target?.path || isUntitled(target.path)) return;
    const root = workspaceRoot();
    void copyToClipboard(pathWithRange((root && relative(root, target.path)) || target.path, target.range));
}

/** The line numbers menu and the Copy Relative Path with Range command, in both editor menus. */
export function registerEditorMenus(): Disposer {
    const bag = new DisposerBag();
    const command = 'copyRelativeFilePathWithRange';
    bag.add(registerCommands([{ id: command, title: 'Copy Relative Path with Range', category: 'File', run: copyRelativePathWithRange }]));
    bag.add(registerEditorContribution(lineNumberMenu));
    bag.add(registerEditorCopyAs({ command, title: 'Copy Relative Path with Range', group: '3_path' }));
    bag.add(registerMenuItems(LINE_NUMBER_MENU, [{ command, group: '3_path@1' }]));
    return bag.dispose;
}
