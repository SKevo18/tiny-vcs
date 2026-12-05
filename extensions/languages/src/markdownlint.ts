import { applyFix, applyFixes, type Configuration, type LintError } from 'markdownlint';
import { lint } from 'markdownlint/sync';
import * as monaco from 'monaco-editor';
import { applyText } from '@/editor/format';
import { activeCodeEditor } from '@/editor/editors';
import { bus } from '@/lib/bus';
import { registerCommand } from '@/lib/commands';
import { call } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { registerSettings } from '@/lib/settings-schema';
import { fileConfig, mergeConfig, watchConfigFiles } from './markdownlintConfig';

const OWNER = 'markdownlint';
const LANGUAGE = 'markdown';
const OPEN_RULE_INFO = 'markdownlint.openRuleInformation';

interface ModelState {
    timer?: ReturnType<typeof setTimeout>;
    /** Lint errors of the last run, keyed by the marker they produced. */
    errors: Map<string, LintError>;
}

const states = new Map<string, ModelState>();

function stateOf(model: monaco.editor.ITextModel): ModelState {
    const key = model.uri.toString();
    let state = states.get(key);
    if (!state) {
        state = { errors: new Map() };
        states.set(key, state);
    }
    return state;
}

function markerKey(marker: { startLineNumber: number; startColumn: number; endColumn: number; message: string }): string {
    return `${marker.startLineNumber}:${marker.startColumn}:${marker.endColumn}:${marker.message}`;
}

function ruleLabel(error: LintError): string {
    return error.ruleNames.slice(0, 2).join('/');
}

/** Message in the format of the VS Code extension, like `MD013/line-length: Line length [Expected: 80; Actual: 120]`. */
function messageOf(error: LintError): string {
    let message = `${ruleLabel(error)}: ${error.ruleDescription}`;
    if (error.errorDetail) message += ` [${error.errorDetail}]`;
    if (error.errorContext) message += ` [Context: "${error.errorContext}"]`;
    return message;
}

type LineMetrics = Pick<monaco.editor.ITextModel, 'getLineCount' | 'getLineMaxColumn'>;

function toMarker(model: LineMetrics, error: LintError): monaco.editor.IMarkerData {
    const line = Math.min(error.lineNumber, model.getLineCount());
    const maxColumn = model.getLineMaxColumn(line);
    const [start, length] = error.errorRange ?? [1, maxColumn - 1];
    return {
        severity: monaco.MarkerSeverity.Warning,
        message: messageOf(error),
        source: OWNER,
        code: error.ruleInformation ? { value: error.ruleNames[0], target: monaco.Uri.parse(error.ruleInformation) } : error.ruleNames[0],
        startLineNumber: line,
        startColumn: Math.min(start, maxColumn),
        endLineNumber: line,
        endColumn: Math.min(start + length, maxColumn),
    };
}

/** `markdownlint.config` overridden by the nearest config file. */
async function configFor(model: monaco.editor.ITextModel): Promise<Configuration> {
    const fromFile = model.uri.scheme === 'file' ? await fileConfig(model.uri.fsPath) : undefined;
    return mergeConfig(setting<Record<string, unknown>>('markdownlint.config'), fromFile);
}

async function lintErrors(model: monaco.editor.ITextModel): Promise<LintError[] | undefined> {
    const version = model.getVersionId();
    const config = await configFor(model);
    if (model.isDisposed() || model.getVersionId() !== version) return undefined;
    return lint({ strings: { content: model.getValue() }, config, handleRuleFailures: true }).content;
}

/** markdownlint markers for a file that no editor has open, for the workspace problems scan. */
export async function lintMarkdownText(path: string, text: string): Promise<monaco.editor.IMarkerData[]> {
    const config = mergeConfig(setting<Record<string, unknown>>('markdownlint.config'), await fileConfig(path));
    const lines = text.split(/\r?\n/);
    const metrics: LineMetrics = { getLineCount: () => lines.length, getLineMaxColumn: (line) => (lines[line - 1]?.length ?? 0) + 1 };
    const errors = lint({ strings: { content: text }, config, handleRuleFailures: true }).content ?? [];
    return errors.map((error) => toMarker(metrics, error));
}

async function lintModel(model: monaco.editor.ITextModel): Promise<void> {
    if (model.isDisposed()) return;
    if (model.getLanguageId() !== LANGUAGE) {
        clearModel(model);
        return;
    }
    const errors = await lintErrors(model);
    if (!errors || model.isDisposed() || model.getLanguageId() !== LANGUAGE) return;
    const state = stateOf(model);
    state.errors.clear();
    const markers = errors.map((error) => {
        const marker = toMarker(model, error);
        state.errors.set(markerKey(marker), error);
        return marker;
    });
    monaco.editor.setModelMarkers(model, OWNER, markers);
}

function clearModel(model: monaco.editor.ITextModel) {
    const key = model.uri.toString();
    clearTimeout(states.get(key)?.timer);
    states.delete(key);
    monaco.editor.setModelMarkers(model, OWNER, []);
}

function scheduleLint(model: monaco.editor.ITextModel, delay = 500) {
    const state = stateOf(model);
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
        state.timer = undefined;
        void lintModel(model);
    }, delay);
}

function lintAll() {
    for (const model of monaco.editor.getModels()) if (model.getLanguageId() === LANGUAGE) scheduleLint(model, 0);
}

function attach(model: monaco.editor.ITextModel) {
    model.onDidChangeContent(() => {
        if (model.getLanguageId() === LANGUAGE && setting<string>('markdownlint.run') === 'onType') scheduleLint(model);
    });
    model.onDidChangeLanguage(() => scheduleLint(model, 0));
    model.onWillDispose(() => clearModel(model));
    if (model.getLanguageId() === LANGUAGE) scheduleLint(model, 0);
}

/** The edit that applies one fix, following markdownlint's `applyFix` semantics. */
function fixEdit(model: monaco.editor.ITextModel, error: LintError): monaco.languages.TextEdit | undefined {
    if (!error.fixInfo) return undefined;
    const lineNumber = error.fixInfo.lineNumber ?? error.lineNumber;
    if (lineNumber > model.getLineCount()) return undefined;
    const fixed = applyFix(model.getLineContent(lineNumber), error.fixInfo, model.getEOL());
    if (fixed !== null) return { range: new monaco.Range(lineNumber, 1, lineNumber, model.getLineMaxColumn(lineNumber)), text: fixed };
    if (lineNumber < model.getLineCount()) return { range: new monaco.Range(lineNumber, 1, lineNumber + 1, 1), text: '' };
    if (lineNumber === 1) return { range: model.getFullModelRange(), text: '' };
    return { range: new monaco.Range(lineNumber - 1, model.getLineMaxColumn(lineNumber - 1), lineNumber, model.getLineMaxColumn(lineNumber)), text: '' };
}

/** The document text with every fixable violation fixed, from a fresh lint run. */
async function fixedText(model: monaco.editor.ITextModel): Promise<string | undefined> {
    const errors = await lintErrors(model);
    if (!errors) return undefined;
    const text = model.getValue();
    return errors.some((e) => e.fixInfo) ? applyFixes(text, errors) : text;
}

function quickFix(model: monaco.editor.ITextModel, marker: monaco.editor.IMarkerData, error: LintError): monaco.languages.CodeAction | undefined {
    const edit = fixEdit(model, error);
    if (!edit) return undefined;
    return {
        title: `Fix this violation of ${ruleLabel(error)}`,
        kind: 'quickfix',
        diagnostics: [marker],
        isPreferred: true,
        edit: { edits: [{ resource: model.uri, versionId: model.getVersionId(), textEdit: edit }] },
    };
}

function provideCodeActions(model: monaco.editor.ITextModel, context: monaco.languages.CodeActionContext): monaco.languages.CodeActionList {
    const state = states.get(model.uri.toString());
    const actions: monaco.languages.CodeAction[] = [];
    if (!state) return { actions, dispose() {} };
    for (const marker of context.markers) {
        if (marker.source !== OWNER) continue;
        const error = state.errors.get(markerKey(marker));
        if (!error) continue;
        const fix = quickFix(model, marker, error);
        if (fix) actions.push(fix);
        if (error.ruleInformation) {
            const title = `Click for more information about ${ruleLabel(error)}`;
            actions.push({ title, kind: 'quickfix', diagnostics: [marker], command: { id: OPEN_RULE_INFO, title, arguments: [error.ruleInformation] } });
        }
    }
    if ([...state.errors.values()].some((e) => e.fixInfo)) {
        const title = 'Fix all supported markdownlint violations in the document';
        actions.push({ title, kind: 'source.fixAll.markdownlint', command: { id: 'markdownlint.fixAll', title, arguments: [model.uri.toString()] } });
    }
    return { actions, dispose() {} };
}

async function fixAll(uri?: unknown): Promise<void> {
    const model = typeof uri === 'string' ? monaco.editor.getModel(monaco.Uri.parse(uri)) : activeCodeEditor()?.getModel();
    if (!model || model.getLanguageId() !== LANGUAGE) return;
    const fixed = await fixedText(model);
    if (fixed === undefined || model.isDisposed()) return;
    applyText(model, fixed);
    await lintModel(model);
}

function registerProviders() {
    monaco.editor.registerCommand(OPEN_RULE_INFO, (_accessor, target: unknown) => {
        if (typeof target === 'string') void call('fs.openExternal', { target });
    });
    monaco.editor.registerCommand('markdownlint.fixAll', (_accessor, uri: unknown) => void fixAll(uri));
    monaco.languages.registerCodeActionProvider(LANGUAGE, { provideCodeActions: (model, _range, context) => provideCodeActions(model, context) }, { providedCodeActionKinds: ['quickfix', 'source.fixAll.markdownlint'] });
    monaco.languages.registerDocumentFormattingEditProvider(LANGUAGE, {
        displayName: 'markdownlint',
        async provideDocumentFormattingEdits(model) {
            const fixed = await fixedText(model);
            if (fixed === undefined || fixed === model.getValue()) return [];
            return [{ range: model.getFullModelRange(), text: fixed }];
        },
    });
}

export function registerMarkdownlint(): void {
    registerSettings({
        'markdownlint.config': { type: 'object', default: {}, description: 'markdownlint rule configuration, like {"MD013": false}. A .markdownlint.json(c) file in the workspace overrides it.' },
        'markdownlint.run': { type: 'string', default: 'onType', description: 'Lint while typing or only when saving.', enum: ['onType', 'onSave'] },
    });
    registerCommand({ id: 'markdownlint.fixAll', title: 'Fix all supported markdownlint violations in the document', category: 'markdownlint', when: "editorLangId == 'markdown'", run: (uri?: string) => fixAll(uri) });
    registerCommand({ id: 'markdownlint.lintWorkspace', title: 'Lint open Markdown files', category: 'markdownlint', run: () => lintAll() });
    registerProviders();
    for (const model of monaco.editor.getModels()) attach(model);
    monaco.editor.onDidCreateModel(attach);
    bus.fileSaved.on(({ path }) => {
        const model = monaco.editor.getModel(monaco.Uri.file(path));
        if (model?.getLanguageId() === LANGUAGE) scheduleLint(model, 0);
    });
    bus.configChanged.on(lintAll);
    watchConfigFiles(lintAll);
}
