import * as monaco from 'monaco-editor';
import type { CommandDto, LocationLinkDto, MarkdownDto, PositionDto, TextEditDto } from '../dto';
import { RUN_HOST_COMMAND } from './commands';
import type { HostConnection } from './connection';
import { toMonacoRange } from './documents';

let nextCall = 1;

/** Asks the host for a provider result. Failures resolve to null so Monaco shows nothing instead of an error. */
export async function ask<T>(connection: HostConnection, handle: number, feature: string, model: monaco.editor.ITextModel, token: monaco.CancellationToken, ...args: unknown[]): Promise<T | null> {
    const callId = nextCall++;
    const cancel = token.onCancellationRequested(() => connection.rpc.notify('$cancel', callId));
    try {
        return await connection.rpc.request<T | null>('$provide', handle, callId, feature, model.uri.toString(), args);
    } catch (err) {
        if (!token.isCancellationRequested) console.warn(`extension ${feature} provider failed`, err);
        return null;
    } finally {
        cancel.dispose();
    }
}

export async function resolveCached<T>(connection: HostConnection, handle: number, feature: string, cacheId: number, index: number): Promise<T | null> {
    try {
        return await connection.rpc.request<T | null>('$resolve', handle, nextCall++, feature, cacheId, index);
    } catch (err) {
        console.warn(`extension ${feature} resolve failed`, err);
        return null;
    }
}

export function position(p: monaco.IPosition): PositionDto {
    return { line: p.lineNumber - 1, character: p.column - 1 };
}

export function markdown(dto: MarkdownDto): monaco.IMarkdownString;
export function markdown(dto: MarkdownDto | undefined): monaco.IMarkdownString | undefined;
export function markdown(dto: MarkdownDto | undefined): monaco.IMarkdownString | undefined {
    return dto ? { value: dto.value, isTrusted: dto.isTrusted, supportThemeIcons: dto.supportThemeIcons, supportHtml: dto.supportHtml } : undefined;
}

export function command(connection: HostConnection, dto: CommandDto | undefined): monaco.languages.Command | undefined {
    return dto ? { id: RUN_HOST_COMMAND, title: dto.title, tooltip: dto.tooltip, arguments: [connection.id, dto] } : undefined;
}

export function textEdit(edit: TextEditDto): monaco.languages.TextEdit {
    return { range: toMonacoRange(edit.range), text: edit.newText };
}

export function location(dto: LocationLinkDto): monaco.languages.LocationLink {
    return { uri: monaco.Uri.parse(dto.uri), range: toMonacoRange(dto.range), targetSelectionRange: dto.targetSelectionRange ? toMonacoRange(dto.targetSelectionRange) : undefined, originSelectionRange: dto.originSelectionRange ? toMonacoRange(dto.originSelectionRange) : undefined };
}

export type Registrar = (connection: HostConnection, handle: number, selector: monaco.languages.LanguageSelector, metadata: Record<string, unknown> | null) => monaco.IDisposable;
