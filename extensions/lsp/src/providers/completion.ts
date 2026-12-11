import * as monaco from 'monaco-editor';
import type { LanguageClient } from '../client';
import { fromPosition, toCompletionKind, toDocumentation, toRange, toTextEdit } from '../convert';
import { clientFor } from '../manager';
import type * as lsp from '../protocol';
import { ask, toMonacoCommand } from './shared';

interface Origin {
    client: LanguageClient;
    item: lsp.CompletionItem;
}

const origins = new WeakMap<monaco.languages.CompletionItem, Origin>();

type EditRange = monaco.IRange | monaco.languages.CompletionItemRanges;

function editRange(item: lsp.CompletionItem, defaults: lsp.CompletionList['itemDefaults'], fallback: EditRange): EditRange {
    const edit = item.textEdit;
    if (edit) return 'insert' in edit ? { insert: toRange(edit.insert), replace: toRange(edit.replace) } : toRange(edit.range);
    const range = defaults?.editRange;
    if (range) return 'insert' in range ? { insert: toRange(range.insert), replace: toRange(range.replace) } : toRange(range);
    return fallback;
}

function insertRules(item: lsp.CompletionItem, defaults: lsp.CompletionList['itemDefaults']): monaco.languages.CompletionItemInsertTextRule {
    const rules = monaco.languages.CompletionItemInsertTextRule;
    let result = rules.None;
    if ((item.insertTextFormat ?? defaults?.insertTextFormat) === 2) result |= rules.InsertAsSnippet;
    if ((item.insertTextMode ?? defaults?.insertTextMode) === 1) result |= rules.KeepWhitespace;
    return result;
}

function toCompletion(client: LanguageClient, item: lsp.CompletionItem, defaults: lsp.CompletionList['itemDefaults'], fallback: EditRange): monaco.languages.CompletionItem {
    const textEdit = item.textEdit;
    const label = item.labelDetails ? { label: item.label, detail: item.labelDetails.detail, description: item.labelDetails.description } : item.label;
    const completion: monaco.languages.CompletionItem = {
        label,
        kind: toCompletionKind(item.kind),
        tags: item.deprecated || item.tags?.includes(1) ? [monaco.languages.CompletionItemTag.Deprecated] : undefined,
        detail: item.detail,
        documentation: toDocumentation(item.documentation),
        sortText: item.sortText,
        filterText: item.filterText,
        preselect: item.preselect,
        insertText: textEdit?.newText ?? item.textEditText ?? item.insertText ?? item.label,
        insertTextRules: insertRules(item, defaults),
        range: editRange(item, defaults, fallback),
        commitCharacters: item.commitCharacters ?? defaults?.commitCharacters,
        additionalTextEdits: item.additionalTextEdits?.map(toTextEdit),
        command: toMonacoCommand(client, item.command),
    };
    origins.set(completion, { client, item: item.data === undefined && defaults?.data !== undefined ? { ...item, data: defaults.data } : item });
    return completion;
}

function defaultRange(model: monaco.editor.ITextModel, position: monaco.Position): monaco.languages.CompletionItemRanges {
    const word = model.getWordUntilPosition(position);
    const whole = model.getWordAtPosition(position);
    return {
        insert: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column),
        replace: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, Math.max(position.column, whole?.endColumn ?? position.column)),
    };
}

async function resolve(item: monaco.languages.CompletionItem, token: monaco.CancellationToken): Promise<monaco.languages.CompletionItem> {
    const origin = origins.get(item);
    if (!origin || origin.client.state() !== 'running') return item;
    try {
        const resolved = await origin.client.request<lsp.CompletionItem>('completionItem/resolve', origin.item, token);
        if (!resolved) return item;
        item.detail = resolved.detail ?? item.detail;
        item.documentation = toDocumentation(resolved.documentation) ?? item.documentation;
        if (resolved.additionalTextEdits) item.additionalTextEdits = resolved.additionalTextEdits.map(toTextEdit);
        if (resolved.command && !item.command) item.command = toMonacoCommand(origin.client, resolved.command);
    } catch (err) {
        // Resolving only adds documentation, so the unresolved item stays usable.
        console.debug('completionItem/resolve failed', err);
    }
    return item;
}

export function registerCompletion(server: string, languages: string[], options: lsp.ServerCapabilities['completionProvider']): monaco.IDisposable {
    return monaco.languages.registerCompletionItemProvider(languages, {
        triggerCharacters: options?.triggerCharacters,
        async provideCompletionItems(model, position, context, token) {
            const client = clientFor(server, model);
            const result = await ask<lsp.CompletionList | lsp.CompletionItem[]>(
                server,
                model,
                'textDocument/completion',
                { position: fromPosition(position), context: { triggerKind: context.triggerKind + 1, triggerCharacter: context.triggerCharacter } },
                token,
            );
            if (!client || !result) return undefined;
            const list = Array.isArray(result) ? { isIncomplete: false, items: result } : result;
            const fallback = defaultRange(model, position);
            return { suggestions: list.items.map((item) => toCompletion(client, item, list.itemDefaults, fallback)), incomplete: list.isIncomplete };
        },
        resolveCompletionItem: options?.resolveProvider ? resolve : undefined,
    });
}
