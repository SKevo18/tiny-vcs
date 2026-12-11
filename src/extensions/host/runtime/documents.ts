import type { ContentChangeDto, DocumentDto } from '../dto';
import { toRange } from './convert';
import { EventEmitter } from './events';
import { EndOfLine, Position, Range } from './types';
import { TextDocumentChangeReason } from './ui-types';
import { Uri } from './uri';

const DEFAULT_WORD = /(-?\d*\.\d\w*)|([^`~!@#$%^&*()\-=+[{\]}\\|;:'",.<>/?\s]+)/g;

export interface TextLine {
    lineNumber: number;
    text: string;
    range: Range;
    rangeIncludingLineBreak: Range;
    firstNonWhitespaceCharacterIndex: number;
    isEmptyOrWhitespace: boolean;
}

/** The host's copy of a document open in the window, kept in sync from its content changes. */
export class TextDocument {
    readonly uri: Uri;
    languageId: string;
    version: number;
    isDirty: boolean;
    isClosed = false;
    #text: string;
    #eol: '\n' | '\r\n';
    #lineStarts: number[] | undefined;

    constructor(dto: DocumentDto) {
        this.uri = Uri.parse(dto.uri);
        this.languageId = dto.languageId;
        this.version = dto.version;
        this.isDirty = dto.isDirty;
        this.#text = dto.text;
        this.#eol = dto.eol;
    }

    get fileName(): string {
        return this.uri.scheme === 'file' ? this.uri.fsPath : this.uri.path;
    }

    get isUntitled(): boolean {
        return this.uri.scheme === 'untitled';
    }

    get eol(): EndOfLine {
        return this.#eol === '\n' ? EndOfLine.LF : EndOfLine.CRLF;
    }

    get encoding(): string {
        return 'utf8';
    }

    get lineCount(): number {
        return this.#starts().length;
    }

    save(): Promise<boolean> {
        return saveHook(this);
    }

    #starts(): number[] {
        if (!this.#lineStarts) {
            const starts = [0];
            for (let i = 0; i < this.#text.length; i++) {
                const code = this.#text.charCodeAt(i);
                if (code === 13 && this.#text.charCodeAt(i + 1) === 10) i++;
                if (code === 10 || code === 13) starts.push(i + 1);
            }
            this.#lineStarts = starts;
        }
        return this.#lineStarts;
    }

    #lineText(line: number): string {
        const starts = this.#starts();
        const end = line + 1 < starts.length ? starts[line + 1] : this.#text.length;
        return this.#text.slice(starts[line], end).replace(/\r?\n$|\r$/, '');
    }

    lineAt(lineOrPosition: number | Position): TextLine {
        const line = typeof lineOrPosition === 'number' ? lineOrPosition : lineOrPosition.line;
        if (line < 0 || line >= this.lineCount) throw new Error('Illegal value for `line`');
        const text = this.#lineText(line);
        const firstNonWhitespace = text.search(/\S/);
        const nextStart = line + 1 < this.lineCount ? new Position(line + 1, 0) : new Position(line, text.length);
        return {
            lineNumber: line,
            text,
            range: new Range(line, 0, line, text.length),
            rangeIncludingLineBreak: new Range(new Position(line, 0), nextStart),
            firstNonWhitespaceCharacterIndex: firstNonWhitespace === -1 ? text.length : firstNonWhitespace,
            isEmptyOrWhitespace: firstNonWhitespace === -1,
        };
    }

    offsetAt(position: Position): number {
        const valid = this.validatePosition(position);
        return this.#starts()[valid.line] + valid.character;
    }

    positionAt(offset: number): Position {
        const clamped = Math.max(0, Math.min(Math.floor(offset), this.#text.length));
        const starts = this.#starts();
        let low = 0;
        let high = starts.length - 1;
        while (low < high) {
            const mid = (low + high + 1) >> 1;
            if (starts[mid] <= clamped) low = mid;
            else high = mid - 1;
        }
        return new Position(low, Math.min(clamped - starts[low], this.#lineText(low).length));
    }

    getText(range?: Range): string {
        if (!range) return this.#text;
        const valid = this.validateRange(range);
        return this.#text.slice(this.offsetAt(valid.start), this.offsetAt(valid.end));
    }

    validatePosition(position: Position): Position {
        if (this.lineCount === 0) return new Position(0, 0);
        const line = Math.max(0, Math.min(position.line, this.lineCount - 1));
        const character = Math.max(0, Math.min(position.character, this.#lineText(line).length));
        return line === position.line && character === position.character && position instanceof Position ? position : new Position(line, character);
    }

    validateRange(range: Range): Range {
        const start = this.validatePosition(range.start);
        const end = this.validatePosition(range.end);
        return start === range.start && end === range.end && range instanceof Range ? range : new Range(start, end);
    }

    getWordRangeAtPosition(position: Position, regex?: RegExp): Range | undefined {
        const valid = this.validatePosition(position);
        const text = this.#lineText(valid.line);
        const pattern = new RegExp((regex ?? DEFAULT_WORD).source, `${(regex ?? DEFAULT_WORD).flags.replace('g', '')}g`);
        for (const match of text.matchAll(pattern)) {
            const start = match.index;
            const end = start + match[0].length;
            if (start <= valid.character && valid.character <= end && match[0].length > 0) return new Range(valid.line, start, valid.line, end);
        }
        return undefined;
    }

    /** Applies the window's changes in order, like VS Code's mirror model. */
    acceptChanges(changes: readonly ContentChangeDto[], version: number): void {
        for (const change of changes) {
            const range = toRange(change.range);
            const start = this.offsetAt(range.start);
            const end = this.offsetAt(range.end);
            this.#text = this.#text.slice(0, start) + change.text + this.#text.slice(end);
            this.#lineStarts = undefined;
        }
        this.version = version;
    }

    setEol(eol: '\n' | '\r\n'): void {
        this.#eol = eol;
    }
}

let saveHook: (document: TextDocument) => Promise<boolean> = async () => false;

export function setSaveHook(hook: (document: TextDocument) => Promise<boolean>): void {
    saveHook = hook;
}

export interface TextDocumentChangeEvent {
    document: TextDocument;
    contentChanges: { range: Range; rangeOffset: number; rangeLength: number; text: string }[];
    reason: TextDocumentChangeReason | undefined;
}

/** Every document the window told this host about, by URI string. */
export class DocumentStore {
    readonly #documents = new Map<string, TextDocument>();
    readonly onDidOpen = new EventEmitter<TextDocument>();
    readonly onDidClose = new EventEmitter<TextDocument>();
    readonly onDidChange = new EventEmitter<TextDocumentChangeEvent>();
    readonly onDidSave = new EventEmitter<TextDocument>();

    all(): TextDocument[] {
        return [...this.#documents.values()];
    }

    get(uri: string): TextDocument | undefined {
        return this.#documents.get(uri);
    }

    open(dto: DocumentDto): TextDocument {
        const existing = this.#documents.get(dto.uri);
        if (existing) return existing;
        const document = new TextDocument(dto);
        this.#documents.set(dto.uri, document);
        this.onDidOpen.fire(document);
        return document;
    }

    close(uri: string): void {
        const document = this.#documents.get(uri);
        if (!document) return;
        this.#documents.delete(uri);
        document.isClosed = true;
        this.onDidClose.fire(document);
    }

    change(uri: string, changes: ContentChangeDto[], version: number, isDirty: boolean, undo?: 'undo' | 'redo'): void {
        const document = this.#documents.get(uri);
        if (!document) return;
        document.acceptChanges(changes, version);
        document.isDirty = isDirty;
        const contentChanges = changes.map((c) => ({ range: toRange(c.range), rangeOffset: c.rangeOffset, rangeLength: c.rangeLength, text: c.text }));
        const reason = undo === 'undo' ? TextDocumentChangeReason.Undo : undo === 'redo' ? TextDocumentChangeReason.Redo : undefined;
        this.onDidChange.fire({ document, contentChanges, reason });
    }

    setLanguage(uri: string, languageId: string): void {
        const document = this.#documents.get(uri);
        if (!document || document.languageId === languageId) return;
        this.onDidClose.fire(document);
        document.languageId = languageId;
        this.onDidOpen.fire(document);
    }

    saved(uri: string, version: number): void {
        const document = this.#documents.get(uri);
        if (!document) return;
        document.isDirty = false;
        document.version = Math.max(document.version, version);
        this.onDidSave.fire(document);
    }

    setDirty(uri: string, isDirty: boolean): void {
        const document = this.#documents.get(uri);
        if (!document || document.isDirty === isDirty) return;
        document.isDirty = isDirty;
        this.onDidChange.fire({ document, contentChanges: [], reason: undefined });
    }
}

export const documents = new DocumentStore();
