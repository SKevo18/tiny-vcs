import * as monaco from 'monaco-editor';
import type { AttachmentDto, DecorationOptionsDto, DecorationRenderDto } from '../dto';
import type { HostConnection } from './connection';
import { editorsShowing, toMonacoRange } from './documents';

let sheet: CSSStyleSheet | undefined;

function styleSheet(): CSSStyleSheet {
    if (!sheet) {
        const element = document.createElement('style');
        element.dataset.owner = 'extension-decorations';
        document.head.append(element);
        sheet = element.sheet ?? undefined;
        if (!sheet) throw new Error('cannot create the decoration style sheet');
    }
    return sheet;
}

/** VS Code passes theme colors as `{ id }`. They map to Tiny VSC's `--vscode-*` variables. */
function color(value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string') return `var(--vscode-${value.id.replaceAll('.', '-')})`;
    return undefined;
}

const CSS_KEYS: Record<string, string> = {
    color: 'color',
    backgroundColor: 'background-color',
    border: 'border',
    borderColor: 'border-color',
    borderRadius: 'border-radius',
    borderStyle: 'border-style',
    borderWidth: 'border-width',
    outline: 'outline',
    fontStyle: 'font-style',
    fontWeight: 'font-weight',
    textDecoration: 'text-decoration',
    opacity: 'opacity',
    cursor: 'cursor',
    margin: 'margin',
    width: 'width',
    height: 'height',
};

function declarations(options: Record<string, unknown>): string {
    const parts: string[] = [];
    for (const [key, property] of Object.entries(CSS_KEYS)) {
        const value = key.toLowerCase().includes('color') ? color(options[key]) : options[key];
        if (typeof value === 'string' && value) parts.push(`${property}: ${value};`);
    }
    return parts.join(' ');
}

let nextClass = 1;
const attachmentClasses = new Map<string, string>();

function attachmentClass(attachment: AttachmentDto): string {
    const key = JSON.stringify(attachment);
    let name = attachmentClasses.get(key);
    if (!name) {
        name = `ext-dec-a${nextClass++}`;
        styleSheet().insertRule(`.${name} { ${declarations({ ...attachment })} }`);
        attachmentClasses.set(key, name);
    }
    return name;
}

interface DecorationType {
    className?: string;
    options: DecorationRenderDto;
}

const types = new Map<string, DecorationType>();
const collections = new Map<string, Map<monaco.editor.ICodeEditor, monaco.editor.IEditorDecorationsCollection>>();

function themed(options: DecorationRenderDto): DecorationRenderDto {
    const dark = !document.body.classList.contains('vs');
    return { ...options, ...(dark ? options.dark : options.light) };
}

function createType(key: string, raw: DecorationRenderDto) {
    const options = themed(raw);
    const css = declarations({ ...options });
    let className: string | undefined;
    if (css) {
        className = `ext-dec-${key}`;
        styleSheet().insertRule(`.${className} { ${css} }`);
    }
    types.set(key, { className, options });
}

function attachment(base: AttachmentDto | undefined, override: AttachmentDto | undefined): monaco.editor.InjectedTextOptions | undefined {
    const merged = { ...base, ...override };
    if (!merged.contentText) return undefined;
    const { contentText, ...style } = merged;
    return { content: contentText, inlineClassName: attachmentClass(style), cursorStops: monaco.editor.InjectedTextCursorStops.None };
}

function toDecoration(type: DecorationType, item: DecorationOptionsDto): monaco.editor.IModelDeltaDecoration {
    const { options } = type;
    const ruler = color(options.overviewRulerColor);
    return {
        range: toMonacoRange(item.range),
        options: {
            inlineClassName: options.isWholeLine ? undefined : type.className,
            className: options.isWholeLine ? type.className : undefined,
            isWholeLine: options.isWholeLine,
            hoverMessage: item.hoverMessage?.map((m) => ({ value: m.value, isTrusted: m.isTrusted, supportThemeIcons: m.supportThemeIcons })),
            before: attachment(options.before, item.renderOptions?.before),
            after: attachment(options.after, item.renderOptions?.after),
            overviewRuler: ruler ? { color: ruler, position: monaco.editor.OverviewRulerLane.Center } : undefined,
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
    };
}

function setDecorations(uri: string, key: string, items: DecorationOptionsDto[]) {
    const type = types.get(key);
    if (!type) return;
    const byEditor = collections.get(key) ?? new Map<monaco.editor.ICodeEditor, monaco.editor.IEditorDecorationsCollection>();
    collections.set(key, byEditor);
    const decorations = items.map((item) => toDecoration(type, item));
    for (const editor of editorsShowing(uri)) {
        let collection = byEditor.get(editor);
        if (!collection) {
            collection = editor.createDecorationsCollection();
            byEditor.set(editor, collection);
            editor.onDidDispose(() => byEditor.delete(editor));
        }
        collection.set(decorations);
    }
}

function disposeType(scoped: string) {
    for (const collection of collections.get(scoped)?.values() ?? []) collection.clear();
    collections.delete(scoped);
    types.delete(scoped);
}

export function installDecorations(connection: HostConnection): void {
    connection.rpc.handle('$createDecorationType', (key: string, options: DecorationRenderDto) => createType(`${connection.id}-${key}`, options));
    connection.rpc.handle('$disposeDecorationType', (key: string) => disposeType(`${connection.id}-${key}`));
    connection.rpc.handle('$setDecorations', (_editorId: string, uri: string, key: string, items: DecorationOptionsDto[]) => setDecorations(uri, `${connection.id}-${key}`, items));
    connection.onDispose(() => {
        for (const scoped of [...types.keys()]) if (scoped.startsWith(`${connection.id}-`)) disposeType(scoped);
    });
}
