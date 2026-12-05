import * as monaco from 'monaco-editor';
import { redetectLanguages } from '../../editor/documents';
import { registerGrammar } from '../../editor/highlight';
import { registerLanguage } from '../../editor/languages';
import { type Disposer, DisposerBag } from '../../lib/emitter';
import type { ExtensionDescription } from '../registry';
import { toLanguageConfiguration } from './languageConfiguration';
import { isRecord } from './parse';
import { extensionFile, readStructuredFile, reportContributionError } from './resources';

function strings(value: unknown): string[] | undefined {
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
    if (!isRecord(value)) return undefined;
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

async function loadConfiguration(extension: ExtensionDescription, languageId: string, path: string): Promise<monaco.IDisposable> {
    const json = await readStructuredFile(extension, extensionFile(extension, path));
    return monaco.languages.setLanguageConfiguration(languageId, toLanguageConfiguration(json));
}

/**
 * `contributes.languages`. Registers the language, its file associations and its language-configuration.json.
 * Open files switch language as associations come and go.
 */
export function applyLanguages(extension: ExtensionDescription, value: unknown): Disposer | undefined {
    if (!Array.isArray(value)) return undefined;
    const bag = new DisposerBag();
    for (const entry of value) {
        if (!isRecord(entry) || typeof entry.id !== 'string') continue;
        bag.add(
            registerLanguage({
                id: entry.id,
                aliases: strings(entry.aliases),
                extensions: strings(entry.extensions),
                filenames: strings(entry.filenames),
                filenamePatterns: strings(entry.filenamePatterns),
                firstLine: typeof entry.firstLine === 'string' ? entry.firstLine : undefined,
                mimetypes: strings(entry.mimetypes),
            }),
        );
        const configuration = entry.configuration;
        if (typeof configuration === 'string') {
            loadConfiguration(extension, entry.id, configuration).then(
                (registration) => bag.add(() => registration.dispose()),
                (err: unknown) => reportContributionError(extension, configuration, err),
            );
        }
    }
    void redetectLanguages();
    return () => {
        bag.dispose();
        void redetectLanguages();
    };
}

/** `contributes.grammars`. TextMate grammars in JSON or plist, highlighted through shiki. */
export function applyGrammars(extension: ExtensionDescription, value: unknown): Disposer | undefined {
    if (!Array.isArray(value)) return undefined;
    const bag = new DisposerBag();
    for (const entry of value) {
        if (!isRecord(entry) || typeof entry.scopeName !== 'string' || typeof entry.path !== 'string') continue;
        const path = extensionFile(extension, entry.path);
        bag.add(
            registerGrammar(typeof entry.language === 'string' ? entry.language : undefined, {
                scopeName: entry.scopeName,
                load: async () => {
                    const grammar = await readStructuredFile(extension, path).catch((err: unknown) => {
                        reportContributionError(extension, `grammar ${entry.path}`, err);
                        throw err;
                    });
                    if (!isRecord(grammar)) throw new Error(`${path} is not a TextMate grammar`);
                    return grammar;
                },
                embeddedLanguages: stringRecord(entry.embeddedLanguages),
                injectTo: strings(entry.injectTo),
                tokenTypes: stringRecord(entry.tokenTypes),
                balancedBracketScopes: strings(entry.balancedBracketScopes),
                unbalancedBracketScopes: strings(entry.unbalancedBracketScopes),
            }),
        );
    }
    return bag.dispose;
}
