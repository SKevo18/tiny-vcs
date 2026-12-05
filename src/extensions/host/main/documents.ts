import * as monaco from 'monaco-editor';
import { createEffect, createRoot } from 'solid-js';
import { registerEditorContribution } from '../../../editor/contributions';
import { acquireDocument, createUntitledDocument, getDocument, saveAllDocuments, saveDocument, setDocumentLanguage } from '../../../editor/documents';
import { activeCodeEditor, activeInput, openUri } from '../../../editor/editors';
import { isVirtualScheme, registerVirtualScheme, resolveVirtualModel } from '../../../editor/virtualDocuments';
import { bus } from '../../../lib/bus';
import { debounce } from '../../../lib/emitter';
import type { ContentChangeDto, DocumentDto, EditorDto, EditorsDto, RangeDto, SelectionDto, TextEditDto } from '../dto';
import type { HostConnection } from './connection';
import { installContentProviders } from './content-providers';
import { liveConnections } from './hosts';
import { gitDocumentModel } from './git-api';

const MAX_SYNC_LENGTH = 50 * 1024 * 1024;

export function syncable(model: monaco.editor.ITextModel): boolean {
    return (model.uri.scheme === 'file' || model.uri.scheme === 'untitled' || isVirtualScheme(model.uri.scheme)) && model.getValueLength() < MAX_SYNC_LENGTH && !model.isDisposed();
}

export function documentPath(model: monaco.editor.ITextModel): string {
    return model.uri.scheme === 'untitled' ? `untitled:${model.uri.path}` : model.uri.fsPath;
}

function isDirty(model: monaco.editor.ITextModel): boolean {
    const doc = getDocument(documentPath(model));
    return doc ? model.getAlternativeVersionId() !== doc.savedVersion : false;
}

export function toRangeDto(range: monaco.IRange): RangeDto {
    return { start: { line: range.startLineNumber - 1, character: range.startColumn - 1 }, end: { line: range.endLineNumber - 1, character: range.endColumn - 1 } };
}

export function toMonacoRange(range: RangeDto): monaco.Range {
    return new monaco.Range(range.start.line + 1, range.start.character + 1, range.end.line + 1, range.end.character + 1);
}

function documentDto(model: monaco.editor.ITextModel): DocumentDto {
    return { uri: model.uri.toString(), languageId: model.getLanguageId(), version: model.getVersionId(), text: model.getValue(), eol: model.getEOL() === '\r\n' ? '\r\n' : '\n', isDirty: isDirty(model) };
}

function broadcast(method: string, ...params: unknown[]) {
    for (const connection of liveConnections()) connection.rpc.notify(method, ...params);
}

const tracked = new Set<monaco.editor.ITextModel>();

function track(model: monaco.editor.ITextModel) {
    if (tracked.has(model) || !syncable(model)) return;
    tracked.add(model);
    broadcast('$docOpen', documentDto(model));
    const uri = model.uri.toString();
    model.onDidChangeContent((event) => {
        const changes: ContentChangeDto[] = event.changes.map((c) => ({ range: toRangeDto(c.range), rangeOffset: c.rangeOffset, rangeLength: c.rangeLength, text: c.text }));
        broadcast('$docChange', uri, changes, event.versionId, isDirty(model), event.isUndoing ? 'undo' : event.isRedoing ? 'redo' : undefined);
    });
    model.onDidChangeLanguage((event) => broadcast('$docLanguage', uri, event.newLanguage));
    model.onWillDispose(() => {
        tracked.delete(model);
        broadcast('$docClose', uri);
    });
}

/** Sends every open document to a host that just started. */
export function sendOpenDocuments(connection: HostConnection): void {
    for (const model of tracked) if (!model.isDisposed()) connection.rpc.notify('$docOpen', documentDto(model));
    connection.rpc.notify('$acceptEditors', editorsState());
}

const editors = new Set<monaco.editor.ICodeEditor>();

function editorId(editor: monaco.editor.ICodeEditor, model: monaco.editor.ITextModel): string {
    return `${editor.getId()}:${model.uri.toString()}`;
}

function selectionDto(selection: monaco.Selection): SelectionDto {
    return { anchor: { line: selection.selectionStartLineNumber - 1, character: selection.selectionStartColumn - 1 }, active: { line: selection.positionLineNumber - 1, character: selection.positionColumn - 1 } };
}

function editorDto(editor: monaco.editor.ICodeEditor, index: number): EditorDto | undefined {
    const model = editor.getModel();
    if (!model || !tracked.has(model)) return undefined;
    const options = model.getOptions();
    return {
        id: editorId(editor, model),
        uri: model.uri.toString(),
        selections: (editor.getSelections() ?? []).map(selectionDto),
        visibleRanges: editor.getVisibleRanges().map(toRangeDto),
        tabSize: options.tabSize,
        insertSpaces: options.insertSpaces,
        viewColumn: index + 1,
    };
}

function editorsState(): EditorsDto {
    const list = [...editors].filter((e) => e.getContainerDomNode().isConnected);
    const dtos = list.flatMap((editor, index) => editorDto(editor, index) ?? []);
    const active = activeCodeEditor();
    const activeModel = active?.getModel();
    return { active: active && activeModel ? editorId(active, activeModel) : undefined, editors: dtos };
}

const pushEditors = debounce(() => broadcast('$acceptEditors', editorsState()), 30);

export function findEditor(id: string): monaco.editor.ICodeEditor | undefined {
    for (const editor of editors) {
        const model = editor.getModel();
        if (model && editorId(editor, model) === id) return editor;
    }
    return undefined;
}

export function editorsShowing(uri: string): monaco.editor.ICodeEditor[] {
    return [...editors].filter((e) => e.getModel()?.uri.toString() === uri);
}

function watchEditor(editor: monaco.editor.ICodeEditor): () => void {
    editors.add(editor);
    pushEditors();
    const subscriptions = [
        editor.onDidChangeModel(() => pushEditors()),
        editor.onDidChangeCursorSelection((event) => {
            const model = editor.getModel();
            if (!model || !tracked.has(model)) return;
            const kind = event.source === 'mouse' ? 2 : event.source === 'keyboard' ? 1 : 3;
            broadcast('$acceptSelection', editorId(editor, model), [event.selection, ...event.secondarySelections].map(selectionDto), kind);
        }),
        editor.onDidScrollChange(() => {
            const model = editor.getModel();
            if (model && tracked.has(model)) broadcast('$acceptVisibleRanges', editorId(editor, model), editor.getVisibleRanges().map(toRangeDto));
        }),
        editor.onDidFocusEditorText(() => pushEditors()),
    ];
    return () => {
        editors.delete(editor);
        for (const subscription of subscriptions) subscription.dispose();
        pushEditors();
    };
}

/** Starts mirroring documents and editors to the hosts. Runs once. */
export function watchDocuments(): void {
    registerVirtualScheme('git', gitDocumentModel);
    for (const model of monaco.editor.getModels()) track(model);
    monaco.editor.onDidCreateModel((model) => queueMicrotask(() => track(model)));
    registerEditorContribution(watchEditor);
    bus.fileSaved.on(({ path }) => {
        const model = monaco.editor.getModel(monaco.Uri.file(path));
        if (model && tracked.has(model)) broadcast('$docSaved', model.uri.toString(), model.getVersionId());
    });
    createRoot(() => createEffect(() => (activeCodeEditor(), pushEditors())));
}

export async function modelFor(uri: string): Promise<monaco.editor.ITextModel> {
    const parsed = monaco.Uri.parse(uri);
    const existing = monaco.editor.getModel(parsed);
    if (existing) return existing;
    if (parsed.scheme !== 'file' && parsed.scheme !== 'untitled') return resolveVirtualModel(parsed);
    const doc = await acquireDocument(parsed.fsPath);
    return doc.model;
}

function installEditing(connection: HostConnection) {
    connection.rpc.handle('$applyEditorEdits', (id: string, version: number, edits: TextEditDto[], eol: '\n' | '\r\n' | undefined, stops: { undoStopBefore: boolean; undoStopAfter: boolean }) => {
        const editor = findEditor(id);
        const model = editor?.getModel();
        if (!editor || !model || model.getVersionId() !== version) return false;
        if (stops.undoStopBefore) editor.pushUndoStop();
        editor.executeEdits('extension', edits.map((e) => ({ range: toMonacoRange(e.range), text: e.newText, forceMoveMarkers: true })));
        if (eol) model.pushEOL(eol === '\n' ? monaco.editor.EndOfLineSequence.LF : monaco.editor.EndOfLineSequence.CRLF);
        if (stops.undoStopAfter) editor.pushUndoStop();
        return true;
    });
    connection.rpc.handle('$insertSnippet', (id: string, snippet: string, ranges: RangeDto[]) => {
        const editor = findEditor(id);
        if (!editor) return false;
        editor.setSelections(ranges.map((r) => monaco.Selection.fromRange(toMonacoRange(r), monaco.SelectionDirection.LTR)));
        const controller = editor.getContribution<monaco.editor.IEditorContribution & { insert(template: string): void }>('snippetController2');
        if (!controller) return false;
        controller.insert(snippet);
        return true;
    });
    connection.rpc.handle('$setSelections', (id: string, selections: SelectionDto[]) => {
        findEditor(id)?.setSelections(selections.map((s) => new monaco.Selection(s.anchor.line + 1, s.anchor.character + 1, s.active.line + 1, s.active.character + 1)));
    });
    connection.rpc.handle('$revealRange', (id: string, range: RangeDto, type: number) => {
        const editor = findEditor(id);
        const target = toMonacoRange(range);
        if (type === 1) editor?.revealRangeInCenter(target);
        else if (type === 2) editor?.revealRangeInCenterIfOutsideViewport(target);
        else if (type === 3) editor?.revealRangeAtTop(target);
        else editor?.revealRange(target);
    });
}

export interface ShowOptions {
    viewColumn?: number;
    preserveFocus?: boolean;
    preview?: boolean;
    selection?: RangeDto;
}

/**
 * Opens a URI like `window.showTextDocument` and waits until its text editor shows it, so the hosts know the
 * new active editor before the call returns. Resolves undefined when the URI opened in another kind of editor, like an image.
 */
export async function showUri(uri: monaco.Uri, options: ShowOptions): Promise<monaco.editor.ICodeEditor | undefined> {
    const range = options.selection;
    const selection = range ? { line: range.start.line + 1, column: range.start.character + 1, endLine: range.end.line + 1, endColumn: range.end.character + 1 } : undefined;
    await openUri(uri, { preview: options.preview, preserveFocus: options.preserveFocus, selection, sideBySide: options.viewColumn === -2 });
    for (let attempt = 0; attempt < 40; attempt++) {
        const kind = activeInput()?.kind;
        if (kind !== 'file' && kind !== 'virtual') return undefined;
        const editor = activeCodeEditor();
        const model = editor?.getModel();
        if (editor && model?.uri.toString() === uri.toString()) {
            track(model);
            broadcast('$acceptEditors', editorsState());
            return editor;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return undefined;
}

async function showTextDocument(uri: string, options: ShowOptions): Promise<string> {
    const editor = await showUri(monaco.Uri.parse(uri), options);
    const model = editor?.getModel();
    if (!editor || !model) throw new Error(`Cannot show ${uri}`);
    return editorId(editor, model);
}

function installDocumentRequests(connection: HostConnection) {
    connection.rpc.handle('$showTextDocument', showTextDocument);
    connection.rpc.handle('$openTextDocument', async (uri: string) => {
        const model = await modelFor(uri);
        track(model);
        return model.uri.toString();
    });
    connection.rpc.handle('$openUntitledDocument', (languageId: string, content: string) => {
        const doc = createUntitledDocument(languageId, content);
        track(doc.model);
        return doc.model.uri.toString();
    });
    connection.rpc.handle('$saveDocument', (uri: string) => {
        const model = monaco.editor.getModel(monaco.Uri.parse(uri));
        return model ? saveDocument(documentPath(model)) : false;
    });
    connection.rpc.handle('$saveAll', async () => {
        await saveAllDocuments();
        return true;
    });
    connection.rpc.handle('$setTextDocumentLanguage', async (uri: string, languageId: string) => {
        const model = monaco.editor.getModel(monaco.Uri.parse(uri));
        const doc = model ? getDocument(documentPath(model)) : undefined;
        if (doc) await setDocumentLanguage(doc, languageId);
    });
}

export function installDocuments(connection: HostConnection): void {
    installEditing(connection);
    installDocumentRequests(connection);
    installContentProviders(connection);
}
