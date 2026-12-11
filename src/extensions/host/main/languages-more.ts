import * as monaco from 'monaco-editor';
import type { DiagnosticDto, LocationDto, MarkdownDto, PositionDto, RangeDto, TextEditDto } from '../dto';
import type { HostConnection } from './connection';
import { toMonacoRange, toRangeDto } from './documents';
import { CORE_REGISTRARS, toSelector } from './languages';
import { disposeProviderEvents, fireProviderChanged, providerChanged } from './languages-events';
import { FEATURE_REGISTRARS } from './languages-features';
import { ask, command, markdown, position, type Registrar, textEdit } from './provider-utils';

interface SignatureHelpDto {
    activeSignature: number;
    activeParameter: number;
    signatures: { label: string; documentation?: MarkdownDto; activeParameter?: number; parameters: { label: string | [number, number]; documentation?: MarkdownDto }[] }[];
}

interface InlayHintDto {
    position: PositionDto;
    label: string | { label: string; tooltip?: string; location?: LocationDto; command?: { id: string; title: string; cacheId?: number } }[];
    kind?: number;
    tooltip?: string;
    paddingLeft?: boolean;
    paddingRight?: boolean;
    textEdits?: TextEditDto[];
}

const FOLDING_KINDS: Record<number, monaco.languages.FoldingRangeKind> = { 1: monaco.languages.FoldingRangeKind.Comment, 2: monaco.languages.FoldingRangeKind.Imports, 3: monaco.languages.FoldingRangeKind.Region };

function signatureHelp(c: HostConnection, h: number, s: monaco.languages.LanguageSelector, m: Record<string, unknown> | null): monaco.IDisposable {
    return monaco.languages.registerSignatureHelpProvider(s, {
        signatureHelpTriggerCharacters: (m?.triggerCharacters as string[] | undefined) ?? [],
        signatureHelpRetriggerCharacters: (m?.retriggerCharacters as string[] | undefined) ?? [],
        provideSignatureHelp: async (model, at, token, context) => {
            const help = await ask<SignatureHelpDto>(c, h, 'signatureHelp', model, token, position(at), { triggerKind: context.triggerKind, triggerCharacter: context.triggerCharacter, isRetrigger: context.isRetrigger });
            if (!help) return undefined;
            const value: monaco.languages.SignatureHelp = {
                activeSignature: help.activeSignature,
                activeParameter: help.activeParameter,
                signatures: help.signatures.map((sig) => ({ label: sig.label, documentation: markdown(sig.documentation), activeParameter: sig.activeParameter, parameters: sig.parameters.map((p) => ({ label: p.label, documentation: markdown(p.documentation) })) })),
            };
            return { value, dispose: () => undefined };
        },
    });
}

function inlayHints(c: HostConnection, h: number, s: monaco.languages.LanguageSelector): monaco.IDisposable {
    return monaco.languages.registerInlayHintsProvider(s, {
        onDidChangeInlayHints: providerChanged(c, h),
        provideInlayHints: async (model, range, token) => {
            const hints = (await ask<InlayHintDto[]>(c, h, 'inlayHints', model, token, toRangeDto(range))) ?? [];
            return {
                hints: hints.map((hint) => ({
                    position: { lineNumber: hint.position.line + 1, column: hint.position.character + 1 },
                    label: typeof hint.label === 'string' ? hint.label : hint.label.map((part) => ({ label: part.label, tooltip: part.tooltip, command: command(c, part.command), location: part.location ? { uri: monaco.Uri.parse(part.location.uri), range: toMonacoRange(part.location.range) } : undefined })),
                    kind: hint.kind,
                    tooltip: hint.tooltip,
                    paddingLeft: hint.paddingLeft,
                    paddingRight: hint.paddingRight,
                    textEdits: hint.textEdits?.map(textEdit),
                })),
                dispose: () => undefined,
            };
        },
    });
}

function colors(c: HostConnection, h: number, s: monaco.languages.LanguageSelector): monaco.IDisposable {
    return monaco.languages.registerColorProvider(s, {
        provideDocumentColors: async (model, token) => ((await ask<{ range: RangeDto; color: monaco.languages.IColor }[]>(c, h, 'documentColor', model, token)) ?? []).map((item) => ({ range: toMonacoRange(item.range), color: item.color })),
        provideColorPresentations: async (model, info, token) =>
            ((await ask<{ label: string; textEdit?: TextEditDto; additionalTextEdits?: TextEditDto[] }[]>(c, h, 'colorPresentation', model, token, info.color, toRangeDto(info.range))) ?? []).map((p) => ({
                label: p.label,
                textEdit: p.textEdit ? textEdit(p.textEdit) : undefined,
                additionalTextEdits: p.additionalTextEdits?.map(textEdit),
            })),
    });
}

const MORE_REGISTRARS: Record<string, Registrar> = {
    signatureHelp,
    inlayHints: (c, h, s) => inlayHints(c, h, s),
    documentColor: (c, h, s) => colors(c, h, s),
    foldingRange: (c, h, s) => {
        const provider: monaco.languages.FoldingRangeProvider = {
            onDidChange: (listener) => providerChanged(c, h)(() => listener(provider)),
            provideFoldingRanges: async (model, _context, token) => ((await ask<{ start: number; end: number; kind?: number }[]>(c, h, 'foldingRange', model, token)) ?? []).map((r) => ({ start: r.start + 1, end: r.end + 1, kind: r.kind ? FOLDING_KINDS[r.kind] : undefined })),
        };
        return monaco.languages.registerFoldingRangeProvider(s, provider);
    },
    documentLink: (c, h, s) =>
        monaco.languages.registerLinkProvider(s, {
            provideLinks: async (model, token) => ({ links: ((await ask<{ range: RangeDto; url?: string; tooltip?: string }[]>(c, h, 'documentLink', model, token)) ?? []).map((l) => ({ range: toMonacoRange(l.range), url: l.url, tooltip: l.tooltip })) }),
        }),
    selectionRange: (c, h, s) =>
        monaco.languages.registerSelectionRangeProvider(s, {
            provideSelectionRanges: async (model, positions, token) => ((await ask<RangeDto[][]>(c, h, 'selectionRange', model, token, positions.map(position))) ?? []).map((chain) => chain.map((r) => ({ range: toMonacoRange(r) }))),
        }),
};

const SEVERITY = [monaco.MarkerSeverity.Error, monaco.MarkerSeverity.Warning, monaco.MarkerSeverity.Info, monaco.MarkerSeverity.Hint];

function marker(dto: DiagnosticDto): monaco.editor.IMarkerData {
    return {
        ...toMonacoRange(dto.range),
        severity: SEVERITY[dto.severity] ?? monaco.MarkerSeverity.Error,
        message: dto.message,
        source: dto.source,
        code: dto.code && dto.codeHref ? { value: dto.code, target: monaco.Uri.parse(dto.codeHref) } : dto.code,
        tags: dto.tags,
        relatedInformation: dto.related?.map((r) => ({ resource: monaco.Uri.parse(r.location.uri), message: r.message, ...toMonacoRange(r.location.range) })),
    };
}

/** Diagnostics by owner and URI. Files without a model get their markers when they open. */
const diagnostics = new Map<string, Map<string, monaco.editor.IMarkerData[]>>();

function setDiagnostics(owner: string, entries: [string, DiagnosticDto[]][]) {
    const byUri = diagnostics.get(owner) ?? new Map<string, monaco.editor.IMarkerData[]>();
    diagnostics.set(owner, byUri);
    for (const [uri, list] of entries) {
        const markers = list.map(marker);
        if (markers.length) byUri.set(uri, markers);
        else byUri.delete(uri);
        const model = monaco.editor.getModel(monaco.Uri.parse(uri));
        if (model) monaco.editor.setModelMarkers(model, owner, markers);
    }
}

/** Removes the markers of every diagnostic owner whose name starts with `prefix`. */
function clearDiagnostics(prefix: string) {
    for (const [owner, byUri] of [...diagnostics]) {
        if (!owner.startsWith(prefix)) continue;
        for (const uri of byUri.keys()) {
            const model = monaco.editor.getModel(monaco.Uri.parse(uri));
            if (model) monaco.editor.setModelMarkers(model, owner, []);
        }
        diagnostics.delete(owner);
    }
}

/** Applies stored diagnostics to documents as they open. Runs once. */
export function watchDiagnosticModels(): void {
    monaco.editor.onDidCreateModel((model) => {
        for (const [owner, byUri] of diagnostics) {
            const markers = byUri.get(model.uri.toString());
            if (markers) monaco.editor.setModelMarkers(model, owner, markers);
        }
    });
}

function revive(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(revive);
    if (value && typeof value === 'object') {
        if ('$regex' in value && typeof value.$regex === 'string') return new RegExp(value.$regex, 'flags' in value && typeof value.flags === 'string' ? value.flags : '');
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, revive(v)]));
    }
    return value;
}

export function installLanguages(connection: HostConnection): void {
    const registrations = new Map<number, monaco.IDisposable>();
    const configurations: monaco.IDisposable[] = [];
    connection.rpc.handle('$registerProvider', (handle: number, feature: string, selector: Parameters<typeof toSelector>[0], metadata: Record<string, unknown> | null) => {
        const register = CORE_REGISTRARS[feature] ?? MORE_REGISTRARS[feature] ?? FEATURE_REGISTRARS[feature];
        if (register) registrations.set(handle, register(connection, handle, toSelector(selector), metadata));
    });
    connection.rpc.handle('$unregisterProvider', (handle: number) => {
        registrations.get(handle)?.dispose();
        registrations.delete(handle);
        disposeProviderEvents(connection, handle);
    });
    connection.rpc.handle('$providerChanged', (handle: number) => fireProviderChanged(connection, handle));
    connection.rpc.handle('$setDiagnostics', (owner: string, entries: [string, DiagnosticDto[]][]) => setDiagnostics(`ext:${connection.id}:${owner}`, entries));
    connection.rpc.handle('$getLanguages', () => monaco.languages.getLanguages().map((l) => l.id));
    connection.rpc.handle('$setLanguageConfiguration', (languageId: string, configuration: unknown) => {
        configurations.push(monaco.languages.setLanguageConfiguration(languageId, revive(configuration) as monaco.languages.LanguageConfiguration));
    });
    connection.onDispose(() => {
        for (const registration of registrations.values()) registration.dispose();
        registrations.clear();
        for (const configuration of configurations.splice(0)) configuration.dispose();
        clearDiagnostics(`ext:${connection.id}:`);
        disposeProviderEvents(connection);
    });
}
