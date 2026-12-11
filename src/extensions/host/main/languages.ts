import * as monaco from 'monaco-editor';
import type { DiagnosticDto, LocationLinkDto, MarkdownDto, RangeDto, TextEditDto, WorkspaceEditDto } from '../dto';
import type { CodeActionDto, CompletionItemDto, DocumentSymbolDto } from '../runtime/providers';
import type { HostConnection } from './connection';
import { toMonacoRange, toRangeDto } from './documents';
import { APPLY_EDIT_COMMAND, preloadEditTargets } from './edits';
import { providerChanged } from './languages-events';
import { ask, command, location, markdown, position, type Registrar, resolveCached, textEdit } from './provider-utils';

type Filter = { language?: string; scheme?: string; pattern?: string | { base: string; pattern: string } };

const KIND_NAMES = ['Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter', 'User', 'Issue'] as const;

function completionKind(kind: number | undefined): monaco.languages.CompletionItemKind {
    const name = KIND_NAMES[kind ?? 9] ?? 'Property';
    return monaco.languages.CompletionItemKind[name];
}

function completionItem(connection: HostConnection, item: CompletionItemDto, model: monaco.editor.ITextModel, at: monaco.Position): monaco.languages.CompletionItem & { index: number } {
    const word = model.getWordUntilPosition(at);
    const fallback = new monaco.Range(at.lineNumber, word.startColumn, at.lineNumber, at.column);
    const range = item.range === undefined ? fallback : 'inserting' in item.range ? { insert: toMonacoRange(item.range.inserting), replace: toMonacoRange(item.range.replacing) } : toMonacoRange(item.range);
    return {
        index: item.index,
        label: item.labelDetail || item.labelDescription ? { label: item.label, detail: item.labelDetail, description: item.labelDescription } : item.label,
        kind: completionKind(item.kind),
        tags: item.tags,
        detail: item.detail,
        documentation: markdown(item.documentation),
        sortText: item.sortText,
        filterText: item.filterText,
        preselect: item.preselect,
        insertText: item.insertText ?? item.label,
        insertTextRules: (item.snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : 0) | (item.keepWhitespace ? monaco.languages.CompletionItemInsertTextRule.KeepWhitespace : 0),
        range,
        commitCharacters: item.commitCharacters,
        additionalTextEdits: item.additionalTextEdits?.map(textEdit),
        command: command(connection, item.command),
    };
}

function completionProvider(connection: HostConnection, handle: number, metadata: { triggerCharacters?: string[] } | null): monaco.languages.CompletionItemProvider {
    const cacheIds = new WeakMap<object, number>();
    return {
        triggerCharacters: metadata?.triggerCharacters?.filter((c): c is string => typeof c === 'string'),
        provideCompletionItems: async (model, at, context, token) => {
            const result = await ask<{ cacheId: number; incomplete: boolean; items: CompletionItemDto[] }>(connection, handle, 'completion', model, token, position(at), { triggerKind: context.triggerKind, triggerCharacter: context.triggerCharacter });
            if (!result) return undefined;
            const suggestions = result.items.map((item) => completionItem(connection, item, model, at));
            for (const suggestion of suggestions) cacheIds.set(suggestion, result.cacheId);
            return { suggestions, incomplete: result.incomplete };
        },
        resolveCompletionItem: async (item) => {
            const cacheId = cacheIds.get(item);
            const withIndex = item as monaco.languages.CompletionItem & { index: number };
            if (cacheId === undefined) return item;
            const resolved = await resolveCached<CompletionItemDto>(connection, handle, 'completion', cacheId, withIndex.index);
            if (!resolved) return item;
            return { ...item, detail: resolved.detail ?? item.detail, documentation: markdown(resolved.documentation) ?? item.documentation, additionalTextEdits: resolved.additionalTextEdits?.map(textEdit) ?? item.additionalTextEdits };
        },
    };
}

function symbol(dto: DocumentSymbolDto): monaco.languages.DocumentSymbol {
    return { name: dto.name, detail: dto.detail, kind: dto.kind, tags: dto.tags ?? [], range: toMonacoRange(dto.range), selectionRange: toMonacoRange(dto.selectionRange), containerName: dto.containerName, children: dto.children.map(symbol) };
}

const SEVERITY_TO_MARKER = [monaco.MarkerSeverity.Error, monaco.MarkerSeverity.Warning, monaco.MarkerSeverity.Info, monaco.MarkerSeverity.Hint];

function markerToDiagnostic(marker: monaco.editor.IMarkerData): DiagnosticDto {
    const severity = SEVERITY_TO_MARKER.indexOf(marker.severity);
    const code = typeof marker.code === 'object' ? marker.code.value : marker.code;
    return { range: toRangeDto(marker), message: marker.message, severity: severity === -1 ? 0 : severity, source: marker.source, code, tags: marker.tags };
}

function codeActionProvider(connection: HostConnection, handle: number): monaco.languages.CodeActionProvider {
    return {
        provideCodeActions: async (model, range, context, token) => {
            const ctx = { diagnostics: context.markers.map(markerToDiagnostic), only: context.only, triggerKind: context.trigger };
            const actions = (await ask<CodeActionDto[]>(connection, handle, 'codeAction', model, token, toRangeDto(range), ctx)) ?? [];
            return {
                actions: actions.map((action) => ({
                    title: action.title,
                    kind: action.kind,
                    isPreferred: action.isPreferred,
                    disabled: action.disabled,
                    diagnostics: action.diagnostics?.map((i) => context.markers[i]).filter(Boolean),
                    command: action.edit ? { id: APPLY_EDIT_COMMAND, title: action.title, arguments: [connection.id, action.edit, action.command] } : command(connection, action.command),
                })),
                dispose: () => undefined,
            };
        },
    };
}

function codeLensProvider(connection: HostConnection, handle: number): monaco.languages.CodeLensProvider {
    type Lens = { index: number; range: RangeDto; command?: { id: string; title: string; cacheId?: number } };
    const cacheIds = new WeakMap<object, number>();
    const provider: monaco.languages.CodeLensProvider = {
        onDidChange: (listener) => providerChanged(connection, handle)(() => listener(provider)),
        provideCodeLenses: async (model, token) => {
            const result = await ask<{ cacheId: number; lenses: Lens[] }>(connection, handle, 'codeLens', model, token);
            if (!result) return undefined;
            const lenses = result.lenses.map((lens) => ({ id: String(lens.index), range: toMonacoRange(lens.range), command: command(connection, lens.command) }));
            for (const lens of lenses) cacheIds.set(lens, result.cacheId);
            return { lenses, dispose: () => undefined };
        },
        resolveCodeLens: async (_model, lens) => {
            const cacheId = cacheIds.get(lens);
            if (cacheId === undefined || lens.command) return lens;
            const resolved = await resolveCached<Lens>(connection, handle, 'codeLens', cacheId, Number(lens.id));
            return resolved ? { ...lens, command: command(connection, resolved.command) } : lens;
        },
    };
    return provider;
}

async function workspaceEdit(dto: WorkspaceEditDto | null): Promise<monaco.languages.WorkspaceEdit | undefined> {
    if (!dto) return undefined;
    await preloadEditTargets(dto);
    const edits: monaco.languages.IWorkspaceTextEdit[] = [];
    for (const entry of dto.entries) if (entry.kind === 'text') edits.push({ resource: monaco.Uri.parse(entry.uri), textEdit: textEdit(entry.edit), versionId: undefined });
    return { edits };
}

function navigation(connection: HostConnection, handle: number, feature: string) {
    return async (model: monaco.editor.ITextModel, at: monaco.Position, token: monaco.CancellationToken) => ((await ask<LocationLinkDto[]>(connection, handle, feature, model, token, position(at))) ?? []).map(location);
}

export const CORE_REGISTRARS: Record<string, Registrar> = {
    completion: (c, h, s, m) => monaco.languages.registerCompletionItemProvider(s, completionProvider(c, h, m as { triggerCharacters?: string[] } | null)),
    hover: (c, h, s) =>
        monaco.languages.registerHoverProvider(s, {
            provideHover: async (model, at, token) => {
                const hover = await ask<{ contents: MarkdownDto[]; range?: RangeDto }>(c, h, 'hover', model, token, position(at));
                return hover ? { contents: hover.contents.map((m) => markdown(m)), range: hover.range ? toMonacoRange(hover.range) : undefined } : undefined;
            },
        }),
    definition: (c, h, s) => monaco.languages.registerDefinitionProvider(s, { provideDefinition: navigation(c, h, 'definition') }),
    declaration: (c, h, s) => monaco.languages.registerDeclarationProvider(s, { provideDeclaration: navigation(c, h, 'declaration') }),
    typeDefinition: (c, h, s) => monaco.languages.registerTypeDefinitionProvider(s, { provideTypeDefinition: navigation(c, h, 'typeDefinition') }),
    implementation: (c, h, s) => monaco.languages.registerImplementationProvider(s, { provideImplementation: navigation(c, h, 'implementation') }),
    references: (c, h, s) =>
        monaco.languages.registerReferenceProvider(s, {
            provideReferences: async (model, at, context, token) => ((await ask<LocationLinkDto[]>(c, h, 'references', model, token, position(at), context)) ?? []).map(location),
        }),
    documentSymbol: (c, h, s) => monaco.languages.registerDocumentSymbolProvider(s, { provideDocumentSymbols: async (model, token) => ((await ask<DocumentSymbolDto[]>(c, h, 'documentSymbol', model, token)) ?? []).map(symbol) }),
    documentHighlight: (c, h, s) =>
        monaco.languages.registerDocumentHighlightProvider(s, {
            provideDocumentHighlights: async (model, at, token) => ((await ask<{ range: RangeDto; kind: number }[]>(c, h, 'documentHighlight', model, token, position(at))) ?? []).map((d) => ({ range: toMonacoRange(d.range), kind: d.kind })),
        }),
    codeAction: (c, h, s) => monaco.languages.registerCodeActionProvider(s, codeActionProvider(c, h)),
    codeLens: (c, h, s) => monaco.languages.registerCodeLensProvider(s, codeLensProvider(c, h)),
    formatting: (c, h, s) => monaco.languages.registerDocumentFormattingEditProvider(s, { provideDocumentFormattingEdits: async (model, options, token) => ((await ask<TextEditDto[]>(c, h, 'formatting', model, token, options)) ?? []).map(textEdit) }),
    rangeFormatting: (c, h, s) =>
        monaco.languages.registerDocumentRangeFormattingEditProvider(s, {
            provideDocumentRangeFormattingEdits: async (model, range, options, token) => ((await ask<TextEditDto[]>(c, h, 'rangeFormatting', model, token, toRangeDto(range), options)) ?? []).map(textEdit),
        }),
    onTypeFormatting: (c, h, s, m) =>
        monaco.languages.registerOnTypeFormattingEditProvider(s, {
            autoFormatTriggerCharacters: ((m?.triggerCharacters as string[] | undefined) ?? []).filter(Boolean),
            provideOnTypeFormattingEdits: async (model, at, ch, options, token) => ((await ask<TextEditDto[]>(c, h, 'onTypeFormatting', model, token, position(at), ch, options)) ?? []).map(textEdit),
        }),
    rename: (c, h, s) =>
        monaco.languages.registerRenameProvider(s, {
            provideRenameEdits: async (model, at, newName, token) => workspaceEdit(await ask<WorkspaceEditDto>(c, h, 'rename', model, token, position(at), newName)),
            resolveRenameLocation: async (model, at, token) => {
                const result = await ask<{ range: RangeDto; text: string }>(c, h, 'prepareRename', model, token, position(at));
                if (result) return { range: toMonacoRange(result.range), text: result.text };
                const word = model.getWordAtPosition(at);
                return word ? { range: new monaco.Range(at.lineNumber, word.startColumn, at.lineNumber, word.endColumn), text: word.word } : { range: new monaco.Range(at.lineNumber, at.column, at.lineNumber, at.column), text: '', rejectReason: 'Nothing to rename here' };
            },
        }),
};

export function toSelector(filters: Filter[]): monaco.languages.LanguageSelector {
    return filters.map((f) => ({ language: f.language, scheme: f.scheme, pattern: f.pattern }));
}
