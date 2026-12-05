import type { DecorationOptionsDto, EditorDto, EditorsDto, RangeDto, SelectionDto, TextEditDto } from '../dto';
import { fromMarkdown, fromPosition, fromRange, snippetOrText, toPosition, toRange } from './convert';
import { documents, type TextDocument } from './documents';
import { EventEmitter } from './events';
import { rpc } from './host';
import { type MarkdownString, Position, Range, Selection, type SnippetString } from './types';
import { TextEditorRevealType, TextEditorSelectionChangeKind } from './ui-types';

export interface TextEditorDecorationType {
    readonly key: string;
    dispose(): void;
}

export interface DecorationOptions {
    range: Range;
    hoverMessage?: MarkdownString | string | (MarkdownString | string)[];
    renderOptions?: DecorationOptionsDto['renderOptions'];
}

export class TextEditorEdit {
    readonly edits: TextEditDto[] = [];
    eol?: '\n' | '\r\n';

    replace(location: Position | Range | Selection, value: string): void {
        const range = location instanceof Position ? new Range(location, location) : location;
        this.edits.push({ range: fromRange(range), newText: value });
    }

    insert(location: Position, value: string): void {
        this.replace(location, value);
    }

    delete(location: Range | Selection): void {
        this.replace(location, '');
    }

    setEndOfLine(endOfLine: number): void {
        this.eol = endOfLine === 2 ? '\r\n' : '\n';
    }
}

function toSelection(dto: SelectionDto): Selection {
    return new Selection(toPosition(dto.anchor), toPosition(dto.active));
}

function fromSelection(selection: Selection): SelectionDto {
    return { anchor: fromPosition(selection.anchor), active: fromPosition(selection.active) };
}

export class TextEditor {
    readonly id: string;
    readonly document: TextDocument;
    #selections: Selection[];
    visibleRanges: Range[];
    viewColumn: number;
    options: { tabSize: number; insertSpaces: boolean; cursorStyle?: number; lineNumbers?: number };

    constructor(dto: EditorDto, document: TextDocument) {
        this.id = dto.id;
        this.document = document;
        this.#selections = dto.selections.map(toSelection);
        this.visibleRanges = dto.visibleRanges.map(toRange);
        this.viewColumn = dto.viewColumn;
        this.options = { tabSize: dto.tabSize, insertSpaces: dto.insertSpaces };
    }

    get selection(): Selection {
        return this.#selections[0] ?? new Selection(0, 0, 0, 0);
    }

    set selection(value: Selection) {
        this.selections = [value];
    }

    get selections(): Selection[] {
        return this.#selections;
    }

    set selections(value: Selection[]) {
        this.#selections = value;
        rpc().notify('$setSelections', this.id, value.map(fromSelection));
    }

    acceptSelections(selections: SelectionDto[]): void {
        this.#selections = selections.map(toSelection);
    }

    async edit(callback: (builder: TextEditorEdit) => void, options?: { undoStopBefore: boolean; undoStopAfter: boolean }): Promise<boolean> {
        const builder = new TextEditorEdit();
        callback(builder);
        return rpc().request<boolean>('$applyEditorEdits', this.id, this.document.version, builder.edits, builder.eol, options ?? { undoStopBefore: true, undoStopAfter: true });
    }

    async insertSnippet(snippet: SnippetString, location?: Position | Range | readonly (Position | Range)[]): Promise<boolean> {
        const list = location === undefined ? this.#selections : Array.isArray(location) ? location : [location];
        const ranges: RangeDto[] = (list as (Position | Range)[]).map((l) => fromRange(l instanceof Position ? new Range(l, l) : l));
        return rpc().request<boolean>('$insertSnippet', this.id, snippetOrText(snippet).text ?? '', ranges);
    }

    setDecorations(type: TextEditorDecorationType, rangesOrOptions: readonly (Range | DecorationOptions)[]): void {
        const options: DecorationOptionsDto[] = rangesOrOptions.map((item) => {
            if (item instanceof Range) return { range: fromRange(item) };
            const hover = item.hoverMessage === undefined ? undefined : (Array.isArray(item.hoverMessage) ? item.hoverMessage : [item.hoverMessage]).map(fromMarkdown);
            return { range: fromRange(item.range), hoverMessage: hover, renderOptions: item.renderOptions };
        });
        rpc().notify('$setDecorations', this.id, this.document.uri.toString(), type.key, options);
    }

    revealRange(range: Range, revealType: TextEditorRevealType = TextEditorRevealType.Default): void {
        rpc().notify('$revealRange', this.id, fromRange(range), revealType);
    }

    show(): void {
        void rpc().request('$showTextDocument', this.document.uri.toString(), {});
    }

    hide(): void {
        // VS Code deprecated hide() and it does nothing visible there either.
    }
}

/** The editors visible in the window and which one is active. */
class EditorStore {
    #editors = new Map<string, TextEditor>();
    #active: string | undefined;
    readonly onDidChangeActive = new EventEmitter<TextEditor | undefined>();
    readonly onDidChangeVisible = new EventEmitter<readonly TextEditor[]>();
    readonly onDidChangeSelection = new EventEmitter<{ textEditor: TextEditor; selections: readonly Selection[]; kind: TextEditorSelectionChangeKind | undefined }>();
    readonly onDidChangeVisibleRanges = new EventEmitter<{ textEditor: TextEditor; visibleRanges: readonly Range[] }>();
    readonly onDidChangeOptions = new EventEmitter<{ textEditor: TextEditor; options: TextEditor['options'] }>();

    get active(): TextEditor | undefined {
        return this.#active ? this.#editors.get(this.#active) : undefined;
    }

    get visible(): TextEditor[] {
        return [...this.#editors.values()];
    }

    get(id: string): TextEditor | undefined {
        return this.#editors.get(id);
    }

    accept(state: EditorsDto): void {
        const previousActive = this.active;
        const previousIds = [...this.#editors.keys()].join('|');
        const next = new Map<string, TextEditor>();
        for (const dto of state.editors) {
            const document = documents.get(dto.uri);
            if (!document) continue;
            const existing = this.#editors.get(dto.id);
            if (existing) {
                existing.acceptSelections(dto.selections);
                existing.visibleRanges = dto.visibleRanges.map(toRange);
                existing.viewColumn = dto.viewColumn;
                existing.options = { ...existing.options, tabSize: dto.tabSize, insertSpaces: dto.insertSpaces };
            }
            next.set(dto.id, existing ?? new TextEditor(dto, document));
        }
        this.#editors = next;
        this.#active = state.active && next.has(state.active) ? state.active : undefined;
        if ([...next.keys()].join('|') !== previousIds) this.onDidChangeVisible.fire(this.visible);
        if (this.active !== previousActive) this.onDidChangeActive.fire(this.active);
    }

    acceptSelection(id: string, selections: SelectionDto[], kind: number | undefined): void {
        const editor = this.#editors.get(id);
        if (!editor) return;
        editor.acceptSelections(selections);
        this.onDidChangeSelection.fire({ textEditor: editor, selections: editor.selections, kind: kind as TextEditorSelectionChangeKind | undefined });
    }

    acceptVisibleRanges(id: string, ranges: RangeDto[]): void {
        const editor = this.#editors.get(id);
        if (!editor) return;
        editor.visibleRanges = ranges.map(toRange);
        this.onDidChangeVisibleRanges.fire({ textEditor: editor, visibleRanges: editor.visibleRanges });
    }
}

export const editors = new EditorStore();

export function installEditorHandlers(): void {
    rpc().handle('$acceptEditors', (state: EditorsDto) => editors.accept(state));
    rpc().handle('$acceptSelection', (id: string, selections: SelectionDto[], kind?: number) => editors.acceptSelection(id, selections, kind));
    rpc().handle('$acceptVisibleRanges', (id: string, ranges: RangeDto[]) => editors.acceptVisibleRanges(id, ranges));
}
