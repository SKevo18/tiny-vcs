import * as monaco from 'monaco-editor';
import { createEffect, createRoot, on } from 'solid-js';
import { registerEditorContribution, trackLineMarkers } from '@/editor/contributions';
import { allDocuments } from '@/editor/documents';
import { attachInlineValues, type InlineValueFrame, provideEvaluatableExpression } from '@/extensions/host/main/languages-debug';
import { showContextMenu } from '@/workbench/contextmenu';
import { type Breakpoint, breakpointAt, breakpointIcon, breakpointStatus, breakpoints, breakpointsActive, moveBreakpoints, removeBreakpoints, toggleBreakpoint, updateBreakpoint } from './breakpoints';
import { editBreakpoint } from './breakpointInput';
import { debugVersion, evaluate, focusedFrame, focusedSession, focusedThread, runToLine, sessions, topFrame } from './manager';

interface TrackedModel {
    path: string;
    /** Decoration ids in the same order as `breakpoints`. */
    decorations: string[];
    breakpoints: Breakpoint[];
}

const tracked = new Map<monaco.editor.ITextModel, TrackedModel>();

function pathOfModel(model: monaco.editor.ITextModel): string | undefined {
    return allDocuments().find((d) => d.model === model)?.path;
}

function hoverText(breakpoint: Breakpoint): string {
    const status = breakpointStatus().get(breakpoint.id);
    const parts = [breakpoint.logMessage ? `Log Message: ${breakpoint.logMessage}` : breakpoint.condition ? `Expression: ${breakpoint.condition}` : 'Breakpoint'];
    if (breakpoint.hitCondition) parts.push(`Hit Count: ${breakpoint.hitCondition}`);
    if (status && !status.verified) parts.push(status.message ?? 'Unverified breakpoint');
    if (!breakpoint.enabled) parts.push('Disabled');
    return parts.join('\n\n');
}

function decorationFor(breakpoint: Breakpoint, sessionActive: boolean): monaco.editor.IModelDeltaDecoration {
    const { icon, unverified } = breakpointIcon(breakpoint, sessionActive);
    return {
        range: new monaco.Range(breakpoint.line, 1, breakpoint.line, 1),
        options: {
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            glyphMarginClassName: `codicon codicon-${icon} debug-breakpoint-glyph${unverified ? ' unverified' : ''}${breakpoint.enabled && breakpointsActive() ? '' : ' disabled'}`,
            glyphMarginHoverMessage: { value: hoverText(breakpoint) },
            overviewRuler: { color: 'rgba(229, 20, 0, 0.6)', position: monaco.editor.OverviewRulerLane.Left },
            zIndex: 2,
        },
    };
}

function render(model: monaco.editor.ITextModel, state: TrackedModel) {
    const active = sessions().length > 0;
    state.breakpoints = breakpoints().filter((b) => b.path === state.path);
    state.decorations = model.deltaDecorations(state.decorations, state.breakpoints.map((b) => decorationFor(b, active)));
}

/** Reads breakpoint lines back from their decorations after edits moved them. */
function syncLines(model: monaco.editor.ITextModel, state: TrackedModel) {
    const moves = new Map<string, number>();
    for (const [index, id] of state.decorations.entries()) {
        const range = model.getDecorationRange(id);
        const breakpoint = state.breakpoints[index];
        if (range && breakpoint && range.startLineNumber !== breakpoint.line) moves.set(breakpoint.id, range.startLineNumber);
    }
    moveBreakpoints(moves);
}

function track(model: monaco.editor.ITextModel) {
    if (tracked.has(model)) return;
    const path = pathOfModel(model);
    if (!path || path.startsWith('untitled:')) return;
    trackLineMarkers(tracked, model, { path, decorations: [], breakpoints: [] }, { sync: syncLines, render });
}

function redrawAll() {
    for (const [model, state] of tracked) render(model, state);
}

function glyphMenu(event: MouseEvent, path: string, line: number) {
    const existing = breakpointAt(path, line);
    const stopped = focusedSession()?.state() === 'stopped';
    const runToCursor = { label: 'Run to Line', disabled: !stopped, run: () => runToLine(path, line) };
    if (!existing) {
        showContextMenu(event, [
            { label: 'Add Breakpoint', run: () => toggleBreakpoint(path, line) },
            { label: 'Add Conditional Breakpoint...', run: () => editBreakpoint(path, line, 'condition') },
            { label: 'Add Logpoint...', run: () => editBreakpoint(path, line, 'logMessage') },
            { separator: true },
            runToCursor,
        ]);
        return;
    }
    showContextMenu(event, [
        { label: existing.logMessage ? 'Remove Logpoint' : 'Remove Breakpoint', run: () => removeBreakpoints([existing]) },
        { label: existing.logMessage ? 'Edit Logpoint...' : 'Edit Condition...', run: () => editBreakpoint(path, line, existing.logMessage ? 'logMessage' : 'condition') },
        { label: 'Edit Hit Count...', run: () => editBreakpoint(path, line, 'hitCondition') },
        { label: existing.enabled ? 'Disable Breakpoint' : 'Enable Breakpoint', run: () => updateBreakpoint(existing.id, { enabled: !existing.enabled }) },
        { separator: true },
        runToCursor,
    ]);
}

function attachGlyphMargin(editor: monaco.editor.ICodeEditor): monaco.IDisposable[] {
    const hint = editor.createDecorationsCollection();
    const pathOf = () => {
        const model = editor.getModel();
        return model ? tracked.get(model)?.path : undefined;
    };
    return [
        editor.onMouseMove((e) => {
            const path = pathOf();
            const line = e.target.position?.lineNumber;
            if (!path || !line || e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || breakpointAt(path, line)) {
                hint.clear();
                return;
            }
            hint.set([{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'codicon codicon-debug-breakpoint debug-breakpoint-hint' } }]);
        }),
        editor.onMouseLeave(() => hint.clear()),
        editor.onMouseDown((e) => {
            const path = pathOf();
            const line = e.target.position?.lineNumber;
            if (!path || !line || e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.event.leftButton) return;
            e.event.preventDefault();
            const existing = breakpointAt(path, line);
            if (existing && e.event.shiftKey) updateBreakpoint(existing.id, { enabled: !existing.enabled });
            else toggleBreakpoint(path, line);
            hint.clear();
        }),
        editor.onContextMenu((e) => {
            const path = pathOf();
            const line = e.target.position?.lineNumber;
            if (!path || !line || e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
            glyphMenu(e.event.browserEvent, path, line);
        }),
    ];
}

function stackFrameDecorations(path: string): monaco.editor.IModelDeltaDecoration[] {
    const top = topFrame();
    const focused = focusedFrame();
    const out: monaco.editor.IModelDeltaDecoration[] = [];
    const add = (line: number, kind: 'top' | 'focused') => {
        // One glyph shows per line, so a breakpoint under the frame becomes the base icon with the arrow drawn on top.
        const breakpoint = breakpointAt(path, line);
        const base = breakpoint ? `${breakpointIcon(breakpoint, true).icon} with-breakpoint` : kind === 'top' ? 'debug-stackframe' : 'debug-stackframe-focused';
        out.push({
            range: new monaco.Range(line, 1, line, 1),
            options: {
                isWholeLine: true,
                glyphMarginClassName: `codicon codicon-${base} debug-stackframe-glyph ${kind}`,
                className: `debug-${kind}-stackframe-line`,
                stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
                zIndex: 3,
            },
        });
    };
    if (top?.source?.path === path) add(top.line, 'top');
    if (focused && focused !== top && focused.source?.path === path) add(focused.line, 'focused');
    return out;
}

function attachStackFrames(editor: monaco.editor.ICodeEditor): () => void {
    const collection = editor.createDecorationsCollection();
    return createRoot((dispose) => {
        const refresh = () => {
            const model = editor.getModel();
            const path = model ? pathOfModel(model) : undefined;
            collection.set(path ? stackFrameDecorations(path) : []);
        };
        const subscription = editor.onDidChangeModel(refresh);
        createEffect(on([debugVersion, focusedThread, breakpoints], refresh));
        return () => {
            subscription.dispose();
            collection.clear();
            dispose();
        };
    });
}

/** The dotted expression under the cursor, like `self.items` or `p.Name`, ending at the hovered word. */
function expressionAt(model: monaco.editor.ITextModel, position: monaco.Position): { text: string; range: monaco.Range } | undefined {
    const line = model.getLineContent(position.lineNumber);
    for (const match of line.matchAll(/[A-Za-z_$][\w$]*(?:(?:\.|->)[A-Za-z_$][\w$]*)*/g)) {
        const start = match.index + 1;
        const end = start + match[0].length;
        if (position.column < start || position.column > end) continue;
        const wordEnd = match[0].slice(position.column - start).search(/[^\w$]/);
        const text = wordEnd === -1 ? match[0] : match[0].slice(0, position.column - start + wordEnd);
        return { text, range: new monaco.Range(position.lineNumber, start, position.lineNumber, start + text.length) };
    }
    return undefined;
}

function registerHover() {
    monaco.languages.registerHoverProvider('*', {
        async provideHover(model, position) {
            const session = focusedSession();
            if (!session || session.state() !== 'stopped') return null;
            const expression = (await provideEvaluatableExpression(model, position)) ?? expressionAt(model, position);
            if (!expression) return null;
            const context = session.capabilities().supportsEvaluateForHovers ? 'hover' : 'repl';
            const result = await evaluate(expression.text, context, session).catch(() => undefined);
            if (!result?.result) return null;
            const fence = result.result.includes('```') ? '````' : '```';
            const type = result.type ? ` (${result.type})` : '';
            return { range: expression.range, contents: [{ value: `**${expression.text}**${type}` }, { value: `${fence}\n${result.result}\n${fence}` }] };
        },
    });
}

/** The stopped frame for the inline values of extension providers. */
function inlineValueFrame(): InlineValueFrame | undefined {
    const session = focusedSession();
    const frame = focusedFrame();
    if (!session || session.state() !== 'stopped' || !frame?.source?.path) return undefined;
    return { path: frame.source.path, frameId: frame.id, line: frame.line, column: frame.column, request: (command, args) => session.request(command, args) };
}

export function registerDebugEditor(): void {
    registerEditorContribution((editor) => {
        // Code editors start without a glyph margin, and breakpoints live there.
        editor.updateOptions({ glyphMargin: true });
        const attach = () => {
            const model = editor.getModel();
            if (model) track(model);
        };
        attach();
        const disposables = [editor.onDidChangeModel(attach), ...attachGlyphMargin(editor)];
        const disposeFrames = attachStackFrames(editor);
        const disposeValues = attachInlineValues(editor, inlineValueFrame);
        return () => {
            disposables.forEach((d) => d.dispose());
            disposeFrames();
            disposeValues();
        };
    });
    registerHover();
    createRoot(() => {
        createEffect(on([breakpoints, breakpointStatus, breakpointsActive, () => sessions().length > 0], redrawAll, { defer: true }));
    });
}
