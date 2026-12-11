import * as monaco from 'monaco-editor';
import { createEffect, createRoot, createSignal } from 'solid-js';
import { type Blame, type BlameCommit, blame, git } from '@ext/git/src/api';
import { executeCommand } from '@/lib/commands';
import { debounce, type Disposer } from '@/lib/emitter';
import { fromNow } from '@/lib/format';
import { setting } from '@/lib/settings';
import { type BlameHoverData, blameHoverController } from './blameHover';
import { editorFileRef, type FileRef, gitStateChanged, shortSha, userEmail } from './shared';

interface CachedBlame {
    version: number;
    generation: number;
    result: Promise<Blame | undefined>;
}

const cache = new WeakMap<monaco.editor.ITextModel, CachedBlame>();
const messages = new Map<string, Promise<string>>();
let generation = 0;

export function invalidateBlame(): void {
    generation += 1;
}

/** Blame of the editor text, cached per model version so unsaved edits keep line numbers right. */
export function blameFor(model: monaco.editor.ITextModel, ref: FileRef): Promise<Blame | undefined> {
    const version = model.getVersionId();
    const hit = cache.get(model);
    if (hit && hit.version === version && hit.generation === generation) return hit.result;
    const result = blame(ref.repo.root, ref.rel, model.getValue()).catch((err: unknown) => {
        // Untracked files and repositories without commits have no blame. The editor just shows none.
        console.debug('blame unavailable', err);
        return undefined;
    });
    cache.set(model, { version, generation, result });
    return result;
}

export function commitAt(result: Blame | undefined, line: number): BlameCommit | undefined {
    const index = result?.lines[line - 1];
    return index === undefined ? undefined : result?.commits[index];
}

function commitMessage(repo: string, hash: string): Promise<string> {
    let message = messages.get(hash);
    if (!message) {
        message = git(repo, ['show', '-s', '--format=%B', hash]).then(
            (text) => text.trim(),
            () => '',
        );
        messages.set(hash, message);
    }
    return message;
}

export async function isYou(ref: FileRef, commit: BlameCommit): Promise<boolean> {
    return commit.uncommitted || (await userEmail(ref.repo.root)) === commit.email.toLowerCase();
}

export function blameLabel(commit: BlameCommit, you: boolean): string {
    if (commit.uncommitted) return 'You, Uncommitted changes';
    return `${you ? 'You' : commit.author}, ${fromNow(commit.time)} \u2022 ${commit.summary}`;
}

/**
 * Space between the line's text and the inline blame. It is injected text of its own, so Monaco measures it
 * and the cursor at the end of the line stays right after the last character, which a CSS margin breaks.
 * Only the label carries `gitlens-inline-blame`, so hovering the gap shows nothing.
 */
const INLINE_GAP = '\u00a0'.repeat(4);

/** Shows `Author, 3 days ago • Summary` after the cursor line, like GitLens current line blame. */
export function inlineBlameContribution(editor: monaco.editor.ICodeEditor): Disposer {
    const decorations = editor.createDecorationsCollection();
    let token = 0;
    let shownLine = 0;
    let editing = false;
    let hover: { line: number; data: BlameHoverData } | undefined;
    const clear = () => {
        token += 1;
        shownLine = 0;
        hover = undefined;
        decorations.clear();
    };
    const run = async () => {
        editing = false;
        const current = ++token;
        const model = editor.getModel();
        const selections = editor.getSelections() ?? [];
        const ref = editorFileRef(editor);
        if (!setting<boolean>('git.inlineBlame.enabled') || !model || !ref || selections.length !== 1) return clear();
        const line = selections[0].positionLineNumber;
        const commit = commitAt(await blameFor(model, ref), line);
        if (current !== token || editor.getModel() !== model) return;
        if (!commit) return clear();
        const you = await isYou(ref, commit);
        if (current !== token || editor.getModel() !== model || line > model.getLineCount()) return;
        const column = model.getLineMaxColumn(line);
        shownLine = line;
        hover = { line, data: { ref, commit, you, message: () => commitMessage(ref.repo.root, commit.hash) } };
        const range = new monaco.Range(line, column, line, column);
        const after = (content: string, inlineClassName: string) => ({ content, inlineClassName, cursorStops: monaco.editor.InjectedTextCursorStops.None });
        decorations.set([
            { range, options: { showIfCollapsed: true, after: after(INLINE_GAP, 'gitlens-inline-blame-gap') } },
            { range, options: { showIfCollapsed: true, after: after(blameLabel(commit, you), 'gitlens-inline-blame') } },
        ]);
    };
    const disposeHover = blameHoverController(editor, () => hover);
    const soon = debounce(() => void run(), 150);
    const afterEdit = debounce(() => void run(), 600);
    const subscriptions = [
        editor.onDidChangeCursorPosition((e) => {
            if (editing) return;
            if (e.position.lineNumber !== shownLine) clear();
            soon();
        }),
        editor.onDidChangeModelContent(() => {
            editing = true;
            clear();
            soon.cancel();
            afterEdit();
        }),
        editor.onDidChangeModel(() => {
            clear();
            soon();
        }),
    ];
    const offGit = gitStateChanged.on(() => soon());
    return () => {
        offGit();
        disposeHover();
        soon.cancel();
        afterEdit.cancel();
        for (const s of subscriptions) s.dispose();
        decorations.clear();
    };
}

const [gutterVisible, setGutterVisible] = createRoot(() => createSignal(false));
export { gutterVisible };

export function toggleBlameGutter(): void {
    setGutterVisible(!gutterVisible());
}

const DAY = 24 * 3600;
const HEAT_LIMITS = [DAY, 7 * DAY, 30 * DAY, 90 * DAY, 180 * DAY, 365 * DAY, 2 * 365 * DAY];

function heatClass(commit: BlameCommit, now: number): string {
    if (commit.uncommitted) return 'gitlens-heat-new';
    const age = now - commit.time;
    const bucket = HEAT_LIMITS.findIndex((limit) => age < limit);
    return `gitlens-heat-${bucket === -1 ? HEAT_LIMITS.length : bucket}`;
}

const GUTTER_AUTHOR_WIDTH = 16;

function gutterText(commit: BlameCommit, you: boolean): string {
    if (commit.uncommitted) return 'You  Uncommitted';
    const name = you ? 'You' : commit.author;
    const author = name.length > GUTTER_AUTHOR_WIDTH ? `${name.slice(0, GUTTER_AUTHOR_WIDTH - 1)}\u2026` : name.padEnd(GUTTER_AUTHOR_WIDTH);
    return `${author} ${fromNow(commit.time)}`;
}

/** One `before` decoration per line. The first line of each blame chunk shows author and date. */
async function gutterDecorations(model: monaco.editor.ITextModel, ref: FileRef, result: Blame): Promise<monaco.editor.IModelDeltaDecoration[]> {
    const email = await userEmail(ref.repo.root);
    const now = Date.now() / 1000;
    const out: monaco.editor.IModelDeltaDecoration[] = [];
    const lineCount = Math.min(result.lines.length, model.getLineCount());
    for (let line = 1; line <= lineCount; line += 1) {
        const commit = result.commits[result.lines[line - 1]];
        if (!commit) continue;
        const first = line === 1 || result.lines[line - 2] !== result.lines[line - 1];
        const you = commit.uncommitted || commit.email.toLowerCase() === email;
        out.push({
            range: new monaco.Range(line, 1, line, 1),
            options: {
                showIfCollapsed: true,
                before: {
                    content: first ? gutterText(commit, you) : '\u00a0',
                    inlineClassName: `gitlens-blame-gutter ${heatClass(commit, now)}${first ? ' first' : ''}`,
                    cursorStops: monaco.editor.InjectedTextCursorStops.None,
                },
                hoverMessage: first ? { value: `${blameLabel(commit, you)}\n\nClick to open commit ${shortSha(commit.hash)}` } : undefined,
            },
        });
    }
    return out;
}

/** Blame annotations in a column before the text of every line, toggled with `git.toggleBlame`. */
export function blameGutterContribution(editor: monaco.editor.ICodeEditor): Disposer {
    const decorations = editor.createDecorationsCollection();
    let token = 0;
    const run = async () => {
        const current = ++token;
        const model = editor.getModel();
        const ref = editorFileRef(editor);
        if (!gutterVisible() || !model || !ref) return decorations.clear();
        const result = await blameFor(model, ref);
        const next = result ? await gutterDecorations(model, ref, result) : [];
        if (current === token && editor.getModel() === model) decorations.set(next);
    };
    const update = debounce(() => void run(), 600);
    const dispose = createRoot((disposeRoot) => {
        createEffect(() => {
            gutterVisible();
            void run();
        });
        return disposeRoot;
    });
    const subscriptions = [
        editor.onDidChangeModel(() => void run()),
        editor.onDidChangeModelContent(() => {
            if (gutterVisible()) update();
        }),
        editor.onMouseDown((e) => {
            if (!e.target.element?.classList.contains('gitlens-blame-gutter') || !e.target.position) return;
            const model = editor.getModel();
            const ref = editorFileRef(editor);
            if (!model || !ref) return;
            const line = e.target.position.lineNumber;
            void blameFor(model, ref).then((result) => {
                const commit = commitAt(result, line);
                if (commit && !commit.uncommitted) void executeCommand('git.showCommit', ref.repo.root, commit.hash);
            });
        }),
    ];
    const offGit = gitStateChanged.on(() => {
        if (gutterVisible()) void run();
    });
    return () => {
        offGit();
        update.cancel();
        dispose();
        for (const s of subscriptions) s.dispose();
        decorations.clear();
    };
}
