import * as monaco from 'monaco-editor';
import { type Disposer, DisposerBag } from '../../lib/emitter';
import type { ExtensionDescription } from '../registry';
import { isRecord } from './parse';
import { extensionFile, readStructuredFile, reportContributionError } from './resources';
import { parseSnippets, type Snippet } from './snippetFile';

const ALL_LANGUAGES = '*';
const snippetsByLanguage = new Map<string, Snippet[]>();
const providers = new Map<string, monaco.IDisposable>();

/** The text before the cursor that a snippet prefix can replace, which may include non-word characters like `!`. */
function replaceRange(model: monaco.editor.ITextModel, position: monaco.Position, prefix: string): monaco.IRange | undefined {
    const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
    const typed = /\S*$/.exec(before)?.[0] ?? '';
    for (let start = 0; start <= typed.length; start++) {
        const tail = typed.slice(start);
        if (tail === '' || prefix.toLowerCase().startsWith(tail.toLowerCase())) {
            return { startLineNumber: position.lineNumber, startColumn: position.column - tail.length, endLineNumber: position.lineNumber, endColumn: position.column };
        }
    }
    return undefined;
}

function completions(model: monaco.editor.ITextModel, position: monaco.Position): monaco.languages.CompletionList {
    const snippets = [...(snippetsByLanguage.get(model.getLanguageId()) ?? []), ...(snippetsByLanguage.get(ALL_LANGUAGES) ?? [])];
    const suggestions: monaco.languages.CompletionItem[] = [];
    for (const snippet of snippets) {
        for (const prefix of snippet.prefixes) {
            const range = replaceRange(model, position, prefix);
            if (!range) continue;
            suggestions.push({
                label: { label: prefix, description: snippet.description ?? snippet.name },
                kind: monaco.languages.CompletionItemKind.Snippet,
                insertText: snippet.body,
                insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                detail: snippet.description ?? snippet.name,
                documentation: { value: `\`\`\`\n${snippet.body}\n\`\`\`` },
                sortText: `~${prefix}`,
                range,
            });
        }
    }
    return { suggestions };
}

/** Adds snippets for a language and returns a disposer that takes exactly these out again. */
function addSnippets(language: string, snippets: Snippet[]): Disposer {
    snippetsByLanguage.set(language, [...(snippetsByLanguage.get(language) ?? []), ...snippets]);
    if (!providers.has(language)) providers.set(language, monaco.languages.registerCompletionItemProvider(language, { provideCompletionItems: completions }));
    return () => {
        const rest = (snippetsByLanguage.get(language) ?? []).filter((snippet) => !snippets.includes(snippet));
        if (rest.length) {
            snippetsByLanguage.set(language, rest);
            return;
        }
        snippetsByLanguage.delete(language);
        providers.get(language)?.dispose();
        providers.delete(language);
    };
}

async function loadSnippets(extension: ExtensionDescription, path: string, language: string | undefined, bag: DisposerBag) {
    const snippets = parseSnippets(await readStructuredFile(extension, extensionFile(extension, path)), language);
    if (bag.disposed) return;
    for (const snippet of snippets) for (const id of snippet.languages ?? [ALL_LANGUAGES]) bag.add(addSnippets(id, [snippet]));
}

/** `contributes.snippets` entries with `language` and `path`. Snippets show in completions as VS Code snippets. */
export function applySnippets(extension: ExtensionDescription, value: unknown): Disposer | undefined {
    if (!Array.isArray(value)) return undefined;
    const bag = new DisposerBag();
    for (const entry of value) {
        if (!isRecord(entry) || typeof entry.path !== 'string') continue;
        const language = typeof entry.language === 'string' ? entry.language : undefined;
        loadSnippets(extension, entry.path, language, bag).catch((err: unknown) => reportContributionError(extension, `snippets ${entry.path}`, err));
    }
    return bag.dispose;
}
