import * as monaco from 'monaco-editor';
import { createEffect, createRoot, createSignal } from 'solid-js';
import { pathFromUri } from '../../lib/paths';

/** Zero-based lines a statement spans, and whether a test ran it. */
export interface CoverageLine {
    line: number;
    endLine: number;
    covered: boolean;
}

export interface FileCoverageEntry {
    /** The run that reported it. A new run replaces the coverage of older ones. */
    run: string;
    uri: string;
    covered: number;
    total: number;
    /** Loads the line details, when the run profile can. */
    load?: () => Promise<CoverageLine[]>;
}

interface Entry extends FileCoverageEntry {
    path: string;
    lines?: Promise<CoverageLine[]>;
}

const [files, setFiles] = createSignal<ReadonlyMap<string, Entry>>(new Map());
const collections = new WeakMap<monaco.editor.ICodeEditor, monaco.editor.IEditorDecorationsCollection>();

/** Covered files of the last run, sorted by path. Reactive. */
export function coverageFiles(): Entry[] {
    return [...files().values()].toSorted((a, b) => a.path.localeCompare(b.path));
}

export function addFileCoverage(entry: FileCoverageEntry): void {
    setFiles((map) => {
        const next = new Map([...map].filter(([, e]) => e.run === entry.run));
        next.set(entry.uri, { ...entry, path: entry.uri.startsWith('file:') ? pathFromUri(entry.uri) : entry.uri });
        return next;
    });
}

export function clearCoverage(): void {
    setFiles(new Map());
}

async function decorate(editor: monaco.editor.ICodeEditor): Promise<void> {
    const model = editor.getModel();
    const collection = collections.get(editor) ?? editor.createDecorationsCollection();
    collections.set(editor, collection);
    const entry = model ? files().get(model.uri.toString()) : undefined;
    if (!entry?.load) {
        collection.clear();
        return;
    }
    entry.lines ??= entry.load();
    const lines = await entry.lines;
    if (editor.getModel() !== model) return;
    collection.set(
        lines.map((l) => ({
            range: new monaco.Range(l.line + 1, 1, l.endLine + 1, 1),
            options: { isWholeLine: true, linesDecorationsClassName: l.covered ? 'coverage-covered' : 'coverage-missed' },
        })),
    );
}

const decorateLogged = (editor: monaco.editor.ICodeEditor) =>
    decorate(editor).catch((err: unknown) => {
        // Missing line details only leave the gutter plain, the percentages still show.
        console.warn('cannot load coverage details', err);
    });

let installed = false;

/** Marks covered and missed lines in the gutter of every editor showing a covered file. Runs once. */
export function installCoverageGutter(): void {
    if (installed) return;
    installed = true;
    const watch = (editor: monaco.editor.ICodeEditor) => {
        editor.onDidChangeModel(() => void decorateLogged(editor));
        void decorateLogged(editor);
    };
    for (const editor of monaco.editor.getEditors()) watch(editor);
    monaco.editor.onDidCreateEditor(watch);
    createRoot(() =>
        createEffect(() => {
            files();
            for (const editor of monaco.editor.getEditors()) void decorateLogged(editor);
        }),
    );
}
