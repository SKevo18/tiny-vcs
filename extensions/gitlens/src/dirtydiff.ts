import * as monaco from 'monaco-editor';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { activeCodeEditor } from '@/editor/editors';
import { applyPatch, gitRaw, show } from '@ext/git/src/api';
import { runGit } from '@ext/git/src/repository';
import { setContext } from '@/lib/context';
import { debounce, type Disposer } from '@/lib/emitter';
import { basename } from '@/lib/paths';
import { setting } from '@/lib/settings';
import { themeColor } from '@/theme/theme';
import { buildPatch, computeHunks, type Hunk, hunkKind, hunkLines, modelLines, splitText, type TextLines } from './hunks';
import { PEEK_HEADER_HEIGHT, PEEK_MAX_LINES, PeekView } from './Peek';
import { editorFileRef, type FileRef, finalBreakEdit, gitStateChanged, lineReplaceEdit } from './shared';

/** Index version of a file. `untracked` means every line is new, undefined means no markers. */
type IndexText = TextLines | 'untracked' | undefined;

const controllers = new Map<monaco.editor.ICodeEditor, DirtyDiff>();

export async function loadIndex(ref: FileRef): Promise<IndexText> {
    const shown = await show(ref.repo.root, '', ref.rel);
    if (shown.exists) return shown.binary ? undefined : splitText(shown.content);
    const ignored = await gitRaw(ref.repo.root, ['check-ignore', '-q', '--', ref.rel]);
    return ignored.code === 0 ? undefined : 'untracked';
}

interface Peek {
    index: number;
    zoneId: string;
    dispose: Disposer;
}

class DirtyDiff {
    readonly editor: monaco.editor.ICodeEditor;
    hunks: Hunk[] = [];
    #decorations: monaco.editor.IEditorDecorationsCollection;
    #index: IndexText;
    #ref: FileRef | undefined;
    #loadToken = 0;
    #peek: Peek | undefined;
    #update = debounce(() => this.update(), 200);

    constructor(editor: monaco.editor.ICodeEditor) {
        this.editor = editor;
        this.#decorations = editor.createDecorationsCollection();
    }

    get ref(): FileRef | undefined {
        return this.#ref;
    }

    get canStage(): boolean {
        return this.#index !== undefined;
    }

    scheduleUpdate(): void {
        this.#update();
    }

    async reload(): Promise<void> {
        const token = ++this.#loadToken;
        const ref = editorFileRef(this.editor);
        let index: IndexText;
        try {
            index = ref && setting<string>('scm.diffDecorations') !== 'none' ? await loadIndex(ref) : undefined;
        } catch (err) {
            // A repository that is locked or mid-operation has no readable index for a moment. The next git change reloads it.
            console.debug('dirty diff index unavailable', err);
            index = undefined;
        }
        if (token !== this.#loadToken) return;
        this.#ref = ref;
        this.#index = index;
        this.update();
    }

    /** Recomputes hunks from the cached index text and the current editor text. */
    update(): void {
        this.#update.cancel();
        const model = this.editor.getModel();
        const index = this.#index;
        if (!model || index === undefined) {
            this.hunks = [];
        } else {
            const current = modelLines(model);
            this.hunks = index === 'untracked' ? (current.lines.length > 0 ? [{ oldStart: 1, oldLines: [], newStart: 1, newLines: current.lines }] : []) : (computeHunks(index, current) ?? []);
        }
        this.#render();
        this.#refreshPeek();
    }

    #render(): void {
        const mode = setting<string>('scm.diffDecorations');
        const gutter = mode === 'all' || mode === 'gutter';
        const overview = mode === 'all' || mode === 'overview';
        const colors = { added: themeColor('editorGutter.addedBackground'), modified: themeColor('editorGutter.modifiedBackground'), deleted: themeColor('editorGutter.deletedBackground') };
        this.#decorations.set(
            this.hunks.map((hunk) => {
                const kind = hunkKind(hunk);
                const [start, end] = hunkLines(hunk);
                const top = kind === 'deleted' && hunk.newStart === 1 ? ' top' : '';
                return {
                    range: new monaco.Range(start, 1, end, 1),
                    options: {
                        isWholeLine: true,
                        linesDecorationsClassName: gutter ? `gitlens-dirty gitlens-dirty-${kind}${top}` : undefined,
                        overviewRuler: overview ? { color: colors[kind], position: monaco.editor.OverviewRulerLane.Left } : undefined,
                        minimap: overview ? { color: colors[kind], position: monaco.editor.MinimapPosition.Gutter } : undefined,
                    },
                };
            }),
        );
    }

    hunkAt(line: number): number {
        return this.hunks.findIndex((hunk) => {
            const [start, end] = hunkLines(hunk);
            return line >= start && line <= end;
        });
    }

    isPeekOpen(): boolean {
        return this.#peek !== undefined;
    }

    peekIndex(): number | undefined {
        return this.#peek?.index;
    }

    closePeek(): void {
        const peek = this.#peek;
        if (!peek) return;
        this.#peek = undefined;
        this.editor.changeViewZones((accessor) => accessor.removeZone(peek.zoneId));
        peek.dispose();
        setContext('dirtyDiffVisible', [...controllers.values()].some((c) => c.isPeekOpen()));
    }

    #refreshPeek(): void {
        const peek = this.#peek;
        if (!peek) return;
        if (this.hunks.length === 0) this.closePeek();
        else this.showPeek(Math.min(peek.index, this.hunks.length - 1), false);
    }

    #peekNode(index: number, hunk: Hunk, fontInfo: monaco.editor.FontInfo): { domNode: HTMLElement; dispose: Disposer } {
        const domNode = document.createElement('div');
        domNode.className = 'gitlens-peek-zone';
        const layout = this.editor.getLayoutInfo();
        domNode.style.width = `${layout.contentWidth - layout.verticalScrollbarWidth}px`;
        const dispose = render(
            () =>
                createComponent(PeekView, {
                    title: basename(this.#ref?.rel ?? ''),
                    index,
                    total: this.hunks.length,
                    hunk,
                    kind: hunkKind(hunk),
                    fontFamily: fontInfo.fontFamily,
                    fontFeatureSettings: fontInfo.fontFeatureSettings,
                    fontSize: fontInfo.fontSize,
                    lineHeight: fontInfo.lineHeight,
                    canStage: this.canStage,
                    onStage: () => void this.stage([index]),
                    onRevert: () => this.revert([index]),
                    onPrevious: () => this.navigate(-1, true),
                    onNext: () => this.navigate(1, true),
                    onClose: () => this.closePeek(),
                }),
            domNode,
        );
        return { domNode, dispose };
    }

    showPeek(index: number, reveal = true): void {
        const hunk = this.hunks[index];
        if (!hunk) return;
        this.closePeek();
        const fontInfo = this.editor.getOption(monaco.editor.EditorOption.fontInfo);
        const lines = Math.min(hunk.oldLines.length + hunk.newLines.length, PEEK_MAX_LINES);
        const height = PEEK_HEADER_HEIGHT + Math.max(lines, 1) * fontInfo.lineHeight + 8;
        const { domNode, dispose } = this.#peekNode(index, hunk, fontInfo);
        const afterLineNumber = hunkLines(hunk)[1] - (hunk.newLines.length === 0 && hunk.newStart === 1 ? 1 : 0);
        let zoneId = '';
        this.editor.changeViewZones((accessor) => {
            // Monaco captures the pointer for zones that suppress mouse down, which kept clicks from reaching the peek buttons.
            zoneId = accessor.addZone({ afterLineNumber, heightInPx: height, domNode, suppressMouseDown: false });
        });
        this.#peek = { index, zoneId, dispose };
        setContext('dirtyDiffVisible', true);
        if (reveal) this.editor.revealLinesInCenterIfOutsideViewport(hunkLines(hunk)[0], afterLineNumber + Math.ceil(height / fontInfo.lineHeight));
    }

    /** Moves the cursor to the next or previous change, wrapping around, and moves an open peek along. */
    navigate(delta: 1 | -1, peek: boolean): void {
        if (this.hunks.length === 0) return;
        const line = this.editor.getPosition()?.lineNumber ?? 1;
        const current = this.#peek?.index ?? this.hunkAt(line);
        let next: number;
        if (current !== -1) next = (current + delta + this.hunks.length) % this.hunks.length;
        else if (delta === 1) next = Math.max(this.hunks.findIndex((h) => hunkLines(h)[0] > line), 0);
        else {
            const before = this.hunks.findLastIndex((h) => hunkLines(h)[0] < line);
            next = before === -1 ? this.hunks.length - 1 : before;
        }
        const target = hunkLines(this.hunks[next])[0];
        this.editor.setPosition({ lineNumber: target, column: 1 });
        this.editor.revealLineInCenterIfOutsideViewport(target);
        if (peek || this.#peek) this.showPeek(next);
    }

    /** Stages hunks into the index with a zero-context patch built from the editor text. */
    async stage(indexes: number[]): Promise<void> {
        this.update();
        const ref = this.#ref;
        const index = this.#index;
        const model = this.editor.getModel();
        const hunks = indexes.map((i) => this.hunks[i]).filter((h): h is Hunk => h !== undefined);
        if (!ref || !model || index === undefined || hunks.length === 0) return;
        const sides = { old: index === 'untracked' ? { lines: [], eol: true } : index, new: modelLines(model), newFile: index === 'untracked' };
        await runGit(ref.repo, 'Staging Change', () => applyPatch(ref.repo.root, buildPatch(ref.rel, hunks, sides), { cached: true }));
        await this.reload();
    }

    /** Restores the index version of hunks in the editor, including the final line break when a hunk reaches the end. */
    revert(indexes: number[]): void {
        this.update();
        const model = this.editor.getModel();
        const hunks = indexes.map((i) => this.hunks[i]).filter((h): h is Hunk => h !== undefined);
        if (!model || hunks.length === 0) return;
        const index = this.#index;
        const current = modelLines(model);
        const restoreBreak = typeof index === 'object' && index.eol !== current.eol && hunks.some((h) => h.newStart + h.newLines.length - 1 >= current.lines.length);
        model.pushStackElement();
        model.pushEditOperations(
            null,
            hunks.map((h) => lineReplaceEdit(model, h.newStart, h.newStart + h.newLines.length - 1, h.oldLines)),
            () => null,
        );
        if (restoreBreak) model.pushEditOperations(null, [finalBreakEdit(model, index.eol)], () => null);
        model.pushStackElement();
        this.update();
    }

    dispose(): void {
        this.#update.cancel();
        this.closePeek();
        this.#decorations.clear();
    }
}

export function dirtyDiffContribution(editor: monaco.editor.ICodeEditor): Disposer {
    const controller = new DirtyDiff(editor);
    controllers.set(editor, controller);
    void controller.reload();
    const subscriptions = [
        editor.onDidChangeModel(() => {
            controller.closePeek();
            controller.hunks = [];
            void controller.reload();
        }),
        editor.onDidChangeModelContent(() => controller.scheduleUpdate()),
        editor.onMouseDown((e) => {
            if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS || !e.target.element?.classList.contains('gitlens-dirty')) return;
            const index = controller.hunkAt(e.target.position.lineNumber);
            if (index === -1) return;
            if (controller.peekIndex() === index) controller.closePeek();
            else controller.showPeek(index);
        }),
    ];
    const offGit = gitStateChanged.on(() => void controller.reload());
    return () => {
        offGit();
        for (const s of subscriptions) s.dispose();
        controller.dispose();
        controllers.delete(editor);
    };
}

export function activeDirtyDiff(): DirtyDiff | undefined {
    const editor = activeCodeEditor();
    return editor ? controllers.get(editor) : undefined;
}

export function reloadAllDirtyDiffs(): void {
    for (const controller of controllers.values()) void controller.reload();
}

/** Hunks of the active editor touching the selected lines. */
export function selectedHunks(controller: DirtyDiff): number[] {
    const selections = controller.editor.getSelections() ?? [];
    return controller.hunks.flatMap((hunk, i) => {
        const [start, end] = hunkLines(hunk);
        return selections.some((s) => s.startLineNumber <= end && s.endLineNumber >= start) ? [i] : [];
    });
}

export type { DirtyDiff };
