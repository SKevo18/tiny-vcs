import * as monaco from 'monaco-editor';
import { allDocuments, isUntitled } from '@/editor/documents';
import { activeCodeEditor, diffInput, openEditor } from '@/editor/editors';
import { configGet } from '@ext/git/src/api';
import { type Repository, repositoryFor } from '@ext/git/src/repository';
import { Emitter } from '@/lib/emitter';
import { basename, relative } from '@/lib/paths';

export interface FileRef {
    path: string;
    repo: Repository;
    /** Path relative to the repository root, `/`-separated. */
    rel: string;
}

/** Fires when git state or a saved file may have changed blame, the index or history. */
export const gitStateChanged = new Emitter<void>();

export function pathOfModel(model: monaco.editor.ITextModel | null): string | undefined {
    if (!model) return undefined;
    return allDocuments().find((d) => d.model === model)?.path;
}

export function fileRef(path: string | undefined): FileRef | undefined {
    if (!path || isUntitled(path)) return undefined;
    const repo = repositoryFor(path);
    if (!repo) return undefined;
    const rel = relative(repo.root, path);
    return rel ? { path, repo, rel } : undefined;
}

export function editorFileRef(editor: monaco.editor.ICodeEditor): FileRef | undefined {
    return fileRef(pathOfModel(editor.getModel()));
}

/** The file of the active code editor, or of `path` when given. */
export function targetFile(path?: string): FileRef | undefined {
    if (path) return fileRef(path);
    const editor = activeCodeEditor();
    return editor ? editorFileRef(editor) : undefined;
}

const emails = new Map<string, Promise<string | undefined>>();

export function userEmail(root: string): Promise<string | undefined> {
    let email = emails.get(root);
    if (!email) {
        email = configGet(root, 'user.email').then((value) => value?.toLowerCase());
        emails.set(root, email);
    }
    return email;
}

export function forgetUserEmails(): void {
    emails.clear();
}

export function shortSha(hash: string): string {
    return hash.slice(0, 7);
}

/** Opens the change a commit made to one file, its first parent against the commit. */
export function openCommitFileDiff(repo: string, hash: string, rel: string, previousRel = rel, absolute?: string): Promise<void> {
    const short = shortSha(hash);
    return openEditor(
        diffInput(
            `${basename(rel)} (${short}^ vs ${short})`,
            { type: 'git', repo, rev: `${hash}^`, path: previousRel },
            { type: 'git', repo, rev: hash, path: rel },
            { repo, path: absolute, description: `${rel} at ${short}` },
        ),
    );
}

/**
 * Edit that replaces lines `start..end` with `lines`. An `end` of `start - 1` inserts before
 * `start`, and empty `lines` delete the range together with its line break.
 */
export function lineReplaceEdit(model: monaco.editor.ITextModel, start: number, end: number, lines: string[]): monaco.editor.IIdentifiedSingleEditOperation {
    const eol = model.getEOL();
    const count = model.getLineCount();
    const max = (line: number) => model.getLineMaxColumn(line);
    if (end >= start) {
        if (lines.length > 0) return { range: new monaco.Range(start, 1, end, max(end)), text: lines.join(eol) };
        if (end < count) return { range: new monaco.Range(start, 1, end + 1, 1), text: '' };
        if (start > 1) return { range: new monaco.Range(start - 1, max(start - 1), end, max(end)), text: '' };
        return { range: new monaco.Range(1, 1, end, max(end)), text: '' };
    }
    if (lines.length === 0) return { range: new monaco.Range(1, 1, 1, 1), text: '' };
    if (start <= count) return { range: new monaco.Range(start, 1, start, 1), text: lines.join(eol) + eol };
    return { range: new monaco.Range(count, max(count), count, max(count)), text: eol + lines.join(eol) };
}

/** Edit that adds or removes the line break at the end of the text. */
export function finalBreakEdit(model: monaco.editor.ITextModel, eol: boolean): monaco.editor.IIdentifiedSingleEditOperation {
    const last = model.getLineCount();
    const end = model.getLineMaxColumn(last);
    if (eol) return { range: new monaco.Range(last, end, last, end), text: model.getEOL() };
    return { range: new monaco.Range(last - 1, model.getLineMaxColumn(last - 1), last, end), text: '' };
}

export function applyEdits(model: monaco.editor.ITextModel, edits: monaco.editor.IIdentifiedSingleEditOperation[]): void {
    model.pushStackElement();
    model.pushEditOperations(null, edits, () => null);
    model.pushStackElement();
}
