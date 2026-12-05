import type { DiagnosticDto, LocationDto, MarkdownDto, PositionDto, RangeDto, TextEditDto, WorkspaceEditDto, WorkspaceEditEntryDto } from '../dto';
import { type Diagnostic, Location, MarkdownString, Position, Range, SnippetString, SnippetTextEdit, type TextEdit, type WorkspaceEdit, workspaceEditEntries } from './types';
import { isUriJson, Uri } from './uri';

export function toPosition(dto: PositionDto): Position {
    return new Position(dto.line, dto.character);
}

export function fromPosition(position: Position | PositionDto): PositionDto {
    return { line: position.line, character: position.character };
}

export function toRange(dto: RangeDto): Range {
    return new Range(toPosition(dto.start), toPosition(dto.end));
}

export function fromRange(range: Range | RangeDto): RangeDto {
    return { start: fromPosition(range.start), end: fromPosition(range.end) };
}

export function toUri(dto: string): Uri {
    return Uri.parse(dto);
}

export function fromLocation(location: Location | { uri: Uri; range: Range }): LocationDto {
    return { uri: location.uri.toString(), range: fromRange(location.range) };
}

export function toLocation(dto: LocationDto): Location {
    return new Location(toUri(dto.uri), toRange(dto.range));
}

type MarkedString = MarkdownString | string | { language: string; value: string };

export function fromMarkdown(value: MarkedString): MarkdownDto {
    if (typeof value === 'string') return { value };
    if ('language' in value) return { value: `\`\`\`${value.language}\n${value.value}\n\`\`\`` };
    return { value: value.value, isTrusted: value.isTrusted === true, supportThemeIcons: value.supportThemeIcons, supportHtml: value.supportHtml };
}

/** Plain strings in documentation fields are text, so they are escaped into Markdown. */
export function fromDocumentation(value: string | MarkdownString | undefined): MarkdownDto | undefined {
    if (value === undefined) return undefined;
    if (typeof value === 'string') return { value: new MarkdownString().appendText(value).value };
    return fromMarkdown(value);
}

export function fromTextEdit(edit: TextEdit | SnippetTextEdit): TextEditDto {
    if (edit instanceof SnippetTextEdit) return { range: fromRange(edit.range), newText: edit.snippet.value, snippet: true };
    return { range: fromRange(edit.range), newText: edit.newText };
}

export function fromDiagnostic(diagnostic: Diagnostic): DiagnosticDto {
    const code = diagnostic.code;
    const codeValue = code === undefined ? undefined : typeof code === 'object' ? String(code.value) : String(code);
    return {
        range: fromRange(diagnostic.range),
        message: diagnostic.message,
        severity: diagnostic.severity,
        source: diagnostic.source,
        code: codeValue,
        codeHref: typeof code === 'object' ? code.target.toString() : undefined,
        tags: diagnostic.tags,
        related: diagnostic.relatedInformation?.map((r) => ({ location: fromLocation(r.location), message: r.message })),
    };
}

function base64(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

export function fromWorkspaceEdit(edit: WorkspaceEdit): WorkspaceEditDto {
    const entries = workspaceEditEntries(edit).map((entry): WorkspaceEditEntryDto => {
        switch (entry.kind) {
            case 'text':
                return { kind: 'text', uri: entry.uri.toString(), edit: fromTextEdit(entry.edit) };
            case 'create':
                return { kind: 'create', uri: entry.uri.toString(), overwrite: entry.options?.overwrite, ignoreIfExists: entry.options?.ignoreIfExists, contents: entry.options?.contents ? base64(entry.options.contents) : undefined };
            case 'delete':
                return { kind: 'delete', uri: entry.uri.toString(), recursive: entry.options?.recursive, ignoreIfNotExists: entry.options?.ignoreIfNotExists };
            case 'rename':
                return { kind: 'rename', from: entry.from.toString(), to: entry.to.toString(), overwrite: entry.options?.overwrite };
        }
    });
    return { entries };
}

export function snippetOrText(value: string | SnippetString | undefined): { text?: string; snippet: boolean } {
    if (value instanceof SnippetString || SnippetString.isSnippetString(value)) return { text: value.value, snippet: true };
    return { text: value, snippet: false };
}

let treeElementResolver: (viewId: string, handle: string) => unknown = () => undefined;

export function setTreeElementResolver(resolver: (viewId: string, handle: string) => unknown): void {
    treeElementResolver = resolver;
}

function reviveArg(arg: unknown): unknown {
    if (isUriJson(arg)) return Uri.revive(arg);
    if (typeof arg === 'object' && arg !== null && '$treeItem' in arg) {
        const ref = arg.$treeItem as { viewId: string; handle: string };
        return treeElementResolver(ref.viewId, ref.handle);
    }
    if (Array.isArray(arg)) return arg.map(reviveArg);
    return arg;
}

/** Turns command arguments that crossed from the window back into Uris and tree elements. */
export function reviveArgs(args: unknown[]): unknown[] {
    return args.map(reviveArg);
}
