import type { CommandDto, DiagnosticDto, LocationLinkDto, MarkdownDto, PositionDto, RangeDto, TextEditDto, WorkspaceEditDto } from '../dto';
import { type Command, fromCommand } from './commands';
import { fromDocumentation, fromLocation, fromMarkdown, fromPosition, fromRange, fromTextEdit, fromWorkspaceEdit, snippetOrText, toPosition, toRange } from './convert';
import type { TextDocument } from './documents';
import type { CancellationToken } from './events';
import { CodeAction, CodeActionKind, CompletionItem, CompletionList, type CodeLens, DocumentSymbol, type Hover, type InlayHint, SymbolInformation } from './language-types';
import { Color, type ColorPresentation, Diagnostic, type Location, type MarkdownString, Range, type TextEdit, type WorkspaceEdit } from './types';
import type { Uri } from './uri';

export type Provider = Record<string, ((...args: never[]) => unknown) | undefined>;

/** Calls a provider method, resolving to undefined when the provider does not implement it. */
export async function call(provider: Provider, method: string, ...args: unknown[]): Promise<unknown> {
    const fn = provider[method] as ((...a: unknown[]) => unknown) | undefined;
    return fn ? await fn.apply(provider, args) : undefined;
}

export interface CompletionItemDto {
    index: number;
    label: string;
    labelDetail?: string;
    labelDescription?: string;
    kind?: number;
    tags?: number[];
    detail?: string;
    documentation?: MarkdownDto;
    sortText?: string;
    filterText?: string;
    preselect?: boolean;
    insertText?: string;
    snippet?: boolean;
    range?: RangeDto | { inserting: RangeDto; replacing: RangeDto };
    commitCharacters?: string[];
    additionalTextEdits?: TextEditDto[];
    command?: CommandDto;
    keepWhitespace?: boolean;
}

export function fromCompletionItem(item: CompletionItem, index: number): CompletionItemDto {
    const label = typeof item.label === 'string' ? item.label : item.label.label;
    const insert = snippetOrText(item.insertText);
    const range = item.range instanceof Range ? fromRange(item.range) : item.range ? { inserting: fromRange(item.range.inserting), replacing: fromRange(item.range.replacing) } : undefined;
    return {
        index,
        label,
        labelDetail: typeof item.label === 'object' ? item.label.detail : undefined,
        labelDescription: typeof item.label === 'object' ? item.label.description : undefined,
        kind: item.kind,
        tags: item.tags,
        detail: item.detail,
        documentation: fromDocumentation(item.documentation),
        sortText: item.sortText,
        filterText: item.filterText,
        preselect: item.preselect,
        insertText: insert.text ?? label,
        snippet: insert.snippet,
        range,
        commitCharacters: item.commitCharacters,
        additionalTextEdits: item.additionalTextEdits?.map(fromTextEdit),
        command: fromCommand(item.command),
        keepWhitespace: item.keepWhitespace,
    };
}

const completionLists = new Map<number, CompletionItem[]>();
let nextCompletionList = 1;

export async function provideCompletions(provider: Provider, document: TextDocument, position: PositionDto, context: { triggerKind: number; triggerCharacter?: string }, token: CancellationToken) {
    const result = (await call(provider, 'provideCompletionItems', document, toPosition(position), token, context)) as CompletionItem[] | CompletionList | undefined | null;
    if (!result) return undefined;
    const items = Array.isArray(result) ? result : result.items;
    const cacheId = nextCompletionList++;
    completionLists.set(cacheId, items);
    for (const key of completionLists.keys()) if (key <= cacheId - 10) completionLists.delete(key);
    return { cacheId, incomplete: !Array.isArray(result) && result.isIncomplete === true, items: items.map(fromCompletionItem) };
}

export async function resolveCompletion(provider: Provider, cacheId: number, index: number, token: CancellationToken): Promise<CompletionItemDto | undefined> {
    const item = completionLists.get(cacheId)?.[index];
    if (!item || !provider.resolveCompletionItem) return undefined;
    const resolved = ((await call(provider, 'resolveCompletionItem', item, token)) as CompletionItem | undefined) ?? item;
    return fromCompletionItem(resolved, index);
}

export async function provideHover(provider: Provider, document: TextDocument, position: PositionDto, token: CancellationToken) {
    const hover = (await call(provider, 'provideHover', document, toPosition(position), token)) as Hover | undefined | null;
    if (!hover) return undefined;
    return { contents: hover.contents.map(fromMarkdown), range: hover.range ? fromRange(hover.range) : undefined };
}

type LocationResult = Location | Location[] | { targetUri: Uri; targetRange: Range; targetSelectionRange?: Range; originSelectionRange?: Range }[] | undefined | null;

export function fromLocations(result: LocationResult): LocationLinkDto[] {
    if (!result) return [];
    const list = Array.isArray(result) ? result : [result];
    return list.map((item) => {
        if ('targetUri' in item) {
            return { uri: item.targetUri.toString(), range: fromRange(item.targetRange), targetSelectionRange: item.targetSelectionRange ? fromRange(item.targetSelectionRange) : undefined, originSelectionRange: item.originSelectionRange ? fromRange(item.originSelectionRange) : undefined };
        }
        return fromLocation(item);
    });
}

export async function provideLocations(provider: Provider, method: string, document: TextDocument, position: PositionDto, token: CancellationToken, extra?: unknown) {
    const args: unknown[] = [document, toPosition(position)];
    if (extra !== undefined) args.push(extra);
    args.push(token);
    return fromLocations((await call(provider, method, ...args)) as LocationResult);
}

export interface DocumentSymbolDto {
    name: string;
    detail: string;
    kind: number;
    tags?: number[];
    range: RangeDto;
    selectionRange: RangeDto;
    containerName?: string;
    children: DocumentSymbolDto[];
}

function fromSymbol(symbol: DocumentSymbol | SymbolInformation): DocumentSymbolDto {
    if (symbol instanceof SymbolInformation || 'location' in symbol) {
        const info = symbol as SymbolInformation;
        const range = fromRange(info.location.range);
        return { name: info.name, detail: '', kind: info.kind, tags: info.tags, range, selectionRange: range, containerName: info.containerName, children: [] };
    }
    return { name: symbol.name, detail: symbol.detail, kind: symbol.kind, tags: symbol.tags, range: fromRange(symbol.range), selectionRange: fromRange(symbol.selectionRange), children: (symbol.children ?? []).map(fromSymbol) };
}

export async function provideDocumentSymbols(provider: Provider, document: TextDocument, token: CancellationToken): Promise<DocumentSymbolDto[]> {
    const result = (await call(provider, 'provideDocumentSymbols', document, token)) as (DocumentSymbol | SymbolInformation)[] | undefined | null;
    return (result ?? []).map(fromSymbol);
}

export function toDiagnostic(dto: DiagnosticDto): Diagnostic {
    const diagnostic = new Diagnostic(toRange(dto.range), dto.message, dto.severity);
    diagnostic.source = dto.source;
    diagnostic.code = dto.code;
    diagnostic.tags = dto.tags;
    return diagnostic;
}

export interface CodeActionDto {
    title: string;
    kind?: string;
    isPreferred?: boolean;
    disabled?: string;
    edit?: WorkspaceEditDto;
    command?: CommandDto;
    diagnostics?: number[];
}

export async function provideCodeActions(provider: Provider, document: TextDocument, range: RangeDto, context: { diagnostics: DiagnosticDto[]; only?: string; triggerKind: number }, token: CancellationToken): Promise<CodeActionDto[]> {
    const diagnostics = context.diagnostics.map(toDiagnostic);
    const vsContext = { diagnostics, only: context.only ? new CodeActionKind(context.only) : undefined, triggerKind: context.triggerKind };
    const result = (await call(provider, 'provideCodeActions', document, toRange(range), vsContext, token)) as (Command | CodeAction)[] | undefined | null;
    return (result ?? []).flatMap((action): CodeActionDto[] => {
        if (!action) return [];
        if (!(action instanceof CodeAction) && typeof (action as Command).command === 'string') {
            const command = action as Command;
            return [{ title: command.title, command: fromCommand(command) }];
        }
        const codeAction = action as CodeAction;
        return [
            {
                title: codeAction.title,
                kind: codeAction.kind?.value,
                isPreferred: codeAction.isPreferred,
                disabled: codeAction.disabled?.reason,
                edit: codeAction.edit ? fromWorkspaceEdit(codeAction.edit) : undefined,
                command: fromCommand(codeAction.command),
                diagnostics: codeAction.diagnostics?.map((d) => diagnostics.indexOf(d as Diagnostic)).filter((i) => i >= 0),
            },
        ];
    });
}

const lensLists = new Map<number, CodeLens[]>();
let nextLensList = 1;

export async function provideCodeLenses(provider: Provider, document: TextDocument, token: CancellationToken) {
    const lenses = ((await call(provider, 'provideCodeLenses', document, token)) as CodeLens[] | undefined | null) ?? [];
    const cacheId = nextLensList++;
    lensLists.set(cacheId, lenses);
    for (const key of lensLists.keys()) if (key <= cacheId - 50) lensLists.delete(key);
    return { cacheId, lenses: lenses.map((lens, index) => ({ index, range: fromRange(lens.range), command: fromCommand(lens.command) })) };
}

export async function resolveCodeLens(provider: Provider, cacheId: number, index: number, token: CancellationToken) {
    const lens = lensLists.get(cacheId)?.[index];
    if (!lens) return undefined;
    const resolved = ((await call(provider, 'resolveCodeLens', lens, token)) as CodeLens | undefined) ?? lens;
    return { index, range: fromRange(resolved.range), command: fromCommand(resolved.command) };
}

export async function provideEdits(provider: Provider, method: string, args: unknown[]): Promise<TextEditDto[]> {
    const edits = (await call(provider, method, ...args)) as TextEdit[] | undefined | null;
    return (edits ?? []).map(fromTextEdit);
}

export async function provideRename(provider: Provider, document: TextDocument, position: PositionDto, newName: string, token: CancellationToken): Promise<WorkspaceEditDto | undefined> {
    const edit = (await call(provider, 'provideRenameEdits', document, toPosition(position), newName, token)) as WorkspaceEdit | undefined | null;
    return edit ? fromWorkspaceEdit(edit) : undefined;
}

export async function prepareRename(provider: Provider, document: TextDocument, position: PositionDto, token: CancellationToken) {
    if (!provider.prepareRename) return undefined;
    const result = (await call(provider, 'prepareRename', document, toPosition(position), token)) as Range | { range: Range; placeholder: string } | undefined | null;
    if (!result) return undefined;
    if (result instanceof Range) return { range: fromRange(result), text: document.getText(result) };
    return { range: fromRange(result.range), text: result.placeholder };
}

interface SignatureLike {
    signatures: { label: string; documentation?: string | MarkdownString; activeParameter?: number; parameters: { label: string | [number, number]; documentation?: string | MarkdownString }[] }[];
    activeSignature: number;
    activeParameter: number;
}

export async function provideSignatureHelp(provider: Provider, document: TextDocument, position: PositionDto, context: { triggerKind: number; triggerCharacter?: string; isRetrigger: boolean }, token: CancellationToken) {
    const help = (await call(provider, 'provideSignatureHelp', document, toPosition(position), token, { ...context, activeSignatureHelp: undefined })) as SignatureLike | undefined | null;
    if (!help) return undefined;
    return {
        activeSignature: help.activeSignature,
        activeParameter: help.activeParameter,
        signatures: help.signatures.map((s) => ({
            label: s.label,
            documentation: fromDocumentation(s.documentation),
            activeParameter: s.activeParameter,
            parameters: s.parameters.map((p) => ({ label: p.label, documentation: fromDocumentation(p.documentation) })),
        })),
    };
}

export async function provideInlayHints(provider: Provider, document: TextDocument, range: RangeDto, token: CancellationToken) {
    const hints = ((await call(provider, 'provideInlayHints', document, toRange(range), token)) as InlayHint[] | undefined | null) ?? [];
    return hints.map((hint) => ({
        position: fromPosition(hint.position),
        label: typeof hint.label === 'string' ? hint.label : hint.label.map((part) => ({ label: part.value, tooltip: typeof part.tooltip === 'string' ? part.tooltip : part.tooltip?.value, location: part.location ? fromLocation(part.location) : undefined, command: fromCommand(part.command) })),
        kind: hint.kind,
        tooltip: typeof hint.tooltip === 'string' ? hint.tooltip : hint.tooltip?.value,
        paddingLeft: hint.paddingLeft,
        paddingRight: hint.paddingRight,
        textEdits: hint.textEdits?.map(fromTextEdit),
    }));
}

export async function provideColorPresentations(provider: Provider, document: TextDocument, color: { red: number; green: number; blue: number; alpha: number }, range: RangeDto, token: CancellationToken) {
    const vsColor = new Color(color.red, color.green, color.blue, color.alpha);
    const result = ((await call(provider, 'provideColorPresentations', vsColor, { document, range: toRange(range) }, token)) as ColorPresentation[] | undefined | null) ?? [];
    return result.map((presentation) => ({ label: presentation.label, textEdit: presentation.textEdit ? fromTextEdit(presentation.textEdit) : undefined, additionalTextEdits: presentation.additionalTextEdits?.map(fromTextEdit) }));
}

export async function provideSelectionRanges(provider: Provider, document: TextDocument, positions: PositionDto[], token: CancellationToken): Promise<RangeDto[][]> {
    type Node = { range: Range; parent?: Node };
    const result = ((await call(provider, 'provideSelectionRanges', document, positions.map(toPosition), token)) as Node[] | undefined | null) ?? [];
    return result.map((node) => {
        const chain: RangeDto[] = [];
        for (let current: Node | undefined = node; current; current = current.parent) chain.push(fromRange(current.range));
        return chain;
    });
}
