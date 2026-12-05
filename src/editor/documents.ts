import { save as saveDialog } from '@tauri-apps/plugin-dialog';
import * as monaco from 'monaco-editor';
import { type Accessor, createSignal, type Setter } from 'solid-js';
import { bus } from '../lib/bus';
import { type Debounced, debounce } from '../lib/emitter';
import { basename } from '../lib/paths';
import { call, isTauri, on } from '../lib/rpc';
import { setting } from '../lib/settings';
import { notify } from '../workbench/notifications';
import { showInputBox } from '../workbench/quickinput';
import { applyText, formatDocument } from './format';
import { ensureHighlighting } from './highlight';
import { languageForPath } from './languages';

interface FileContent {
    content: string;
    encoding: string;
    bom: boolean;
    binary: boolean;
    size: number;
    mtime: number;
    readonly: boolean;
}

export class BinaryFileError extends Error {
    constructor(path: string) {
        super(`${basename(path)} is a binary file`);
        this.name = 'BinaryFileError';
    }
}

export interface TextDocument {
    /** Absolute path, or `untitled:N` for new files. */
    path: string;
    model: monaco.editor.ITextModel;
    dirty: Accessor<boolean>;
    languageId: Accessor<string>;
    encoding: string;
    bom: boolean;
    readonly: boolean;
    mtime: number;
    refs: number;
    savedVersion: number;
    setDirty: Setter<boolean>;
    setLanguageId: Setter<string>;
    autosave: Debounced<[]>;
}

const documents = new Map<string, TextDocument>();
const opening = new Map<string, Promise<TextDocument>>();
/** Documents whose language was chosen explicitly, by the language picker or an extension. Re-detection leaves them alone. */
const chosenLanguage = new Set<string>();
const [version, setVersion] = createSignal(0);
let untitledCounter = 0;

export function isUntitled(path: string): boolean {
    return path.startsWith('untitled:');
}

export function getDocument(path: string): TextDocument | undefined {
    return documents.get(path);
}

/** Documents with unsaved changes. Reactive. */
export function dirtyDocuments(): TextDocument[] {
    version();
    return [...documents.values()].filter((d) => d.dirty());
}

export function allDocuments(): TextDocument[] {
    version();
    return [...documents.values()];
}

function modelUri(path: string): monaco.Uri {
    return isUntitled(path) ? monaco.Uri.from({ scheme: 'untitled', path: path.slice('untitled:'.length) }) : monaco.Uri.file(path);
}

function applyIndentation(model: monaco.editor.ITextModel, languageId: string) {
    const tabSize = setting<number>('editor.tabSize', languageId);
    const insertSpaces = setting<boolean>('editor.insertSpaces', languageId);
    if (setting<boolean>('editor.detectIndentation', languageId)) model.detectIndentation(insertSpaces, tabSize);
    else model.updateOptions({ tabSize, insertSpaces });
}

function track(doc: TextDocument) {
    doc.model.onDidChangeContent(() => {
        const dirty = doc.model.getAlternativeVersionId() !== doc.savedVersion;
        if (dirty !== doc.dirty()) {
            doc.setDirty(dirty);
            setVersion((v) => v + 1);
        }
        if (dirty && !isUntitled(doc.path) && setting<string>('files.autoSave') === 'afterDelay') doc.autosave();
        if (isUntitled(doc.path)) bus.untitledChanged.fire();
    });
    doc.model.onDidChangeLanguage((e) => doc.setLanguageId(e.newLanguage));
}

function createDocument(path: string, content: string, languageId: string, file?: FileContent): TextDocument {
    const model = monaco.editor.createModel(content, languageId, modelUri(path));
    applyIndentation(model, languageId);
    const [dirty, setDirty] = createSignal(false);
    const [lang, setLanguageId] = createSignal(languageId);
    const doc: TextDocument = {
        path,
        model,
        dirty,
        setDirty,
        languageId: lang,
        setLanguageId,
        encoding: file?.encoding ?? 'utf-8',
        bom: file?.bom ?? false,
        readonly: file?.readonly ?? false,
        mtime: file?.mtime ?? 0,
        refs: 0,
        savedVersion: model.getAlternativeVersionId(),
        autosave: debounce(() => {
            if (doc.dirty()) void saveDocument(path, 'auto');
        }, setting<number>('files.autoSaveDelay')),
    };
    track(doc);
    documents.set(path, doc);
    setVersion((v) => v + 1);
    return doc;
}

async function load(path: string): Promise<TextDocument> {
    const file = await call<FileContent>('fs.readFile', { path });
    if (file.binary) throw new BinaryFileError(path);
    const firstLine = file.content.slice(0, file.content.indexOf('\n') >>> 0);
    const languageId = languageForPath(path, firstLine.slice(0, 200));
    await ensureHighlighting(languageId);
    const existing = documents.get(path);
    if (existing) return existing;
    return createDocument(path, file.content, languageId, file);
}

/** Opens (or reuses) the document for `path` and takes a reference to it. */
export async function acquireDocument(path: string): Promise<TextDocument> {
    let doc = documents.get(path);
    if (!doc) {
        let pending = opening.get(path);
        if (!pending) {
            pending = load(path).finally(() => opening.delete(path));
            opening.set(path, pending);
        }
        doc = await pending;
    }
    doc.refs += 1;
    return doc;
}

/** Drops a reference. Clean documents without references are disposed. */
export function releaseDocument(path: string): void {
    const doc = documents.get(path);
    if (!doc) return;
    doc.refs = Math.max(0, doc.refs - 1);
    if (doc.refs === 0 && !doc.dirty()) {
        doc.autosave.cancel();
        doc.model.dispose();
        documents.delete(path);
        chosenLanguage.delete(path);
        setVersion((v) => v + 1);
    }
}

export function createUntitledDocument(languageId = 'plaintext', content = ''): TextDocument {
    untitledCounter += 1;
    const doc = createDocument(`untitled:Untitled-${untitledCounter}`, content, languageId);
    if (content) {
        doc.savedVersion = -1;
        doc.setDirty(true);
    }
    return doc;
}

/**
 * Recreates an untitled document from a backup, for hot exit. A backup whose name is already taken,
 * like two windows' Untitled-1, gets the next free name instead of being dropped.
 */
export function restoreUntitledDocument(path: string, languageId: string, content: string): TextDocument {
    if (documents.has(path)) return createUntitledDocument(languageId, content);
    untitledCounter = Math.max(untitledCounter, Number(path.slice('untitled:Untitled-'.length)) || 0);
    const doc = createDocument(path, content, languageId);
    doc.savedVersion = -1;
    doc.setDirty(true);
    return doc;
}

/** Changes the language of a document (the language mode picker). */
export async function setDocumentLanguage(doc: TextDocument, languageId: string): Promise<void> {
    chosenLanguage.add(doc.path);
    await ensureHighlighting(languageId);
    monaco.editor.setModelLanguage(doc.model, languageId);
    applyIndentation(doc.model, languageId);
}

/** Detects the language of open files again after file associations changed, except where one was chosen. */
export async function redetectLanguages(): Promise<void> {
    for (const doc of [...documents.values()]) {
        if (isUntitled(doc.path) || chosenLanguage.has(doc.path) || doc.model.isDisposed()) continue;
        const languageId = languageForPath(doc.path, doc.model.getLineContent(1).slice(0, 200));
        if (languageId === doc.languageId()) continue;
        await ensureHighlighting(languageId);
        if (doc.model.isDisposed()) continue;
        monaco.editor.setModelLanguage(doc.model, languageId);
        applyIndentation(doc.model, languageId);
    }
}

function applySaveParticipants(doc: TextDocument) {
    const lang = doc.languageId();
    let text = doc.model.getValue();
    const original = text;
    const eol = doc.model.getEOL();
    if (setting<boolean>('files.trimTrailingWhitespace', lang)) text = text.replaceAll(/[ \t]+(?=\r?\n|$)/g, '');
    if (setting<boolean>('files.trimFinalNewlines', lang)) text = text.replace(/(\r?\n)+$/, eol);
    if (setting<boolean>('files.insertFinalNewline', lang) && text.length > 0 && !text.endsWith('\n')) text += eol;
    if (text !== original) applyText(doc.model, text);
}

const saving = new Map<string, Promise<void>>();

/**
 * Writes a document to disk. Explicit saves also format (`editor.formatOnSave`) and run the
 * whitespace save rules. Auto saves after a delay skip formatting, like VS Code.
 */
export async function saveDocument(path: string, reason: 'explicit' | 'auto' = 'explicit'): Promise<boolean> {
    const doc = documents.get(path);
    if (!doc || isUntitled(path)) return false;
    const inFlight = saving.get(path);
    if (inFlight) await inFlight;
    const run = (async () => {
        doc.autosave.cancel();
        if (reason === 'explicit') {
            applySaveParticipants(doc);
            if (setting<boolean>('editor.formatOnSave', doc.languageId())) await formatDocument(doc.model, path, true);
        }
        const content = doc.model.getValue();
        const versionAtSave = doc.model.getAlternativeVersionId();
        const stat = await call<{ mtime: number } | null>('fs.writeFile', { path, content, encoding: doc.encoding, bom: doc.bom });
        doc.mtime = stat?.mtime ?? doc.mtime;
        doc.savedVersion = versionAtSave;
        const dirty = doc.model.getAlternativeVersionId() !== versionAtSave;
        doc.setDirty(dirty);
        setVersion((v) => v + 1);
        bus.fileSaved.fire({ path, content });
        if (setting<boolean>('localHistory.enabled')) {
            call('history.add', { path, content, source: reason }).catch((err: unknown) => console.warn('local history failed', err));
        }
    })();
    saving.set(path, run);
    try {
        await run;
        return true;
    } catch (err) {
        notify.error(`Failed to save '${basename(path)}': ${err instanceof Error ? err.message : String(err)}`);
        return false;
    } finally {
        saving.delete(path);
    }
}

/** Saves an untitled or existing document under a new path. */
export async function saveDocumentAs(doc: TextDocument, target: string): Promise<TextDocument> {
    await call('fs.writeFile', { path: target, content: doc.model.getValue(), encoding: doc.encoding, bom: doc.bom });
    const saved = await acquireDocument(target);
    bus.fileSaved.fire({ path: target, content: saved.model.getValue() });
    return saved;
}

export async function saveAllDocuments(): Promise<void> {
    await Promise.all(dirtyDocuments().map((d) => saveDocument(d.path)));
}

/** Asks where to save a file. Resolves undefined when the user cancels. */
export async function pickSavePath(defaultPath?: string): Promise<string | undefined> {
    if (isTauri) return (await saveDialog({ defaultPath })) ?? undefined;
    return showInputBox({ prompt: 'Save as', value: defaultPath ?? '' });
}

/**
 * Saves a document, asking for a path first when it is untitled. Resolves false when the user
 * cancels or the write fails, so callers like the close prompt keep the window open.
 */
export async function saveWithPrompt(path: string, defaultDir?: string): Promise<boolean> {
    const doc = documents.get(path);
    if (!doc) return false;
    if (!isUntitled(path)) return saveDocument(path);
    const target = await pickSavePath(defaultDir);
    if (!target) return false;
    try {
        await saveDocumentAs(doc, target);
    } catch (err) {
        notify.error(`Failed to save '${basename(target)}': ${err instanceof Error ? err.message : String(err)}`);
        return false;
    }
    doc.setDirty(false);
    return true;
}

/** Discards unsaved changes by reloading from disk. */
export async function revertDocument(path: string): Promise<void> {
    const doc = documents.get(path);
    if (!doc) return;
    if (isUntitled(path)) {
        doc.model.setValue('');
    } else {
        const file = await call<FileContent>('fs.readFile', { path });
        applyText(doc.model, file.content);
        doc.mtime = file.mtime;
    }
    doc.savedVersion = doc.model.getAlternativeVersionId();
    doc.setDirty(false);
    setVersion((v) => v + 1);
}

async function reloadFromDisk(doc: TextDocument) {
    try {
        const file = await call<FileContent>('fs.readFile', { path: doc.path });
        if (doc.dirty() || file.binary || file.content === doc.model.getValue()) return;
        applyText(doc.model, file.content);
        doc.mtime = file.mtime;
        doc.savedVersion = doc.model.getAlternativeVersionId();
        doc.setDirty(false);
        setVersion((v) => v + 1);
    } catch (err) {
        // The file was deleted or renamed outside the editor. The open document keeps its content.
        console.debug(`not reloading ${doc.path}`, err);
    }
}

on<{ changes: { path: string; kind: string }[]; overflow: boolean }>('fs.changed', ({ changes, overflow }) => {
    if (overflow) {
        for (const doc of documents.values()) if (!isUntitled(doc.path)) void reloadFromDisk(doc);
        return;
    }
    for (const change of changes) {
        const doc = documents.get(change.path);
        if (doc && change.kind !== 'remove') void reloadFromDisk(doc);
    }
});

/** Saves dirty documents when the window loses focus, for `files.autoSave: onWindowChange` and `onFocusChange`. */
export function installAutoSaveOnBlur(): void {
    window.addEventListener('blur', () => {
        const mode = setting<string>('files.autoSave');
        if (mode === 'onWindowChange' || mode === 'onFocusChange') void saveAllDocuments();
    });
}
