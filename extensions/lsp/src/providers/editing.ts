import * as monaco from 'monaco-editor';
import type { LanguageClient } from '../client';
import { fromPosition, fromRange, toRange, toTextEdit } from '../convert';
import { diagnosticsForMarkers } from '../diagnostics';
import { editTargetsLoaded, toMonacoWorkspaceEdit } from '../edits';
import { clientFor } from '../manager';
import type * as lsp from '../protocol';
import { applyEditCommand, ask, preload, toMonacoCommand, uriOf } from './shared';

function formattingOptions(options: monaco.languages.FormattingOptions) {
    return { tabSize: options.tabSize, insertSpaces: options.insertSpaces, trimTrailingWhitespace: true, insertFinalNewline: true, trimFinalNewlines: true };
}

export function registerFormatting(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerDocumentFormattingEditProvider(languages, {
        displayName: server,
        async provideDocumentFormattingEdits(model, options, token) {
            return (await ask<lsp.TextEdit[]>(server, model, 'textDocument/formatting', { options: formattingOptions(options) }, token))?.map(toTextEdit);
        },
    });
}

export function registerRangeFormatting(server: string, languages: string[]): monaco.IDisposable {
    return monaco.languages.registerDocumentRangeFormattingEditProvider(languages, {
        displayName: server,
        async provideDocumentRangeFormattingEdits(model, range, options, token) {
            return (await ask<lsp.TextEdit[]>(server, model, 'textDocument/rangeFormatting', { range: fromRange(range), options: formattingOptions(options) }, token))?.map(toTextEdit);
        },
    });
}

export function registerOnTypeFormatting(server: string, languages: string[], options: lsp.ServerCapabilities['documentOnTypeFormattingProvider']): monaco.IDisposable {
    return monaco.languages.registerOnTypeFormattingEditProvider(languages, {
        autoFormatTriggerCharacters: [options?.firstTriggerCharacter ?? '', ...(options?.moreTriggerCharacter ?? [])].filter(Boolean),
        async provideOnTypeFormattingEdits(model, position, ch, formatting, token) {
            const result = await ask<lsp.TextEdit[]>(server, model, 'textDocument/onTypeFormatting', { position: fromPosition(position), ch, options: formattingOptions(formatting) }, token);
            return result?.map(toTextEdit);
        },
    });
}

function editUris(edit: lsp.WorkspaceEdit): monaco.Uri[] {
    const fromChanges = Object.keys(edit.changes ?? {});
    const fromDocuments = (edit.documentChanges ?? []).flatMap((c) => ('textDocument' in c ? [c.textDocument.uri] : []));
    return [...fromChanges, ...fromDocuments].map(uriOf);
}

type PrepareResult = lsp.Range | { range: lsp.Range; placeholder: string } | { defaultBehavior: boolean };

export function registerRename(server: string, languages: string[], options: lsp.ServerCapabilities['renameProvider']): monaco.IDisposable {
    const prepare = typeof options === 'object' && options.prepareProvider;
    return monaco.languages.registerRenameProvider(languages, {
        async provideRenameEdits(model, position, newName, token) {
            const edit = await ask<lsp.WorkspaceEdit>(server, model, 'textDocument/rename', { position: fromPosition(position), newName }, token);
            if (!edit) return { edits: [], rejectReason: 'No result.' };
            // Monaco applies rename edits only to loaded models, so files that are not open get loaded first.
            await preload(editUris(edit));
            return toMonacoWorkspaceEdit(edit);
        },
        resolveRenameLocation: prepare
            ? async (model, position, token) => {
                  const result = await ask<PrepareResult>(server, model, 'textDocument/prepareRename', { position: fromPosition(position) }, token);
                  if (!result) return { range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column), text: '', rejectReason: 'The element cannot be renamed.' };
                  if ('defaultBehavior' in result) {
                      const word = model.getWordAtPosition(position);
                      const range = new monaco.Range(position.lineNumber, word?.startColumn ?? position.column, position.lineNumber, word?.endColumn ?? position.column);
                      return { range, text: word?.word ?? '' };
                  }
                  const range = 'start' in result ? result : result.range;
                  return { range: toRange(range), text: 'placeholder' in result ? result.placeholder : model.getValueInRange(toRange(range)) };
              }
            : undefined,
    });
}

const origins = new WeakMap<monaco.languages.CodeAction, { client: LanguageClient; action: lsp.CodeAction }>();

function toCodeAction(client: LanguageClient, entry: lsp.CodeAction | lsp.Command, markers: monaco.editor.IMarkerData[]): monaco.languages.CodeAction {
    if (typeof entry.command === 'string') return { title: entry.title, command: toMonacoCommand(client, entry as lsp.Command) };
    const action = entry as lsp.CodeAction;
    const converted: monaco.languages.CodeAction = {
        title: action.title,
        kind: action.kind,
        isPreferred: action.isPreferred,
        disabled: action.disabled?.reason,
        diagnostics: markers.filter((m) => action.diagnostics?.some((d) => d.message === m.message)),
    };
    setEdit(client, converted, action);
    origins.set(converted, { client, action });
    return converted;
}

/** Edits of loaded files go through Monaco for undo, others through Tiny VSC which loads the files. */
function setEdit(client: LanguageClient, converted: monaco.languages.CodeAction, action: lsp.CodeAction) {
    if (action.edit && editTargetsLoaded(action.edit)) {
        converted.edit = toMonacoWorkspaceEdit(action.edit);
        converted.command = toMonacoCommand(client, action.command);
    } else if (action.edit) {
        converted.command = applyEditCommand(client, action.title, action.edit, action.command);
    } else {
        converted.command = toMonacoCommand(client, action.command);
    }
}

export function registerCodeActions(server: string, languages: string[], options: lsp.ServerCapabilities['codeActionProvider']): monaco.IDisposable {
    const resolvable = typeof options === 'object' && options.resolveProvider;
    return monaco.languages.registerCodeActionProvider(
        languages,
        {
            async provideCodeActions(model, range, context, token) {
                const client = clientFor(server, model);
                if (!client) return undefined;
                const markers = context.markers.filter((m) => !('owner' in m) || m.owner === client.owner);
                const diagnostics = diagnosticsForMarkers(client.owner, model.uri, markers);
                const params = { range: fromRange(range), context: { diagnostics, only: context.only ? [context.only] : undefined, triggerKind: context.trigger } };
                const result = await ask<(lsp.CodeAction | lsp.Command)[]>(server, model, 'textDocument/codeAction', params, token);
                return { actions: (result ?? []).map((entry) => toCodeAction(client, entry, markers)), dispose() {} };
            },
            resolveCodeAction: resolvable
                ? async (action, token) => {
                      const origin = origins.get(action);
                      if (!origin || action.edit || origin.action.edit) return action;
                      const resolved = await origin.client.request<lsp.CodeAction>('codeAction/resolve', origin.action, token).catch(() => undefined);
                      // Monaco reads only `edit` from the result, so a command set here is kept by mutating the action.
                      if (resolved) setEdit(origin.client, action, { ...origin.action, ...resolved });
                      return action;
                  }
                : undefined,
        },
        { providedCodeActionKinds: typeof options === 'object' ? options.codeActionKinds : undefined },
    );
}
