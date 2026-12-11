import type * as monaco from 'monaco-editor';
import { registerEditorContribution } from '@/editor/contributions';
import { bus } from '@/lib/bus';
import { debounce } from '@/lib/emitter';
import { setting } from '@/lib/settings';

interface CommentSyntax {
    line: string[];
    block: boolean;
}

interface UserTag {
    tag?: unknown;
    color?: unknown;
    strikethrough?: unknown;
    backgroundColor?: unknown;
    bold?: unknown;
    italic?: unknown;
}

interface Tag {
    text: string;
    lower: string;
    className: string;
    word: boolean;
}

const SLASH = { line: ['//'], block: true };
const HASH = { line: ['#'], block: false };
const DASH = { line: ['--'], block: false };

const SYNTAX: Record<string, CommentSyntax> = {
    php: { line: ['//', '#'], block: true },
    sql: { line: ['--'], block: true },
    mysql: { line: ['--', '#'], block: true },
    pgsql: { line: ['--'], block: true },
    css: { line: [], block: true },
    lua: DASH,
    haskell: DASH,
};

const SLASH_LANGUAGES = [
    'typescript',
    'javascript',
    'typescriptreact',
    'javascriptreact',
    'go',
    'java',
    'csharp',
    'c',
    'cpp',
    'rust',
    'kotlin',
    'swift',
    'scala',
    'dart',
    'scss',
    'less',
    'vue',
    'svelte',
    'groovy',
    'yara',
    'jsonc',
    'json',
    'templ',
    'prisma',
    'zig',
    'glsl',
    'hlsl',
    'shaderlab',
    'objective-c',
    'fsharp',
    'protobuf',
    'graphql',
    'go.mod',
    'gleam',
];

const HASH_LANGUAGES = [
    'python',
    'shell',
    'yaml',
    'ruby',
    'perl',
    'toml',
    'dockerfile',
    'makefile',
    'r',
    'powershell',
    'dotenv',
    'ignore',
    'just',
    'nix',
    'elixir',
    'coffeescript',
    'julia',
    'nim',
    'crystal',
    'cmake',
    'hcl',
    'ini',
    'nginx',
    'git-commit',
    'git-rebase',
];

for (const id of SLASH_LANGUAGES) SYNTAX[id] ??= SLASH;
for (const id of HASH_LANGUAGES) SYNTAX[id] ??= HASH;

const BUILT_IN: Tag[] = [
    { text: '!', lower: '!', className: 'bc-alert', word: false },
    { text: '?', lower: '?', className: 'bc-query', word: false },
    { text: '//', lower: '//', className: 'bc-strike', word: false },
    { text: 'todo', lower: 'todo', className: 'bc-todo', word: true },
    { text: '*', lower: '*', className: 'bc-highlight', word: false },
];

/** Files longer than this only get decorations around the visible lines. */
const FULL_SCAN_LINES = 3000;
const MARGIN_LINES = 150;

let styleElement: HTMLStyleElement | undefined;
let cachedTagsKey = '';
let cachedTags: Tag[] = BUILT_IN;

function escapeRegExp(text: string): string {
    return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function cssColor(value: unknown): string | undefined {
    return typeof value === 'string' && CSS.supports('color', value) ? value : undefined;
}

function userTagRule(tag: UserTag, className: string): string {
    const parts = [`color: ${cssColor(tag.color) ?? 'inherit'}`];
    const background = cssColor(tag.backgroundColor);
    if (background && background !== 'transparent') parts.push(`background-color: ${background}`);
    if (tag.strikethrough === true) parts.push('text-decoration: line-through');
    if (tag.bold === true) parts.push('font-weight: bold');
    if (tag.italic === true) parts.push('font-style: italic');
    return `.monaco-editor .${className} { ${parts.join('; ')}; }`;
}

/** Built-in tags plus the ones from `comments.highlight.tags`. User tags with the same text win. */
function activeTags(): Tag[] {
    const raw = setting<unknown>('comments.highlight.tags');
    const list = Array.isArray(raw) ? (raw as UserTag[]) : [];
    const key = JSON.stringify(list);
    if (key === cachedTagsKey) return cachedTags;
    cachedTagsKey = key;
    const rules: string[] = [];
    const user: Tag[] = [];
    for (const [index, entry] of list.entries()) {
        if (typeof entry?.tag !== 'string' || !entry.tag) continue;
        const className = `bc-user-${index}`;
        rules.push(userTagRule(entry, className));
        user.push({ text: entry.tag, lower: entry.tag.toLowerCase(), className, word: /\w$/.test(entry.tag) });
    }
    styleElement ??= document.head.appendChild(document.createElement('style'));
    styleElement.textContent = rules.join('\n');
    const userTexts = new Set(user.map((t) => t.lower));
    cachedTags = [...user, ...BUILT_IN.filter((t) => !userTexts.has(t.lower))].toSorted((a, b) => b.text.length - a.text.length);
    return cachedTags;
}

function matchTag(text: string, tags: Tag[]): Tag | undefined {
    const lower = text.toLowerCase();
    return tags.find((tag) => lower.startsWith(tag.lower) && (!tag.word || !/\w/.test(lower.charAt(tag.lower.length))));
}

/** Column (0-based) where a highlighted comment starts on this line, with the tag that matched. */
function scanLine(line: string, syntax: CommentSyntax, tags: Tag[], markers: RegExp | undefined): { start: number; tag: Tag } | undefined {
    if (syntax.block) {
        const block = /^(\s*)(\/\*+|\*)(?!\/)\s*/.exec(line);
        if (block) {
            const tag = matchTag(line.slice(block[0].length), tags);
            if (tag) return { start: block[1].length, tag };
        }
    }
    if (!markers) return undefined;
    markers.lastIndex = 0;
    for (let match = markers.exec(line); match; match = markers.exec(line)) {
        const start = match.index + match[1].length;
        const tag = matchTag(line.slice(match.index + match[0].length), tags);
        if (tag) return { start, tag };
    }
    return undefined;
}

function markerPattern(syntax: CommentSyntax): RegExp | undefined {
    if (syntax.line.length === 0) return undefined;
    const alternatives = syntax.line.map(escapeRegExp).join('|');
    return new RegExp(String.raw`(^\s*|\s)(?:${alternatives})\s*`, 'g');
}

function lineRanges(editor: monaco.editor.ICodeEditor, model: monaco.editor.ITextModel): [number, number][] {
    const count = model.getLineCount();
    if (count <= FULL_SCAN_LINES) return [[1, count]];
    return editor.getVisibleRanges().map((range) => [Math.max(1, range.startLineNumber - MARGIN_LINES), Math.min(count, range.endLineNumber + MARGIN_LINES)]);
}

function computeDecorations(editor: monaco.editor.ICodeEditor): monaco.editor.IModelDeltaDecoration[] {
    const model = editor.getModel();
    if (!model || !setting<boolean>('comments.highlight.enabled')) return [];
    const syntax = SYNTAX[model.getLanguageId()];
    if (!syntax) return [];
    const tags = activeTags();
    const markers = markerPattern(syntax);
    const out: monaco.editor.IModelDeltaDecoration[] = [];
    const seen = new Set<number>();
    for (const [from, to] of lineRanges(editor, model)) {
        for (let line = from; line <= to; line += 1) {
            if (seen.has(line)) continue;
            seen.add(line);
            const text = model.getLineContent(line);
            if (line === 1 && text.startsWith('#!')) continue;
            const hit = scanLine(text, syntax, tags, markers);
            if (!hit) continue;
            out.push({
                range: { startLineNumber: line, startColumn: hit.start + 1, endLineNumber: line, endColumn: text.length + 1 },
                options: { inlineClassName: hit.tag.className },
            });
        }
    }
    return out;
}

/** Colors tagged comments like the Better Comments extension, such as `// ! warning` or `# TODO`. */
export function registerBetterComments(): void {
    registerEditorContribution((editor) => {
        const decorations = editor.createDecorationsCollection();
        const update = debounce(() => decorations.set(computeDecorations(editor)), 120);
        const subscriptions = [
            editor.onDidChangeModel(() => {
                decorations.clear();
                update();
            }),
            editor.onDidChangeModelContent(update),
            editor.onDidChangeModelLanguage(update),
            editor.onDidScrollChange((event) => {
                if (event.scrollTopChanged && (editor.getModel()?.getLineCount() ?? 0) > FULL_SCAN_LINES) update();
            }),
        ];
        const offConfig = bus.configChanged.on(update);
        update();
        return () => {
            update.cancel();
            offConfig();
            for (const subscription of subscriptions) subscription.dispose();
            decorations.clear();
        };
    });
}
