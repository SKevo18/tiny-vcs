import * as monaco from 'monaco-editor';
import { createEffect, createRoot, createSignal, on as onSignal } from 'solid-js';
import { languageForPath } from '@/editor/languages';
import { getExtensionExports } from '@/extensions/registry';
import { registerCommands } from '@/lib/commands';
import { dirname, fileUri, join, pathFromUri } from '@/lib/paths';
import { call, on } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { registerSettings } from '@/lib/settings-schema';
import { dismiss, notify, withProgress } from '@/workbench/notifications';
import { workspaceRoot } from '@/workspace';
import type { LanguagesApi } from '@ext/languages/src/index';
import type { LanguageClient } from '../client';
import type { CancellationLike } from '../connection';
import { setDiagnostics, setFileMarkers } from '../diagnostics';
import { clientForFile, onDidCreateClient } from '../manager';
import type { Diagnostic, DocumentDiagnosticReport } from '../protocol';
import { lspLanguageId, type ServerSpec, serverSpecs } from '../servers';

const FILE_TIMEOUT_MS = 5000;
/** Servers often publish twice for a new document, a quick syntax pass and then the full check. */
const SETTLE_MS = 750;
const START_TIMEOUT_MS = 30_000;
const WORKSPACE_PULL_TIMEOUT_MS = 120_000;
const CONCURRENCY = 6;
const MARKDOWN_OWNER = 'markdownlint';

interface Target {
    path: string;
    languageId: string;
    specs: ServerSpec[];
    markdown: boolean;
}

interface WorkspaceReport {
    items: { uri: string; kind: 'full' | 'unchanged'; items?: Diagnostic[] }[];
}

type Job = () => Promise<void>;

/** Scan owners that set markers, per file path. */
const results = new Map<string, Set<string>>();
const [hasResults, setHasResults] = createSignal(false);
const [scanning, setScanning] = createSignal(false);
let controller: AbortController | undefined;
export { hasResults as hasWorkspaceScanResults, scanning as workspaceScanRunning };

const scanOwner = (live: string) => `scan:${live}`;

function hasLiveMarkers(live: string, resource: monaco.Uri): boolean {
    return monaco.editor.getModelMarkers({ owner: live, resource }).length > 0;
}

/** Stores scan results under their own owner, so a server clearing a closed file does not remove them. */
function storeResult(live: string, path: string, apply: (owner: string) => void) {
    const owner = scanOwner(live);
    apply(owner);
    const owners = results.get(path) ?? new Set<string>();
    owners.add(owner);
    results.set(path, owners);
    setHasResults(true);
}

function storeDiagnostics(live: string, path: string, diagnostics: Diagnostic[]) {
    if (diagnostics.length === 0 || hasLiveMarkers(live, monaco.Uri.file(path))) return;
    storeResult(live, path, (owner) => setDiagnostics(owner, fileUri(path), diagnostics));
}

function storeMarkers(live: string, path: string, markers: monaco.editor.IMarkerData[]) {
    if (markers.length === 0 || hasLiveMarkers(live, monaco.Uri.file(path))) return;
    storeResult(live, path, (owner) => setFileMarkers(owner, monaco.Uri.file(path), markers));
}

/** Drops the scan results of a file, once it changed or an editor took over its diagnostics. */
function dropFile(path: string) {
    const owners = results.get(path);
    if (!owners) return;
    results.delete(path);
    for (const owner of owners) setFileMarkers(owner, monaco.Uri.file(path), []);
    setHasResults(results.size > 0);
}

export function clearWorkspaceScan(): void {
    for (const path of [...results.keys()]) dropFile(path);
}

function tokenFor(signal: AbortSignal): CancellationLike {
    return {
        get isCancellationRequested() {
            return signal.aborted;
        },
        onCancellationRequested(listener) {
            signal.addEventListener('abort', listener, { once: true });
            return { dispose: () => signal.removeEventListener('abort', listener) };
        },
    };
}

/** Files of the file index that a language server or markdownlint can check. Files with a model already get live diagnostics. */
async function collectTargets(root: string, lint: boolean): Promise<Target[] | undefined> {
    const status = await call<{ ready: boolean }>('index.status', { root });
    if (!status.ready) {
        notify.info('The file index is still being built. Try the scan again in a moment.', { source: 'Problems' });
        return undefined;
    }
    const files = await call<string[]>('index.list', { root });
    const specs = setting<boolean>('lsp.enabled') ? serverSpecs() : [];
    return files.flatMap((rel) => {
        const path = join(root, rel);
        if (monaco.editor.getModel(monaco.Uri.file(path))) return [];
        const languageId = languageForPath(path);
        const matching = specs.filter((spec) => spec.languages.includes(languageId));
        const markdown = lint && languageId === 'markdown';
        return matching.length > 0 || markdown ? [{ path, languageId, specs: matching, markdown }] : [];
    });
}

async function whenRunning(client: LanguageClient, signal: AbortSignal): Promise<boolean> {
    if (client.state() !== 'starting') return client.state() === 'running';
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const off = client.onDidChangeCapabilities.on(() => {
        if (client.state() !== 'starting') resolve(client.state() === 'running');
    });
    const timer = setTimeout(() => resolve(false), START_TIMEOUT_MS);
    const abort = () => resolve(false);
    signal.addEventListener('abort', abort, { once: true });
    const running = await promise;
    off();
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    return running;
}

/** Groups targets by the client of each of their servers. Folders share a lookup, since roots come from marker files. */
async function clientsFor(targets: Target[]): Promise<Map<LanguageClient, Target[]>> {
    const lookups = new Map<string, Promise<LanguageClient | undefined>>();
    const pairs = await Promise.all(
        targets.flatMap((target) =>
            target.specs.map(async (spec) => {
                const key = `${spec.name}\u0000${dirname(target.path)}`;
                const lookup = lookups.get(key) ?? clientForFile(spec, target.path).catch(() => undefined);
                lookups.set(key, lookup);
                return [await lookup, target] as const;
            }),
        ),
    );
    const byClient = new Map<LanguageClient, Target[]>();
    for (const [client, target] of pairs) if (client) byClient.set(client, [...(byClient.get(client) ?? []), target]);
    return byClient;
}

/** Asks a server that supports it for the diagnostics of the whole workspace in one request. */
async function pullWorkspace(client: LanguageClient, targets: Target[], signal: AbortSignal): Promise<boolean> {
    const options = client.provider<{ identifier?: string; workspaceDiagnostics?: boolean }>('diagnosticProvider', 'textDocument/diagnostic');
    if (!options?.workspaceDiagnostics) return false;
    const wanted = new Set(targets.map((t) => t.path));
    const token = tokenFor(AbortSignal.any([signal, AbortSignal.timeout(WORKSPACE_PULL_TIMEOUT_MS)]));
    try {
        const report = await client.request<WorkspaceReport>('workspace/diagnostic', { identifier: options.identifier, previousResultIds: [] }, token);
        for (const item of report.items ?? []) {
            const path = pathFromUri(item.uri);
            if (item.kind === 'full' && wanted.has(path)) storeDiagnostics(client.owner, path, item.items ?? []);
        }
        return true;
    } catch (err) {
        if (signal.aborted) return true;
        client.log(`[Warn] workspace/diagnostic failed, opening files one by one instead: ${err instanceof Error ? err.message : String(err)}`);
        return false;
    }
}

/** Waiters for the diagnostics of files the scan opened, per client. */
const waiting = new WeakMap<LanguageClient, Map<string, (diagnostics: Diagnostic[]) => void>>();

function waitersOf(client: LanguageClient) {
    let map = waiting.get(client);
    if (!map) {
        const created = new Map<string, (diagnostics: Diagnostic[]) => void>();
        client.interceptDiagnostics = (uri, diagnostics) => {
            const waiter = created.get(pathFromUri(uri));
            waiter?.(diagnostics);
            return waiter !== undefined;
        };
        waiting.set(client, created);
        map = created;
    }
    return map;
}

function releaseWaiters(clients: Iterable<LanguageClient>) {
    for (const client of clients) {
        client.interceptDiagnostics = undefined;
        waiting.delete(client);
    }
}

/** The last diagnostics a server publishes for a file before it goes quiet or the timeout passes. */
function nextPublish(client: LanguageClient, path: string, signal: AbortSignal): Promise<Diagnostic[]> {
    const waiters = waitersOf(client);
    const { promise, resolve } = Promise.withResolvers<Diagnostic[]>();
    let latest: Diagnostic[] = [];
    let settle: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
        clearTimeout(settle);
        clearTimeout(timeout);
        signal.removeEventListener('abort', done);
        waiters.delete(path);
        resolve(latest);
    };
    const timeout = setTimeout(done, FILE_TIMEOUT_MS);
    signal.addEventListener('abort', done, { once: true });
    waiters.set(path, (diagnostics) => {
        latest = diagnostics;
        clearTimeout(settle);
        settle = setTimeout(done, SETTLE_MS);
    });
    return promise;
}

async function readText(path: string): Promise<string | undefined> {
    const file = await call<{ content: string; binary: boolean }>('fs.readFile', { path });
    return file.binary ? undefined : file.content;
}

/** Opens one file to a server without an editor, collects its diagnostics and closes it again. */
async function scanFile(client: LanguageClient, target: Target, signal: AbortSignal): Promise<void> {
    const text = await readText(target.path);
    if (text === undefined || signal.aborted || client.state() !== 'running') return;
    const uri = fileUri(target.path);
    const pull = client.provider<{ identifier?: string }>('diagnosticProvider', 'textDocument/diagnostic');
    if (!client.openUnmanaged(uri, lspLanguageId(target.languageId, target.path), text)) return;
    try {
        const diagnostics = pull
            ? await client.request<DocumentDiagnosticReport>('textDocument/diagnostic', { textDocument: { uri }, identifier: pull.identifier }, tokenFor(signal)).then((r) => (r.kind === 'full' ? (r.items ?? []) : []))
            : await nextPublish(client, target.path, signal);
        if (!signal.aborted) storeDiagnostics(client.owner, target.path, diagnostics);
    } finally {
        client.closeUnmanaged(uri);
    }
}

async function runPool(jobs: Job[], signal: AbortSignal, onDone: () => void): Promise<void> {
    let next = 0;
    const worker = async () => {
        while (next < jobs.length && !signal.aborted) {
            const job = jobs[next];
            next += 1;
            try {
                await job?.();
            } catch (err) {
                // One unreadable file or failed request should not stop the scan of the others.
                console.warn('workspace scan job failed', err);
            }
            onDone();
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
}

/** One job per file and server, or one per server that answers workspace diagnostics in a single request. */
async function planJobs(targets: Target[], signal: AbortSignal): Promise<{ jobs: Job[]; clients: LanguageClient[] }> {
    const lint = getExtensionExports<LanguagesApi>('tiny-vsc.languages')?.lintMarkdown;
    const jobs: Job[] = [];
    if (lint) {
        for (const target of targets.filter((t) => t.markdown)) {
            jobs.push(async () => {
                const text = await readText(target.path);
                if (text !== undefined && !signal.aborted) storeMarkers(MARKDOWN_OWNER, target.path, await lint(target.path, text));
            });
        }
    }
    const byClient = await clientsFor(targets.filter((t) => t.specs.length > 0));
    for (const [client, list] of byClient) {
        if (!(await whenRunning(client, signal))) continue;
        if (client.provider<{ workspaceDiagnostics?: boolean }>('diagnosticProvider', 'textDocument/diagnostic')?.workspaceDiagnostics) {
            jobs.push(async () => {
                if (!(await pullWorkspace(client, list, signal))) for (const target of list) await scanFile(client, target, signal);
            });
        } else {
            for (const target of list) jobs.push(() => scanFile(client, target, signal));
        }
    }
    return { jobs, clients: [...byClient.keys()] };
}

/** Problems in the scanned files, from the scan and from servers that report unopened files themselves. */
function summarize(targets: Target[], aborted: boolean): string {
    let problems = 0;
    let files = 0;
    for (const target of targets) {
        const count = monaco.editor.getModelMarkers({ resource: monaco.Uri.file(target.path) }).length;
        problems += count;
        if (count > 0) files += 1;
    }
    return `${aborted ? 'Workspace scan cancelled.' : 'Workspace scan finished.'} Found ${problems} problems in ${files} of ${targets.length} files.`;
}

async function runScan(root: string, signal: AbortSignal): Promise<void> {
    const lint = getExtensionExports<LanguagesApi>('tiny-vsc.languages')?.lintMarkdown !== undefined;
    const all = await collectTargets(root, lint);
    if (!all) return;
    if (all.length === 0) {
        notify.info('No file in this workspace has a language server or linter to check it.', { source: 'Problems' });
        return;
    }
    const max = Math.max(1, setting<number>('problems.scanWorkspace.maxFiles'));
    if (all.length > max) notify.warn(`The workspace has ${all.length} files to check. Only the first ${max} are scanned. Raise problems.scanWorkspace.maxFiles to scan more.`, { source: 'Problems' });
    const targets = all.slice(0, max);
    clearWorkspaceScan();
    const toast = notify.info(`Scanning ${targets.length} files for problems...`, { source: 'Problems', sticky: true, actions: [{ label: 'Cancel', run: cancelWorkspaceScan }] });
    try {
        await withProgress('Scanning workspace for problems', async (report) => {
            report('Starting language servers');
            const { jobs, clients } = await planJobs(targets, signal);
            let done = 0;
            report(`0 of ${jobs.length}`);
            try {
                await runPool(jobs, signal, () => report(`${(done += 1)} of ${jobs.length}`));
            } finally {
                releaseWaiters(clients);
            }
        });
    } finally {
        dismiss(toast);
    }
    notify.info(summarize(targets, signal.aborted), { source: 'Problems' });
}

export async function scanWorkspace(): Promise<void> {
    const root = workspaceRoot();
    if (!root) {
        notify.info('Open a folder to scan it for problems.');
        return;
    }
    if (controller) {
        notify.info('A workspace scan is already running.', { source: 'Problems' });
        return;
    }
    controller = new AbortController();
    setScanning(true);
    try {
        await runScan(root, controller.signal);
    } finally {
        controller = undefined;
        setScanning(false);
    }
}

export function cancelWorkspaceScan(): void {
    controller?.abort();
}

/** Keeps scan results until their files change, an editor opens them or the server reports them itself. */
function trackChanges() {
    on<{ changes: { path: string }[] }>('fs.changed', ({ changes }) => {
        for (const change of changes) dropFile(change.path);
    });
    monaco.editor.onDidCreateModel((model) => {
        if (model.uri.scheme === 'file') dropFile(model.uri.fsPath);
    });
    onDidCreateClient((client) =>
        client.onDidPublishDiagnostics.on(({ uri, diagnostics }) => {
            if (diagnostics.length > 0) dropFile(pathFromUri(uri));
        }),
    );
    createRoot(() => createEffect(onSignal(workspaceRoot, clearWorkspaceScan, { defer: true })));
}

export function registerWorkspaceScan(): void {
    registerSettings({
        'problems.scanWorkspace.maxFiles': { type: 'number', default: 2000, description: 'The most files Scan Workspace for Problems checks. Larger workspaces are cut off with a warning.' },
    });
    registerCommands([
        { id: 'problems.scanWorkspace', title: 'Scan Workspace for Problems...', category: 'Problems', icon: 'checklist', run: scanWorkspace },
        { id: 'problems.clearWorkspaceScan', title: 'Clear Workspace Scan', category: 'Problems', icon: 'clear-all', run: clearWorkspaceScan },
        { id: 'problems.cancelWorkspaceScan', title: 'Cancel Workspace Scan', category: 'Problems', run: cancelWorkspaceScan },
    ]);
    trackChanges();
}
