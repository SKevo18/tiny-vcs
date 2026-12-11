import * as monaco from 'monaco-editor';
import { type Accessor, createEffect, createRoot, on } from 'solid-js';
import type { Disposer } from '../../../lib/emitter';
import type { RangeDto } from '../dto';
import type { InlineValueDto } from '../runtime/languages-features';
import { rangeFromDto, selectorScore } from './languages-convert';
import './languages-debug.css';

type Evaluatable = (model: monaco.editor.ITextModel, position: monaco.IPosition, token: monaco.CancellationToken) => Promise<{ range: RangeDto; expression?: string } | null>;
type InlineValues = (model: monaco.editor.ITextModel, viewport: monaco.IRange, context: { frameId: number; stoppedLocation: monaco.IRange }, token: monaco.CancellationToken) => Promise<InlineValueDto[] | null>;

interface Entry<T> {
    selector: monaco.languages.LanguageSelector;
    provide: T;
}

const evaluatables = new Set<Entry<Evaluatable>>();
const inlineValueProviders = new Set<Entry<InlineValues>>();

function add<T>(set: Set<Entry<T>>, selector: monaco.languages.LanguageSelector, provide: T): monaco.IDisposable {
    const entry = { selector, provide };
    set.add(entry);
    return { dispose: () => set.delete(entry) };
}

export function addEvaluatableExpressionProvider(selector: monaco.languages.LanguageSelector, provide: Evaluatable): monaco.IDisposable {
    return add(evaluatables, selector, provide);
}

export function addInlineValuesProvider(selector: monaco.languages.LanguageSelector, provide: InlineValues): monaco.IDisposable {
    return add(inlineValueProviders, selector, provide);
}

function ordered<T>(set: Set<Entry<T>>, model: monaco.editor.ITextModel): T[] {
    return [...set]
        .map((entry) => ({ entry, score: selectorScore(entry.selector, model) }))
        .filter((s) => s.score > 0)
        .toSorted((a, b) => b.score - a.score)
        .map((s) => s.entry.provide);
}

/**
 * What extensions say to evaluate when the user hovers over a position while the debugger is stopped. The first
 * provider with an answer wins. The expression defaults to the text of the range. Undefined when none answers.
 */
export async function provideEvaluatableExpression(model: monaco.editor.ITextModel, position: monaco.IPosition): Promise<{ text: string; range: monaco.Range } | undefined> {
    const source = new monaco.CancellationTokenSource();
    for (const provide of ordered(evaluatables, model)) {
        const result = await provide(model, position, source.token);
        if (!result) continue;
        const range = monaco.Range.lift(rangeFromDto(result.range));
        return { text: result.expression ?? model.getValueInRange(range), range };
    }
    return undefined;
}

/** The minimal debug session the inline values need. `request` sends a Debug Adapter Protocol request. */
export interface InlineValueFrame {
    path: string;
    frameId: number;
    line: number;
    column: number;
    request<T>(command: string, args?: unknown): Promise<T>;
}

interface Variable {
    name: string;
    value: string;
}

/** The variables of every cheap scope of the frame, fetched once per refresh. */
type FrameVariables = { scopes?: Promise<Variable[][]> };

async function lookupVariable(frame: InlineValueFrame, name: string, caseSensitive: boolean, cache: FrameVariables): Promise<string | undefined> {
    cache.scopes ??= frame
        .request<{ scopes: { variablesReference: number; expensive?: boolean }[] }>('scopes', { frameId: frame.frameId })
        .then((body) => Promise.all(body.scopes.filter((s) => !s.expensive).map((scope) => frame.request<{ variables: Variable[] }>('variables', { variablesReference: scope.variablesReference }).then((b) => b.variables))));
    const wanted = caseSensitive ? name : name.toLowerCase();
    for (const variables of await cache.scopes) {
        const found = variables.find((v) => (caseSensitive ? v.name : v.name.toLowerCase()) === wanted);
        if (found) return found.value;
    }
    return undefined;
}

async function resolveValue(value: InlineValueDto, model: monaco.editor.ITextModel, frame: InlineValueFrame, cache: FrameVariables): Promise<string | undefined> {
    if (value.kind === 'text') return value.text;
    const name = (value.kind === 'variable' ? value.variableName : value.expression) ?? model.getValueInRange(rangeFromDto(value.range));
    const result = value.kind === 'variable' ? await lookupVariable(frame, name, value.caseSensitiveLookup, cache) : (await frame.request<{ result: string }>('evaluate', { expression: name, frameId: frame.frameId, context: 'watch' })).result;
    return result === undefined ? undefined : `${name} = ${result}`;
}

const MAX_VALUE_LENGTH = 120;

/** Inline values grouped by line and rendered after its end, like VS Code's `debug.inlineValues`. */
async function inlineValueDecorations(model: monaco.editor.ITextModel, viewport: monaco.IRange, frame: InlineValueFrame, token: monaco.CancellationToken): Promise<monaco.editor.IModelDeltaDecoration[]> {
    const stoppedLocation = new monaco.Range(frame.line, frame.column, frame.line, frame.column);
    const values = (await Promise.all(ordered(inlineValueProviders, model).map((provide) => provide(model, viewport, { frameId: frame.frameId, stoppedLocation }, token).catch(() => null)))).flatMap((list) => list ?? []);
    const cache: FrameVariables = {};
    const byLine = new Map<number, string[]>();
    for (const value of values) {
        const text = await resolveValue(value, model, frame, cache).catch(() => undefined);
        if (text === undefined || token.isCancellationRequested) continue;
        const line = value.range.start.line + 1;
        byLine.set(line, [...(byLine.get(line) ?? []), text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text]);
    }
    return [...byLine].map(([line, texts]) => {
        const column = model.getLineMaxColumn(line);
        return { range: new monaco.Range(line, column, line, column), options: { description: 'debug-inline-value', after: { content: `  ${texts.join(', ')}`, inlineClassName: 'debug-inline-value' }, showIfCollapsed: true } };
    });
}

/**
 * Shows the inline values extension providers give for the stopped frame in an editor that shows its file.
 * `frame` is reactive, so the values follow stepping and frame selection.
 */
export function attachInlineValues(editor: monaco.editor.ICodeEditor, frame: Accessor<InlineValueFrame | undefined>): Disposer {
    const collection = editor.createDecorationsCollection();
    let source: monaco.CancellationTokenSource | undefined;
    const refresh = (current: InlineValueFrame | undefined) => {
        source?.cancel();
        const model = editor.getModel();
        if (!current || !model || model.uri.scheme !== 'file' || model.uri.fsPath !== current.path || ordered(inlineValueProviders, model).length === 0) {
            collection.clear();
            return;
        }
        const token = (source = new monaco.CancellationTokenSource()).token;
        const viewport = editor.getVisibleRanges().reduce((all, range) => all.plusRange(range), new monaco.Range(current.line, 1, current.line, 1));
        void inlineValueDecorations(model, viewport, current, token).then((decorations) => {
            if (!token.isCancellationRequested) collection.set(decorations);
        });
    };
    return createRoot((dispose) => {
        createEffect(on(frame, refresh));
        const subscription = editor.onDidChangeModel(() => refresh(frame()));
        return () => {
            source?.cancel();
            subscription.dispose();
            collection.clear();
            dispose();
        };
    });
}
