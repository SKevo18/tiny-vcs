import * as monaco from 'monaco-editor';
import type { LanguageClient } from '../client';
import { clientList, onDidCreateClient } from '../manager';
import type { ServerCapabilities } from '../protocol';
import { registerCompletion } from './completion';
import { registerCodeLens, registerColors, registerLinks, registerSemanticTokens } from './decorations';
import { registerFolding, registerHover, registerInlayHints, registerSelectionRanges, registerSignatureHelp } from './display';
import { registerCodeActions, registerFormatting, registerOnTypeFormatting, registerRangeFormatting, registerRename } from './editing';
import { registerCallHierarchy, registerTypeHierarchy } from './hierarchy';
import { registerDeclaration, registerDefinition, registerDocumentHighlight, registerDocumentSymbols, registerImplementation, registerLinkedEditing, registerReferences, registerTypeDefinition } from './navigation';
import { registerMonacoCommands } from './shared';

type Refresh = (feature: string) => monaco.IEvent<void>;

interface Feature {
    capability: keyof ServerCapabilities;
    method: string;
    register(server: string, languages: string[], options: never, refresh: Refresh): monaco.IDisposable;
}

const FEATURES: Feature[] = [
    { capability: 'completionProvider', method: 'textDocument/completion', register: registerCompletion },
    { capability: 'hoverProvider', method: 'textDocument/hover', register: registerHover },
    { capability: 'signatureHelpProvider', method: 'textDocument/signatureHelp', register: registerSignatureHelp },
    { capability: 'definitionProvider', method: 'textDocument/definition', register: registerDefinition },
    { capability: 'declarationProvider', method: 'textDocument/declaration', register: registerDeclaration },
    { capability: 'typeDefinitionProvider', method: 'textDocument/typeDefinition', register: registerTypeDefinition },
    { capability: 'implementationProvider', method: 'textDocument/implementation', register: registerImplementation },
    { capability: 'referencesProvider', method: 'textDocument/references', register: registerReferences },
    { capability: 'documentHighlightProvider', method: 'textDocument/documentHighlight', register: registerDocumentHighlight },
    { capability: 'documentSymbolProvider', method: 'textDocument/documentSymbol', register: registerDocumentSymbols },
    { capability: 'renameProvider', method: 'textDocument/rename', register: registerRename },
    { capability: 'codeActionProvider', method: 'textDocument/codeAction', register: registerCodeActions },
    { capability: 'documentFormattingProvider', method: 'textDocument/formatting', register: registerFormatting },
    { capability: 'documentRangeFormattingProvider', method: 'textDocument/rangeFormatting', register: registerRangeFormatting },
    { capability: 'documentOnTypeFormattingProvider', method: 'textDocument/onTypeFormatting', register: registerOnTypeFormatting },
    { capability: 'foldingRangeProvider', method: 'textDocument/foldingRange', register: registerFolding },
    { capability: 'selectionRangeProvider', method: 'textDocument/selectionRange', register: registerSelectionRanges },
    { capability: 'linkedEditingRangeProvider', method: 'textDocument/linkedEditingRange', register: registerLinkedEditing },
    { capability: 'inlayHintProvider', method: 'textDocument/inlayHint', register: (s, l, _o, refresh) => registerInlayHints(s, l, refresh('inlayHint')) },
    { capability: 'semanticTokensProvider', method: 'textDocument/semanticTokens', register: (s, l, o, refresh) => registerSemanticTokens(s, l, o, refresh('semanticTokens')) },
    { capability: 'codeLensProvider', method: 'textDocument/codeLens', register: (s, l, o, refresh) => registerCodeLens(s, l, o, refresh('codeLens')) },
    { capability: 'documentLinkProvider', method: 'textDocument/documentLink', register: registerLinks },
    { capability: 'colorProvider', method: 'textDocument/documentColor', register: registerColors },
    { capability: 'callHierarchyProvider', method: 'textDocument/prepareCallHierarchy', register: registerCallHierarchy },
    { capability: 'typeHierarchyProvider', method: 'textDocument/prepareTypeHierarchy', register: registerTypeHierarchy },
];

const registered = new Map<string, monaco.IDisposable>();
const refreshers = new Map<string, monaco.Emitter<void>>();

function refresher(server: string): Refresh {
    return (feature) => {
        const key = `${server}|${feature}`;
        let emitter = refreshers.get(key);
        if (!emitter) {
            emitter = new monaco.Emitter<void>();
            refreshers.set(key, emitter);
        }
        return emitter.event;
    };
}

/**
 * Registers the Monaco providers of a server while at least one of its clients offers the feature,
 * and disposes them when none does. One registration serves every root of the server.
 */
function syncProviders(server: string, languages: string[]) {
    const running = clientList().filter((c) => c.name === server && c.state() === 'running');
    for (const feature of FEATURES) {
        const key = `${server}|${feature.method}`;
        const options = running.map((c) => c.provider(feature.capability, feature.method)).find((o) => o !== undefined);
        const existing = registered.get(key);
        if (options !== undefined && !existing) {
            registered.set(key, feature.register(server, languages, options as never, refresher(server)));
        } else if (options === undefined && existing) {
            existing.dispose();
            registered.delete(key);
        }
    }
}

function watchClient(client: LanguageClient) {
    client.onDidChangeCapabilities.on(() => syncProviders(client.name, client.spec.languages));
    client.onRefresh.on((feature) => refreshers.get(`${client.name}|${feature}`)?.fire());
}

export function installProviders(): void {
    registerMonacoCommands();
    onDidCreateClient(watchClient);
}
