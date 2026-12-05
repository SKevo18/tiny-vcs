export interface Position {
    line: number;
    character: number;
}

export interface Range {
    start: Position;
    end: Position;
}

export interface Location {
    uri: string;
    range: Range;
}

export interface LocationLink {
    originSelectionRange?: Range;
    targetUri: string;
    targetRange: Range;
    targetSelectionRange: Range;
}

export interface TextEdit {
    range: Range;
    newText: string;
}

export interface InsertReplaceEdit {
    newText: string;
    insert: Range;
    replace: Range;
}

export interface Command {
    title: string;
    command: string;
    arguments?: unknown[];
}

export interface MarkupContent {
    kind: 'plaintext' | 'markdown';
    value: string;
}

export type MarkedString = string | { language: string; value: string };

export interface Diagnostic {
    range: Range;
    severity?: 1 | 2 | 3 | 4;
    code?: string | number;
    codeDescription?: { href: string };
    source?: string;
    message: string;
    tags?: (1 | 2)[];
    relatedInformation?: { location: Location; message: string }[];
    data?: unknown;
}

export interface TextDocumentEdit {
    textDocument: { uri: string; version: number | null };
    edits: TextEdit[];
}

export type ResourceOperation =
    | { kind: 'create'; uri: string; options?: { overwrite?: boolean; ignoreIfExists?: boolean } }
    | { kind: 'rename'; oldUri: string; newUri: string; options?: { overwrite?: boolean; ignoreIfExists?: boolean } }
    | { kind: 'delete'; uri: string; options?: { recursive?: boolean; ignoreIfNotExists?: boolean } };

export interface WorkspaceEdit {
    changes?: Record<string, TextEdit[]>;
    documentChanges?: (TextDocumentEdit | ResourceOperation)[];
}

export interface CompletionItem {
    label: string;
    labelDetails?: { detail?: string; description?: string };
    kind?: number;
    tags?: number[];
    detail?: string;
    documentation?: string | MarkupContent;
    deprecated?: boolean;
    preselect?: boolean;
    sortText?: string;
    filterText?: string;
    insertText?: string;
    insertTextFormat?: 1 | 2;
    insertTextMode?: 1 | 2;
    textEdit?: TextEdit | InsertReplaceEdit;
    textEditText?: string;
    additionalTextEdits?: TextEdit[];
    commitCharacters?: string[];
    command?: Command;
    data?: unknown;
}

export interface CompletionList {
    isIncomplete: boolean;
    itemDefaults?: {
        commitCharacters?: string[];
        editRange?: Range | { insert: Range; replace: Range };
        insertTextFormat?: 1 | 2;
        insertTextMode?: 1 | 2;
        data?: unknown;
    };
    items: CompletionItem[];
}

export interface Hover {
    contents: MarkupContent | MarkedString | MarkedString[];
    range?: Range;
}

export interface SignatureHelp {
    signatures: {
        label: string;
        documentation?: string | MarkupContent;
        parameters?: { label: string | [number, number]; documentation?: string | MarkupContent }[];
        activeParameter?: number;
    }[];
    activeSignature?: number;
    activeParameter?: number;
}

export interface DocumentSymbol {
    name: string;
    detail?: string;
    kind: number;
    tags?: number[];
    deprecated?: boolean;
    range: Range;
    selectionRange: Range;
    children?: DocumentSymbol[];
}

export interface SymbolInformation {
    name: string;
    kind: number;
    tags?: number[];
    deprecated?: boolean;
    location: Location | { uri: string };
    containerName?: string;
}

export interface CodeAction {
    title: string;
    kind?: string;
    diagnostics?: Diagnostic[];
    isPreferred?: boolean;
    disabled?: { reason: string };
    edit?: WorkspaceEdit;
    command?: Command;
    data?: unknown;
}

export interface CodeLens {
    range: Range;
    command?: Command;
    data?: unknown;
}

export interface DocumentLink {
    range: Range;
    target?: string;
    tooltip?: string;
    data?: unknown;
}

export interface Color {
    red: number;
    green: number;
    blue: number;
    alpha: number;
}

export interface ColorInformation {
    range: Range;
    color: Color;
}

export interface ColorPresentation {
    label: string;
    textEdit?: TextEdit;
    additionalTextEdits?: TextEdit[];
}

export interface FoldingRange {
    startLine: number;
    startCharacter?: number;
    endLine: number;
    endCharacter?: number;
    kind?: string;
}

export interface SelectionRange {
    range: Range;
    parent?: SelectionRange;
}

export interface InlayHintLabelPart {
    value: string;
    tooltip?: string | MarkupContent;
    location?: Location;
    command?: Command;
}

export interface InlayHint {
    position: Position;
    label: string | InlayHintLabelPart[];
    kind?: 1 | 2;
    textEdits?: TextEdit[];
    tooltip?: string | MarkupContent;
    paddingLeft?: boolean;
    paddingRight?: boolean;
    data?: unknown;
}

export interface SemanticTokensLegend {
    tokenTypes: string[];
    tokenModifiers: string[];
}

export interface SemanticTokens {
    resultId?: string;
    data: number[];
}

export interface SemanticTokensDelta {
    resultId?: string;
    edits: { start: number; deleteCount: number; data?: number[] }[];
}

export interface DocumentDiagnosticReport {
    kind: 'full' | 'unchanged';
    resultId?: string;
    items?: Diagnostic[];
    relatedDocuments?: Record<string, DocumentDiagnosticReport>;
}

export interface Registration {
    id: string;
    method: string;
    registerOptions?: Record<string, unknown>;
}

export interface MessageActionItem {
    title: string;
}

export type ProgressValue =
    | { kind: 'begin'; title: string; message?: string; percentage?: number; cancellable?: boolean }
    | { kind: 'report'; message?: string; percentage?: number }
    | { kind: 'end'; message?: string };

/** Server capabilities. Only the parts the client reads are typed. Option objects stay loose. */
export interface ServerCapabilities {
    positionEncoding?: string;
    textDocumentSync?: number | { openClose?: boolean; change?: number; save?: boolean | { includeText?: boolean } };
    completionProvider?: { triggerCharacters?: string[]; resolveProvider?: boolean };
    hoverProvider?: unknown;
    signatureHelpProvider?: { triggerCharacters?: string[]; retriggerCharacters?: string[] };
    declarationProvider?: unknown;
    definitionProvider?: unknown;
    typeDefinitionProvider?: unknown;
    implementationProvider?: unknown;
    referencesProvider?: unknown;
    documentHighlightProvider?: unknown;
    documentSymbolProvider?: unknown;
    codeActionProvider?: boolean | { codeActionKinds?: string[]; resolveProvider?: boolean };
    codeLensProvider?: { resolveProvider?: boolean };
    documentLinkProvider?: { resolveProvider?: boolean };
    colorProvider?: unknown;
    workspaceSymbolProvider?: unknown;
    documentFormattingProvider?: unknown;
    documentRangeFormattingProvider?: unknown;
    documentOnTypeFormattingProvider?: { firstTriggerCharacter: string; moreTriggerCharacter?: string[] };
    renameProvider?: boolean | { prepareProvider?: boolean };
    foldingRangeProvider?: unknown;
    executeCommandProvider?: { commands: string[] };
    selectionRangeProvider?: unknown;
    linkedEditingRangeProvider?: unknown;
    semanticTokensProvider?: { legend: SemanticTokensLegend; range?: unknown; full?: boolean | { delta?: boolean } };
    inlayHintProvider?: boolean | { resolveProvider?: boolean };
    diagnosticProvider?: { identifier?: string; interFileDependencies: boolean; workspaceDiagnostics: boolean };
    [key: string]: unknown;
}

export const ErrorCodes = {
    MethodNotFound: -32601,
    InvalidParams: -32602,
    InternalError: -32603,
    RequestCancelled: -32800,
    ContentModified: -32801,
    ServerCancelled: -32802,
} as const;

export interface ResponseError {
    code: number;
    message: string;
    data?: unknown;
}

export interface Message {
    jsonrpc: '2.0';
    id?: number | string | null;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: ResponseError;
}
