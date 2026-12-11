import type * as monaco from 'monaco-editor';
import { type Debounced, debounce } from '@/lib/emitter';
import type { LanguageClient } from './client';
import { LspError } from './connection';
import { fromUri } from './convert';
import { onDidCreateClient } from './manager';
import type { DocumentDiagnosticReport } from './protocol';

const DELAY_MS = 300;

/** Requests `textDocument/diagnostic` for servers that use pull diagnostics. */
function watchClient(client: LanguageClient) {
    const resultIds = new Map<string, string | undefined>();
    const debouncers = new Map<string, Debounced<[]>>();
    const pull = async (model: monaco.editor.ITextModel) => {
        const options = client.provider<{ identifier?: string }>('diagnosticProvider', 'textDocument/diagnostic');
        if (!options || model.isDisposed() || !client.owns(model)) return;
        const uri = fromUri(model.uri);
        try {
            const report = await client.request<DocumentDiagnosticReport>('textDocument/diagnostic', { textDocument: { uri }, identifier: options.identifier, previousResultId: resultIds.get(uri) });
            resultIds.set(uri, report.resultId);
            if (report.kind === 'full') client.publishDiagnostics(client.owner, uri, report.items ?? []);
        } catch (err) {
            if (err instanceof LspError && err.cancelled) return;
            client.log(`[Error] textDocument/diagnostic failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    };
    const schedule = (model: monaco.editor.ITextModel) => {
        const uri = model.uri.toString();
        let debounced = debouncers.get(uri);
        if (!debounced) {
            debounced = debounce(() => void pull(model), DELAY_MS);
            debouncers.set(uri, debounced);
        }
        debounced();
    };
    client.onDidOpen.on((model) => void pull(model));
    client.onDidChange.on(schedule);
    client.onRefresh.on((feature) => {
        if (feature !== 'diagnostic') return;
        resultIds.clear();
        for (const doc of client.documents.values()) void pull(doc.model);
    });
}

export function installPullDiagnostics(): void {
    onDidCreateClient(watchClient);
}
