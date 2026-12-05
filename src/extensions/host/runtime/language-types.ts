import type { Command } from './commands';
import type { Location, MarkdownString, Position, SnippetString, TextEdit, WorkspaceEdit } from './types';
import { Range } from './types';
import type { Uri } from './uri';

export enum CompletionItemKind {
    Text = 0,
    Method = 1,
    Function = 2,
    Constructor = 3,
    Field = 4,
    Variable = 5,
    Class = 6,
    Interface = 7,
    Module = 8,
    Property = 9,
    Unit = 10,
    Value = 11,
    Enum = 12,
    Keyword = 13,
    Snippet = 14,
    Color = 15,
    File = 16,
    Reference = 17,
    Folder = 18,
    EnumMember = 19,
    Constant = 20,
    Struct = 21,
    Event = 22,
    Operator = 23,
    TypeParameter = 24,
    User = 25,
    Issue = 26,
}

export enum CompletionItemTag {
    Deprecated = 1,
}

export enum CompletionTriggerKind {
    Invoke = 0,
    TriggerCharacter = 1,
    TriggerForIncompleteCompletions = 2,
}

export interface CompletionItemLabel {
    label: string;
    detail?: string;
    description?: string;
}

export class CompletionItem {
    label: string | CompletionItemLabel;
    kind?: CompletionItemKind;
    tags?: CompletionItemTag[];
    detail?: string;
    documentation?: string | MarkdownString;
    sortText?: string;
    filterText?: string;
    preselect?: boolean;
    insertText?: string | SnippetString;
    range?: Range | { inserting: Range; replacing: Range };
    commitCharacters?: string[];
    keepWhitespace?: boolean;
    additionalTextEdits?: TextEdit[];
    command?: Command;

    constructor(label: string | CompletionItemLabel, kind?: CompletionItemKind) {
        this.label = label;
        this.kind = kind;
    }
}

export class CompletionList {
    constructor(
        public items: CompletionItem[] = [],
        public isIncomplete = false,
    ) {}
}

export class Hover {
    contents: (MarkdownString | string | { language: string; value: string })[];
    range?: Range;

    constructor(contents: MarkdownString | string | { language: string; value: string } | (MarkdownString | string | { language: string; value: string })[], range?: Range) {
        this.contents = Array.isArray(contents) ? contents : [contents];
        this.range = range;
    }
}

export enum SymbolKind {
    File = 0,
    Module = 1,
    Namespace = 2,
    Package = 3,
    Class = 4,
    Method = 5,
    Property = 6,
    Field = 7,
    Constructor = 8,
    Enum = 9,
    Interface = 10,
    Function = 11,
    Variable = 12,
    Constant = 13,
    String = 14,
    Number = 15,
    Boolean = 16,
    Array = 17,
    Object = 18,
    Key = 19,
    Null = 20,
    EnumMember = 21,
    Struct = 22,
    Event = 23,
    Operator = 24,
    TypeParameter = 25,
}

export enum SymbolTag {
    Deprecated = 1,
}

export class SymbolInformation {
    name: string;
    kind: SymbolKind;
    containerName: string;
    location: Location;
    tags?: SymbolTag[];

    constructor(name: string, kind: SymbolKind, containerName: string, location: Location) {
        this.name = name;
        this.kind = kind;
        this.containerName = containerName;
        this.location = location;
    }
}

export class DocumentSymbol {
    children: DocumentSymbol[] = [];
    tags?: SymbolTag[];

    constructor(
        public name: string,
        public detail: string,
        public kind: SymbolKind,
        public range: Range,
        public selectionRange: Range,
    ) {}
}

export class CodeLens {
    command?: Command;

    constructor(
        public range: Range,
        command?: Command,
    ) {
        this.command = command;
    }

    get isResolved(): boolean {
        return this.command !== undefined;
    }
}

export class CodeActionKind {
    static readonly Empty = new CodeActionKind('');
    static readonly QuickFix = new CodeActionKind('quickfix');
    static readonly Refactor = new CodeActionKind('refactor');
    static readonly RefactorExtract = new CodeActionKind('refactor.extract');
    static readonly RefactorInline = new CodeActionKind('refactor.inline');
    static readonly RefactorMove = new CodeActionKind('refactor.move');
    static readonly RefactorRewrite = new CodeActionKind('refactor.rewrite');
    static readonly Source = new CodeActionKind('source');
    static readonly SourceOrganizeImports = new CodeActionKind('source.organizeImports');
    static readonly SourceFixAll = new CodeActionKind('source.fixAll');
    static readonly Notebook = new CodeActionKind('notebook');

    constructor(public readonly value: string) {}

    append(parts: string): CodeActionKind {
        return new CodeActionKind(this.value ? `${this.value}.${parts}` : parts);
    }

    intersects(other: CodeActionKind): boolean {
        return this.contains(other) || other.contains(this);
    }

    contains(other: CodeActionKind): boolean {
        return this.value === '' || other.value === this.value || other.value.startsWith(`${this.value}.`);
    }
}

export enum CodeActionTriggerKind {
    Invoke = 1,
    Automatic = 2,
}

export class CodeAction {
    edit?: WorkspaceEdit;
    diagnostics?: unknown[];
    command?: Command;
    isPreferred?: boolean;
    disabled?: { reason: string };

    constructor(
        public title: string,
        public kind?: CodeActionKind,
    ) {}
}

export enum DocumentHighlightKind {
    Text = 0,
    Read = 1,
    Write = 2,
}

export class DocumentHighlight {
    constructor(
        public range: Range,
        public kind: DocumentHighlightKind = DocumentHighlightKind.Text,
    ) {}
}

export class DocumentLink {
    tooltip?: string;

    constructor(
        public range: Range,
        public target?: Uri,
    ) {}
}

export class ParameterInformation {
    constructor(
        public label: string | [number, number],
        public documentation?: string | MarkdownString,
    ) {}
}

export class SignatureInformation {
    parameters: ParameterInformation[] = [];
    activeParameter?: number;

    constructor(
        public label: string,
        public documentation?: string | MarkdownString,
    ) {}
}

export class SignatureHelp {
    signatures: SignatureInformation[] = [];
    activeSignature = 0;
    activeParameter = 0;
}

export enum SignatureHelpTriggerKind {
    Invoke = 1,
    TriggerCharacter = 2,
    ContentChange = 3,
}

export enum InlayHintKind {
    Type = 1,
    Parameter = 2,
}

export class InlayHintLabelPart {
    tooltip?: string | MarkdownString;
    location?: Location;
    command?: Command;

    constructor(public value: string) {}
}

export class InlayHint {
    tooltip?: string | MarkdownString;
    textEdits?: TextEdit[];
    paddingLeft?: boolean;
    paddingRight?: boolean;

    constructor(
        public position: Position,
        public label: string | InlayHintLabelPart[],
        public kind?: InlayHintKind,
    ) {}
}

export enum FoldingRangeKind {
    Comment = 1,
    Imports = 2,
    Region = 3,
}

export class FoldingRange {
    constructor(
        public start: number,
        public end: number,
        public kind?: FoldingRangeKind,
    ) {}
}

export class SelectionRange {
    constructor(
        public range: Range,
        public parent?: SelectionRange,
    ) {}
}

export enum IndentAction {
    None = 0,
    Indent = 1,
    IndentOutdent = 2,
    Outdent = 3,
}

export enum LanguageStatusSeverity {
    Information = 0,
    Warning = 1,
    Error = 2,
}

export class SemanticTokensLegend {
    constructor(
        public readonly tokenTypes: string[],
        public readonly tokenModifiers: string[] = [],
    ) {}
}

export class SemanticTokens {
    constructor(
        public readonly data: Uint32Array,
        public readonly resultId?: string,
    ) {}
}

/** VS Code's builder. Tokens may come in any order, `build` sorts and delta encodes them. */
export class SemanticTokensBuilder {
    readonly #tokens: number[] = [];
    readonly #types = new Map<string, number>();
    readonly #modifiers = new Map<string, number>();
    readonly #legend: boolean;

    constructor(legend?: SemanticTokensLegend) {
        this.#legend = legend !== undefined;
        legend?.tokenTypes.forEach((type, index) => this.#types.set(type, index));
        legend?.tokenModifiers.forEach((modifier, index) => this.#modifiers.set(modifier, index));
    }

    push(line: number | Range, char: number | string, length?: number | string[], tokenType?: number, tokenModifiers = 0): void {
        if (!(line instanceof Range)) {
            this.#tokens.push(line, char as number, length as number, tokenType ?? 0, tokenModifiers);
            return;
        }
        if (!this.#legend) throw new Error('Legend must be provided in constructor');
        if (line.start.line !== line.end.line) throw new Error('`range` cannot span multiple lines');
        const type = this.#types.get(char as string);
        if (type === undefined) throw new Error('`tokenType` is not in the provided legend');
        let bits = 0;
        for (const modifier of (length as string[] | undefined) ?? []) {
            const index = this.#modifiers.get(modifier);
            if (index === undefined) throw new Error('`tokenModifier` is not in the provided legend');
            bits |= 1 << index;
        }
        this.#tokens.push(line.start.line, line.start.character, line.end.character - line.start.character, type, bits);
    }

    build(resultId?: string): SemanticTokens {
        const count = this.#tokens.length / 5;
        const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => this.#tokens[a * 5] - this.#tokens[b * 5] || this.#tokens[a * 5 + 1] - this.#tokens[b * 5 + 1]);
        const data = new Uint32Array(this.#tokens.length);
        let lastLine = 0;
        let lastChar = 0;
        order.forEach((token, i) => {
            const [line, char, length, type, modifiers] = this.#tokens.slice(token * 5, token * 5 + 5);
            data.set([line - lastLine, line === lastLine ? char - lastChar : char, length, type, modifiers], i * 5);
            lastLine = line;
            lastChar = char;
        });
        return new SemanticTokens(data, resultId);
    }
}

export class InlineCompletionItem {
    filterText?: string;
    completeBracketPairs?: boolean;

    constructor(
        public insertText: string | SnippetString,
        public range?: Range,
        public command?: Command,
    ) {}
}

export class InlineCompletionList {
    commands?: Command[];

    constructor(public items: InlineCompletionItem[]) {}
}

export class CallHierarchyItem {
    tags?: SymbolTag[];

    constructor(
        public kind: SymbolKind,
        public name: string,
        public detail: string,
        public uri: Uri,
        public range: Range,
        public selectionRange: Range,
    ) {}
}

export class CallHierarchyIncomingCall {
    constructor(
        public from: CallHierarchyItem,
        public fromRanges: Range[],
    ) {}
}

export class CallHierarchyOutgoingCall {
    constructor(
        public to: CallHierarchyItem,
        public fromRanges: Range[],
    ) {}
}

export class TypeHierarchyItem {
    tags?: SymbolTag[];

    constructor(
        public kind: SymbolKind,
        public name: string,
        public detail: string,
        public uri: Uri,
        public range: Range,
        public selectionRange: Range,
    ) {}
}

export class DocumentDropOrPasteEditKind {
    static readonly Empty = new DocumentDropOrPasteEditKind('');
    static readonly Text = new DocumentDropOrPasteEditKind('text');
    static readonly TextUpdateImports = DocumentDropOrPasteEditKind.Text.append('updateImports');

    constructor(public readonly value: string) {}

    append(...parts: string[]): DocumentDropOrPasteEditKind {
        return new DocumentDropOrPasteEditKind([this.value, ...parts].filter(Boolean).join('.'));
    }

    intersects(other: DocumentDropOrPasteEditKind): boolean {
        return this.contains(other) || other.contains(this);
    }

    contains(other: DocumentDropOrPasteEditKind): boolean {
        return this.value === '' || other.value === this.value || other.value.startsWith(`${this.value}.`);
    }
}

export class DocumentDropEdit {
    handledMimeType?: string;
    yieldTo?: DocumentDropOrPasteEditKind[];
    additionalEdit?: WorkspaceEdit;

    constructor(
        public insertText: string | SnippetString,
        public title?: string,
        public kind?: DocumentDropOrPasteEditKind,
    ) {}
}

export class DocumentPasteEdit {
    yieldTo?: DocumentDropOrPasteEditKind[];
    additionalEdit?: WorkspaceEdit;

    constructor(
        public insertText: string | SnippetString,
        public title: string,
        public kind: DocumentDropOrPasteEditKind,
    ) {}
}

export enum DocumentPasteTriggerKind {
    Automatic = 0,
    PasteAs = 1,
}

export class DataTransferItem {
    constructor(public readonly value: unknown) {}

    async asString(): Promise<string> {
        return typeof this.value === 'string' ? this.value : JSON.stringify(this.value);
    }

    asFile(): undefined {
        return undefined;
    }
}

export class DataTransfer {
    readonly #items = new Map<string, DataTransferItem>();

    get(mimeType: string): DataTransferItem | undefined {
        return this.#items.get(mimeType.toLowerCase());
    }

    set(mimeType: string, value: DataTransferItem): void {
        this.#items.set(mimeType.toLowerCase(), value);
    }

    forEach(callback: (item: DataTransferItem, mimeType: string, transfer: DataTransfer) => void, thisArg?: unknown): void {
        for (const [mimeType, item] of this.#items) callback.call(thisArg, item, mimeType, this);
    }

    *[Symbol.iterator](): IterableIterator<[string, DataTransferItem]> {
        yield* this.#items;
    }
}

export class LinkedEditingRanges {
    constructor(
        public readonly ranges: Range[],
        public readonly wordPattern?: RegExp,
    ) {}
}

export class EvaluatableExpression {
    constructor(
        public readonly range: Range,
        public readonly expression?: string,
    ) {}
}

export class InlineValueText {
    constructor(
        public readonly range: Range,
        public readonly text: string,
    ) {}
}

export class InlineValueVariableLookup {
    constructor(
        public readonly range: Range,
        public readonly variableName?: string,
        public readonly caseSensitiveLookup = true,
    ) {}
}

export class InlineValueEvaluatableExpression {
    constructor(
        public readonly range: Range,
        public readonly expression?: string,
    ) {}
}

export enum InlineCompletionTriggerKind {
    Invoke = 0,
    Automatic = 1,
}

export class SemanticTokensEdit {
    constructor(
        public readonly start: number,
        public readonly deleteCount: number,
        public readonly data?: Uint32Array,
    ) {}
}

export class SemanticTokensEdits {
    constructor(
        public readonly edits: SemanticTokensEdit[],
        public readonly resultId?: string,
    ) {}
}
