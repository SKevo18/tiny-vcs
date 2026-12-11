import * as monaco from 'monaco-editor';
import { fileUri, pathFromUri } from '@/lib/paths';
import type * as lsp from './protocol';

export function toUri(uri: string): monaco.Uri {
    return uri.startsWith('file:') ? monaco.Uri.file(pathFromUri(uri)) : monaco.Uri.parse(uri);
}

export function fromUri(uri: monaco.Uri): string {
    return uri.scheme === 'file' ? fileUri(uri.fsPath) : uri.toString();
}

export function toPosition(position: lsp.Position): monaco.IPosition {
    return { lineNumber: position.line + 1, column: position.character + 1 };
}

export function fromPosition(position: monaco.IPosition): lsp.Position {
    return { line: position.lineNumber - 1, character: position.column - 1 };
}

export function toRange(range: lsp.Range): monaco.IRange {
    return { startLineNumber: range.start.line + 1, startColumn: range.start.character + 1, endLineNumber: range.end.line + 1, endColumn: range.end.character + 1 };
}

export function fromRange(range: monaco.IRange): lsp.Range {
    return { start: { line: range.startLineNumber - 1, character: range.startColumn - 1 }, end: { line: range.endLineNumber - 1, character: range.endColumn - 1 } };
}

export function toTextEdit(edit: lsp.TextEdit): monaco.languages.TextEdit {
    return { range: toRange(edit.range), text: edit.newText };
}

export function toMarkdown(content: string | lsp.MarkupContent | lsp.MarkedString | undefined): monaco.IMarkdownString | undefined {
    if (content === undefined || content === null) return undefined;
    if (typeof content === 'string') return { value: content };
    if ('kind' in content) return { value: content.kind === 'markdown' ? content.value : `\`\`\`\n${content.value}\n\`\`\`` };
    return { value: `\`\`\`${content.language}\n${content.value}\n\`\`\`` };
}

export function toDocumentation(content: string | lsp.MarkupContent | undefined): string | monaco.IMarkdownString | undefined {
    if (content === undefined || typeof content === 'string') return content;
    return content.kind === 'markdown' ? { value: content.value } : content.value;
}

export function hoverContents(contents: lsp.Hover['contents']): monaco.IMarkdownString[] {
    const list = Array.isArray(contents) ? contents : [contents];
    return list.map(toMarkdown).filter((m): m is monaco.IMarkdownString => m !== undefined && m.value.trim() !== '');
}

export function toLocation(location: lsp.Location | lsp.LocationLink): monaco.languages.Location & Partial<monaco.languages.LocationLink> {
    if ('targetUri' in location) {
        return {
            uri: toUri(location.targetUri),
            range: toRange(location.targetSelectionRange),
            targetSelectionRange: toRange(location.targetSelectionRange),
            originSelectionRange: location.originSelectionRange ? toRange(location.originSelectionRange) : undefined,
        };
    }
    return { uri: toUri(location.uri), range: toRange(location.range) };
}

export function toLocations(result: lsp.Location | lsp.Location[] | lsp.LocationLink[] | null): monaco.languages.LocationLink[] {
    if (!result) return [];
    return (Array.isArray(result) ? result : [result]).map(toLocation);
}

const SEVERITY: Record<number, monaco.MarkerSeverity> = {
    1: monaco.MarkerSeverity.Error,
    2: monaco.MarkerSeverity.Warning,
    3: monaco.MarkerSeverity.Info,
    4: monaco.MarkerSeverity.Hint,
};

export function toMarker(diagnostic: lsp.Diagnostic): monaco.editor.IMarkerData {
    const range = toRange(diagnostic.range);
    const code = diagnostic.code === undefined ? undefined : String(diagnostic.code);
    return {
        ...range,
        severity: SEVERITY[diagnostic.severity ?? 1] ?? monaco.MarkerSeverity.Error,
        message: diagnostic.message,
        source: diagnostic.source,
        code: code && diagnostic.codeDescription?.href ? { value: code, target: monaco.Uri.parse(diagnostic.codeDescription.href) } : code,
        tags: diagnostic.tags?.map((t) => (t === 1 ? monaco.MarkerTag.Unnecessary : monaco.MarkerTag.Deprecated)),
        relatedInformation: diagnostic.relatedInformation?.map((info) => ({ resource: toUri(info.location.uri), message: info.message, ...toRange(info.location.range) })),
    };
}

const SYMBOL_ICONS = [
    'file',
    'module',
    'namespace',
    'package',
    'class',
    'method',
    'property',
    'field',
    'constructor',
    'enum',
    'interface',
    'function',
    'variable',
    'constant',
    'string',
    'number',
    'boolean',
    'array',
    'object',
    'key',
    'null',
    'enum-member',
    'struct',
    'event',
    'operator',
    'type-parameter',
];

/** Codicon name for an LSP SymbolKind, like `symbol-class`. */
export function symbolIcon(kind: number): string {
    return `symbol-${SYMBOL_ICONS[kind - 1] ?? 'misc'}`;
}

/** LSP SymbolKind values are Monaco's plus one. */
export function toSymbolKind(kind: number): monaco.languages.SymbolKind {
    return Math.max(0, kind - 1);
}

const K = monaco.languages.CompletionItemKind;
const COMPLETION_KINDS: monaco.languages.CompletionItemKind[] = [
    K.Text,
    K.Method,
    K.Function,
    K.Constructor,
    K.Field,
    K.Variable,
    K.Class,
    K.Interface,
    K.Module,
    K.Property,
    K.Unit,
    K.Value,
    K.Enum,
    K.Keyword,
    K.Snippet,
    K.Color,
    K.File,
    K.Reference,
    K.Folder,
    K.EnumMember,
    K.Constant,
    K.Struct,
    K.Event,
    K.Operator,
    K.TypeParameter,
];

export function toCompletionKind(kind: number | undefined): monaco.languages.CompletionItemKind {
    return COMPLETION_KINDS[(kind ?? 1) - 1] ?? K.Property;
}

export function toDocumentSymbol(symbol: lsp.DocumentSymbol): monaco.languages.DocumentSymbol {
    return {
        name: symbol.name,
        detail: symbol.detail ?? '',
        kind: toSymbolKind(symbol.kind),
        tags: symbol.tags?.includes(1) || symbol.deprecated ? [monaco.languages.SymbolTag.Deprecated] : [],
        range: toRange(symbol.range),
        selectionRange: toRange(symbol.selectionRange),
        children: symbol.children?.map(toDocumentSymbol),
    };
}

/** Converts flat SymbolInformation results into a tree by range containment. */
export function symbolsToTree(symbols: lsp.SymbolInformation[]): lsp.DocumentSymbol[] {
    const roots: lsp.DocumentSymbol[] = [];
    const stack: lsp.DocumentSymbol[] = [];
    const start = (s: lsp.SymbolInformation) => (s.location as lsp.Location).range.start;
    const sorted = symbols.filter((s) => 'range' in s.location).toSorted((a, b) => start(a).line - start(b).line || start(a).character - start(b).character);
    for (const info of sorted) {
        const range = (info.location as lsp.Location).range;
        const node: lsp.DocumentSymbol = { name: info.name, kind: info.kind, detail: info.containerName, range, selectionRange: range, children: [] };
        while (stack.length > 0 && !contains((stack.at(-1) as lsp.DocumentSymbol).range, range)) stack.pop();
        const parent = stack.at(-1);
        if (parent) parent.children?.push(node);
        else roots.push(node);
        stack.push(node);
    }
    return roots;
}

function contains(outer: lsp.Range, inner: lsp.Range): boolean {
    const before = (a: lsp.Position, b: lsp.Position) => a.line < b.line || (a.line === b.line && a.character <= b.character);
    return before(outer.start, inner.start) && before(inner.end, outer.end);
}

export function isDocumentSymbols(result: lsp.DocumentSymbol[] | lsp.SymbolInformation[]): result is lsp.DocumentSymbol[] {
    return result.length === 0 || 'selectionRange' in result[0];
}
