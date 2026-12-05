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

/** Builds semantic tokens. Tiny VSC ignores semantic token providers, so the data is only collected. */
export class SemanticTokensBuilder {
    readonly #data: number[] = [];
    #line = 0;
    #char = 0;

    push(line: number | Range, char: number | string, length?: number | string[], tokenType?: number, tokenModifiers = 0): void {
        const [l, c, len, type, mods] = line instanceof Range ? [line.start.line, line.start.character, line.end.character - line.start.character, 0, 0] : [line, char as number, length as number, tokenType ?? 0, tokenModifiers];
        const deltaLine = l - this.#line;
        this.#data.push(deltaLine, deltaLine === 0 ? c - this.#char : c, len, type, mods);
        this.#line = l;
        this.#char = c;
    }

    build(resultId?: string): SemanticTokens {
        return new SemanticTokens(Uint32Array.from(this.#data), resultId);
    }
}

export class InlineCompletionItem {
    constructor(
        public insertText: string | SnippetString,
        public range?: Range,
        public command?: Command,
    ) {}
}

export class InlineCompletionList {
    constructor(public items: InlineCompletionItem[]) {}
}

export class CallHierarchyItem {
    constructor(
        public kind: SymbolKind,
        public name: string,
        public detail: string,
        public uri: Uri,
        public range: Range,
        public selectionRange: Range,
    ) {}
}

export class TypeHierarchyItem extends CallHierarchyItem {}
