import * as monaco from 'monaco-editor';
import { acquireDocument, releaseDocument } from '@/editor/documents';
import { executeCommand } from '@/lib/commands';
import { notify } from '@/workbench/notifications';
import { pathFromUri } from '@/lib/paths';
import type { LanguageClient } from '../client';
import { type CancellationLike, LspError } from '../connection';
import { fromUri, toLocation, toPosition } from '../convert';
import { applyWorkspaceEdit } from '../edits';
import { clientFor, clientList } from '../manager';
import type * as lsp from '../protocol';

export function textDocument(model: monaco.editor.ITextModel): { uri: string } {
    return { uri: fromUri(model.uri) };
}

/**
 * Sends a request for a model to the server that syncs it. Cancelled and failed requests resolve
 * to undefined, so Monaco shows no result instead of an error. Failures go to the Output channel.
 */
export async function ask<T>(server: string, model: monaco.editor.ITextModel, method: string, params: object, token?: CancellationLike): Promise<T | undefined> {
    const client = clientFor(server, model);
    if (!client) return undefined;
    try {
        return (await client.request<T | null>(method, { textDocument: textDocument(model), ...params }, token)) ?? undefined;
    } catch (err) {
        if ((err instanceof LspError && err.cancelled) || token?.isCancellationRequested) return undefined;
        client.log(`[Error] ${method} failed: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
    }
}

const EXECUTE = 'tiny-vsc.lsp.executeCommand';
const APPLY_EDIT = 'tiny-vsc.lsp.applyEdit';
const PASS_THROUGH: Record<string, true> = { 'editor.action.triggerSuggest': true, 'editor.action.triggerParameterHints': true, 'editor.action.rename': true };

function clientByKey(key: string): LanguageClient | undefined {
    return clientList().find((c) => c.key === key);
}

/** Runs an LSP command on its server, or as a Tiny VSC or Monaco command when the server does not own it. */
export async function runServerCommand(client: LanguageClient, command: lsp.Command): Promise<void> {
    const owned = client.provider<{ commands: string[] }>('executeCommandProvider', 'workspace/executeCommand')?.commands ?? [];
    if (owned.includes(command.command)) {
        try {
            await client.request('workspace/executeCommand', { command: command.command, arguments: command.arguments });
        } catch (err) {
            notify.error(`${command.title || command.command} failed: ${err instanceof Error ? err.message : String(err)}`, { source: client.name });
        }
        return;
    }
    if (command.command === 'editor.action.showReferences') {
        const [uri, position, locations] = (command.arguments ?? []) as [string, lsp.Position, lsp.Location[]];
        await executeCommand('editor.action.showReferences', monaco.Uri.parse(uri), toPosition(position), (locations ?? []).map(toLocation));
        return;
    }
    await executeCommand(command.command, ...(command.arguments ?? []));
}

/** Converts an LSP command into a Monaco command that runs on the right server. */
export function toMonacoCommand(client: LanguageClient, command: lsp.Command | undefined): monaco.languages.Command | undefined {
    if (!command) return undefined;
    if (Object.hasOwn(PASS_THROUGH, command.command)) return { id: command.command, title: command.title, arguments: command.arguments };
    return { id: EXECUTE, title: command.title, arguments: [client.key, command] };
}

/** A Monaco command that applies a WorkspaceEdit through Tiny VSC, which can load and change closed files. */
export function applyEditCommand(client: LanguageClient, title: string, edit: lsp.WorkspaceEdit, then?: lsp.Command): monaco.languages.Command {
    return { id: APPLY_EDIT, title, arguments: [client.key, edit, then] };
}

export function registerMonacoCommands(): void {
    monaco.editor.registerCommand(EXECUTE, (_accessor, key: string, command: lsp.Command) => {
        const client = clientByKey(key);
        return client ? runServerCommand(client, command) : undefined;
    });
    monaco.editor.registerCommand(APPLY_EDIT, async (_accessor, key: string, edit: lsp.WorkspaceEdit, then?: lsp.Command) => {
        await applyWorkspaceEdit(edit);
        const client = clientByKey(key);
        if (client && then) await runServerCommand(client, then);
    });
}

const PRELOAD_LIMIT = 40;
const preloaded: string[] = [];

/**
 * Loads documents for locations in files that are not open, so Monaco's peek views and hover previews
 * can show them. The oldest preloaded documents are released when there are too many.
 */
export async function preload(uris: monaco.Uri[]): Promise<void> {
    const paths = [...new Set(uris.filter((u) => u.scheme === 'file' && !monaco.editor.getModel(u)).map((u) => u.fsPath))].slice(0, PRELOAD_LIMIT);
    await Promise.all(
        paths.map(async (path) => {
            try {
                await acquireDocument(path);
                preloaded.push(path);
            } catch (err) {
                // Binary or deleted files cannot be previewed, and navigating to them still works.
                console.debug(`cannot preload ${path}`, err);
            }
        }),
    );
    while (preloaded.length > PRELOAD_LIMIT) releaseDocument(preloaded.shift() as string);
}

export function uriOf(uri: string): monaco.Uri {
    return monaco.Uri.file(pathFromUri(uri));
}
