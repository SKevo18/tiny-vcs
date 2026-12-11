import { Uri } from './uri';

export class Position {
    readonly line: number;
    readonly character: number;

    constructor(line: number, character: number) {
        if (line < 0 || character < 0) throw new Error('Illegal argument: line and character must be non-negative');
        this.line = line;
        this.character = character;
    }

    static isPosition(thing: unknown): thing is Position {
        return thing instanceof Position || (typeof thing === 'object' && thing !== null && 'line' in thing && 'character' in thing && typeof thing.line === 'number' && typeof thing.character === 'number');
    }

    isBefore(other: Position): boolean {
        return this.line < other.line || (this.line === other.line && this.character < other.character);
    }

    isBeforeOrEqual(other: Position): boolean {
        return this.isBefore(other) || this.isEqual(other);
    }

    isAfter(other: Position): boolean {
        return !this.isBeforeOrEqual(other);
    }

    isAfterOrEqual(other: Position): boolean {
        return !this.isBefore(other);
    }

    isEqual(other: Position): boolean {
        return this.line === other.line && this.character === other.character;
    }

    compareTo(other: Position): number {
        if (this.isBefore(other)) return -1;
        return this.isEqual(other) ? 0 : 1;
    }

    translate(lineDelta: number | { lineDelta?: number; characterDelta?: number } = 0, characterDelta = 0): Position {
        const change = typeof lineDelta === 'number' ? { lineDelta, characterDelta } : lineDelta;
        return new Position(this.line + (change.lineDelta ?? 0), this.character + (change.characterDelta ?? 0));
    }

    with(line: number | { line?: number; character?: number } = this.line, character = this.character): Position {
        const change = typeof line === 'number' ? { line, character } : line;
        return new Position(change.line ?? this.line, change.character ?? this.character);
    }

    toJSON(): { line: number; character: number } {
        return { line: this.line, character: this.character };
    }
}

export class Range {
    readonly start: Position;
    readonly end: Position;

    constructor(start: Position | number, end: Position | number, endLine?: number, endCharacter?: number) {
        const a = typeof start === 'number' ? new Position(start, end as number) : start;
        const b = typeof start === 'number' ? new Position(endLine ?? 0, endCharacter ?? 0) : (end as Position);
        [this.start, this.end] = a.isBefore(b) || a.isEqual(b) ? [a, b] : [b, a];
    }

    static isRange(thing: unknown): thing is Range {
        return thing instanceof Range || (typeof thing === 'object' && thing !== null && 'start' in thing && 'end' in thing && Position.isPosition(thing.start) && Position.isPosition(thing.end));
    }

    get isEmpty(): boolean {
        return this.start.isEqual(this.end);
    }

    get isSingleLine(): boolean {
        return this.start.line === this.end.line;
    }

    contains(value: Position | Range): boolean {
        if (value instanceof Range) return this.contains(value.start) && this.contains(value.end);
        return value.isAfterOrEqual(this.start) && value.isBeforeOrEqual(this.end);
    }

    isEqual(other: Range): boolean {
        return this.start.isEqual(other.start) && this.end.isEqual(other.end);
    }

    intersection(other: Range): Range | undefined {
        const start = this.start.isAfter(other.start) ? this.start : other.start;
        const end = this.end.isBefore(other.end) ? this.end : other.end;
        return start.isAfter(end) ? undefined : new Range(start, end);
    }

    union(other: Range): Range {
        return new Range(this.start.isBefore(other.start) ? this.start : other.start, this.end.isAfter(other.end) ? this.end : other.end);
    }

    with(start: Position | { start?: Position; end?: Position } = this.start, end: Position = this.end): Range {
        const change = start instanceof Position ? { start, end } : start;
        return new Range(change.start ?? this.start, change.end ?? this.end);
    }

    toJSON(): { start: Position; end: Position } {
        return { start: this.start, end: this.end };
    }
}

export class Selection extends Range {
    readonly anchor: Position;
    readonly active: Position;

    constructor(anchor: Position | number, active: Position | number, activeLine?: number, activeCharacter?: number) {
        const a = typeof anchor === 'number' ? new Position(anchor, active as number) : anchor;
        const b = typeof anchor === 'number' ? new Position(activeLine ?? 0, activeCharacter ?? 0) : (active as Position);
        super(a, b);
        this.anchor = a;
        this.active = b;
    }

    get isReversed(): boolean {
        return this.anchor === this.end && !this.isEmpty;
    }
}

export class Location {
    uri: Uri;
    range: Range;

    constructor(uri: Uri, rangeOrPosition: Range | Position) {
        this.uri = uri;
        this.range = rangeOrPosition instanceof Position ? new Range(rangeOrPosition, rangeOrPosition) : rangeOrPosition;
    }
}

export enum DiagnosticSeverity {
    Error = 0,
    Warning = 1,
    Information = 2,
    Hint = 3,
}

export enum DiagnosticTag {
    Unnecessary = 1,
    Deprecated = 2,
}

export class DiagnosticRelatedInformation {
    constructor(
        public location: Location,
        public message: string,
    ) {}
}

export class Diagnostic {
    range: Range;
    message: string;
    severity: DiagnosticSeverity;
    source?: string;
    code?: string | number | { value: string | number; target: Uri };
    relatedInformation?: DiagnosticRelatedInformation[];
    tags?: DiagnosticTag[];

    constructor(range: Range, message: string, severity: DiagnosticSeverity = DiagnosticSeverity.Error) {
        this.range = range;
        this.message = message;
        this.severity = severity;
    }
}

export class TextEdit {
    range: Range;
    newText: string;
    newEol?: EndOfLine;

    constructor(range: Range, newText: string) {
        this.range = range;
        this.newText = newText;
    }

    static replace(range: Range, newText: string): TextEdit {
        return new TextEdit(range, newText);
    }

    static insert(position: Position, newText: string): TextEdit {
        return new TextEdit(new Range(position, position), newText);
    }

    static delete(range: Range): TextEdit {
        return new TextEdit(range, '');
    }

    static setEndOfLine(eol: EndOfLine): TextEdit {
        const edit = new TextEdit(new Range(0, 0, 0, 0), '');
        edit.newEol = eol;
        return edit;
    }
}

export interface FileOperationOptions {
    overwrite?: boolean;
    ignoreIfExists?: boolean;
    ignoreIfNotExists?: boolean;
    recursive?: boolean;
    contents?: Uint8Array;
}

export type WorkspaceEditEntry =
    | { kind: 'text'; uri: Uri; edit: TextEdit | SnippetTextEdit }
    | { kind: 'create'; uri: Uri; options?: FileOperationOptions }
    | { kind: 'delete'; uri: Uri; options?: FileOperationOptions }
    | { kind: 'rename'; from: Uri; to: Uri; options?: FileOperationOptions };

export class SnippetTextEdit {
    constructor(
        public range: Range,
        public snippet: SnippetString,
    ) {}

    static replace(range: Range, snippet: SnippetString): SnippetTextEdit {
        return new SnippetTextEdit(range, snippet);
    }

    static insert(position: Position, snippet: SnippetString): SnippetTextEdit {
        return new SnippetTextEdit(new Range(position, position), snippet);
    }
}

const editEntries = new WeakMap<WorkspaceEdit, WorkspaceEditEntry[]>();

/** The operations of an edit in order, read by `workspace.applyEdit`. */
export function workspaceEditEntries(edit: WorkspaceEdit): readonly WorkspaceEditEntry[] {
    return editEntries.get(edit) ?? [];
}

export class WorkspaceEdit {
    readonly #entries: WorkspaceEditEntry[] = [];

    constructor() {
        editEntries.set(this, this.#entries);
    }

    get size(): number {
        return new Set(this.#entries.map((e) => (e.kind === 'rename' ? e.from : e.uri).toString())).size;
    }

    replace(uri: Uri, range: Range, newText: string): void {
        this.#entries.push({ kind: 'text', uri, edit: new TextEdit(range, newText) });
    }

    insert(uri: Uri, position: Position, newText: string): void {
        this.replace(uri, new Range(position, position), newText);
    }

    delete(uri: Uri, range: Range): void {
        this.replace(uri, range, '');
    }

    has(uri: Uri): boolean {
        return this.#entries.some((e) => (e.kind === 'rename' ? e.from : e.uri).toString() === uri.toString());
    }

    set(uri: Uri, edits: readonly (TextEdit | SnippetTextEdit | [TextEdit | SnippetTextEdit, unknown])[] | null | undefined): void {
        for (let i = this.#entries.length - 1; i >= 0; i--) {
            const entry = this.#entries[i];
            if (entry.kind === 'text' && entry.uri.toString() === uri.toString()) this.#entries.splice(i, 1);
        }
        for (const item of edits ?? []) this.#entries.push({ kind: 'text', uri, edit: Array.isArray(item) ? item[0] : item });
    }

    get(uri: Uri): TextEdit[] {
        return this.#entries.flatMap((e) => (e.kind === 'text' && e.uri.toString() === uri.toString() && e.edit instanceof TextEdit ? [e.edit] : []));
    }

    entries(): [Uri, TextEdit[]][] {
        const byUri = new Map<string, [Uri, TextEdit[]]>();
        for (const entry of this.#entries) {
            if (entry.kind !== 'text' || !(entry.edit instanceof TextEdit)) continue;
            const key = entry.uri.toString();
            const slot = byUri.get(key) ?? [entry.uri, []];
            slot[1].push(entry.edit);
            byUri.set(key, slot);
        }
        return [...byUri.values()];
    }

    createFile(uri: Uri, options?: FileOperationOptions): void {
        this.#entries.push({ kind: 'create', uri, options });
    }

    deleteFile(uri: Uri, options?: FileOperationOptions): void {
        this.#entries.push({ kind: 'delete', uri, options });
    }

    renameFile(from: Uri, to: Uri, options?: FileOperationOptions): void {
        this.#entries.push({ kind: 'rename', from, to, options });
    }
}

export class SnippetString {
    value: string;

    constructor(value = '') {
        this.value = value;
    }

    static isSnippetString(thing: unknown): thing is SnippetString {
        return thing instanceof SnippetString || (typeof thing === 'object' && thing !== null && 'value' in thing && typeof thing.value === 'string' && 'appendTabstop' in thing);
    }

    #nextTabstop = 1;

    appendText(text: string): SnippetString {
        this.value += text.replaceAll(/[$}\\]/g, '\\$&');
        return this;
    }

    appendTabstop(number = this.#nextTabstop++): SnippetString {
        this.value += `$${number}`;
        return this;
    }

    appendPlaceholder(value: string | ((snippet: SnippetString) => unknown), number = this.#nextTabstop++): SnippetString {
        let inner: string;
        if (typeof value === 'function') {
            const nested = new SnippetString();
            nested.#nextTabstop = this.#nextTabstop;
            value(nested);
            this.#nextTabstop = nested.#nextTabstop;
            inner = nested.value;
        } else {
            inner = value.replaceAll(/[$}\\]/g, '\\$&');
        }
        this.value += `\${${number}:${inner}}`;
        return this;
    }

    appendChoice(values: readonly string[], number = this.#nextTabstop++): SnippetString {
        this.value += `\${${number}|${values.map((v) => v.replaceAll(/[|,\\]/g, '\\$&')).join(',')}|}`;
        return this;
    }

    appendVariable(name: string, defaultValue: string | ((snippet: SnippetString) => unknown)): SnippetString {
        const fallback = typeof defaultValue === 'string' ? defaultValue : (() => {
            const nested = new SnippetString();
            defaultValue(nested);
            return nested.value;
        })();
        this.value += `\${${name}:${fallback}}`;
        return this;
    }
}

export class MarkdownString {
    value: string;
    isTrusted?: boolean | { enabledCommands: readonly string[] };
    supportThemeIcons?: boolean;
    supportHtml?: boolean;
    baseUri?: Uri;

    constructor(value = '', supportThemeIcons = false) {
        this.value = value;
        this.supportThemeIcons = supportThemeIcons;
    }

    appendText(value: string): MarkdownString {
        this.value += value.replaceAll(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&').replaceAll(/\n/g, '\n\n');
        return this;
    }

    appendMarkdown(value: string): MarkdownString {
        this.value += value;
        return this;
    }

    appendCodeblock(value: string, language = ''): MarkdownString {
        this.value += `\n\`\`\`${language}\n${value}\n\`\`\`\n`;
        return this;
    }
}

export class ThemeColor {
    constructor(public readonly id: string) {}
}

export class ThemeIcon {
    static readonly File = new ThemeIcon('file');
    static readonly Folder = new ThemeIcon('folder');

    constructor(
        public readonly id: string,
        public readonly color?: ThemeColor,
    ) {}
}

export class Color {
    constructor(
        public readonly red: number,
        public readonly green: number,
        public readonly blue: number,
        public readonly alpha: number,
    ) {}
}

export class ColorInformation {
    constructor(
        public range: Range,
        public color: Color,
    ) {}
}

export class ColorPresentation {
    textEdit?: TextEdit;
    additionalTextEdits?: TextEdit[];

    constructor(public label: string) {}
}

export class RelativePattern {
    baseUri: Uri;
    base: string;
    pattern: string;

    constructor(base: Uri | string | { uri: Uri }, pattern: string) {
        if (typeof base === 'string') {
            this.base = base;
            this.baseUri = Uri.file(base);
        } else {
            const uri = 'uri' in base ? base.uri : base;
            this.baseUri = uri;
            this.base = uri.fsPath;
        }
        this.pattern = pattern;
    }
}

export enum EndOfLine {
    LF = 1,
    CRLF = 2,
}
