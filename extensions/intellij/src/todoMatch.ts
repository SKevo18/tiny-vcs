export const TODO_TAGS = ['TODO', 'FIXME', 'HACK', 'XXX', 'BUG'] as const;

/**
 * Comment markers the core search looks for. It casts a wide net for speed, and `findCommentTag`
 * then drops the hits that are not in a comment of the file's language.
 */
export const TODO_SEARCH_PATTERN = String.raw`(//|#|/\*|\*|--|<!--|;|%|')\s*(TODO|FIXME|HACK|XXX|BUG)\b`;

export interface CommentSyntax {
    readonly line: readonly string[];
    readonly block: readonly (readonly [string, string])[];
    /** Characters that open and close string literals, skipped while looking for comment markers. */
    readonly quotes: string;
}

export interface CommentTag {
    tag: string;
    /** UTF-16 offset of the tag in the scanned text. */
    index: number;
}

const C_BLOCK = ['/*', '*/'] as const;
const HTML_BLOCK = ['<!--', '-->'] as const;
const CODE_QUOTES = `"'\``;

const C_LIKE: CommentSyntax = { line: ['//'], block: [C_BLOCK], quotes: CODE_QUOTES };
const HASH: CommentSyntax = { line: ['#'], block: [], quotes: CODE_QUOTES };
const DASHES: CommentSyntax = { line: ['--'], block: [], quotes: `"'` };
const SEMICOLON: CommentSyntax = { line: [';'], block: [], quotes: '"' };
const PERCENT: CommentSyntax = { line: ['%'], block: [], quotes: '' };
const MARKUP: CommentSyntax = { line: [], block: [HTML_BLOCK], quotes: '' };
const COMPONENT: CommentSyntax = { line: ['//'], block: [HTML_BLOCK, C_BLOCK], quotes: CODE_QUOTES };
const NONE: CommentSyntax = { line: [], block: [], quotes: '' };
/** Used for files whose language has no entry, so a TODO in an unknown kind of source file still shows. */
const FALLBACK: CommentSyntax = { line: ['//', '#', '--', ';'], block: [C_BLOCK, HTML_BLOCK], quotes: CODE_QUOTES };

const groups: [CommentSyntax, string[]][] = [
    [C_LIKE, ['typescript', 'javascript', 'java', 'c', 'cpp', 'csharp', 'go', 'rust', 'swift', 'kotlin', 'scala', 'dart', 'objective-c', 'scss', 'less', 'groovy', 'json', 'templ', 'glsl', 'hlsl', 'shaderlab', 'solidity', 'yara', 'apex', 'cameligo', 'pascaligo', 'qsharp', 'wgsl', 'typespec']],
    [{ line: ['//'], block: [], quotes: CODE_QUOTES }, ['zig', 'prisma', 'go.mod', 'gleam']],
    [{ line: [], block: [C_BLOCK], quotes: CODE_QUOTES }, ['css']],
    [{ line: ['//', '#'], block: [C_BLOCK], quotes: CODE_QUOTES }, ['php', 'hcl']],
    [{ line: ['#'], block: [C_BLOCK], quotes: CODE_QUOTES }, ['nix']],
    [HASH, ['python', 'shell', 'ruby', 'perl', 'r', 'yaml', 'toml', 'dockerfile', 'makefile', 'just', 'dotenv', 'ignore', 'nginx', 'cmake', 'nim', 'crystal', 'elixir', 'powershell', 'coffeescript', 'julia', 'tcl', 'graphql', 'git-commit', 'git-rebase', 'gopatch', 'sansecsig']],
    [{ line: ['#', ';'], block: [], quotes: '"' }, ['ini']],
    [DASHES, ['sql', 'mysql', 'pgsql', 'lua', 'elm', 'ada', 'redshift']],
    [{ line: ['--'], block: [['{-', '-}']], quotes: '"' }, ['haskell']],
    [SEMICOLON, ['clojure', 'scheme', 'lisp', 'asm']],
    [PERCENT, ['erlang', 'latex', 'tex', 'matlab', 'prolog']],
    [{ line: ["'"], block: [], quotes: '"' }, ['vb']],
    [{ line: ['//'], block: [['(*', '*)']], quotes: '"' }, ['fsharp']],
    [{ line: [], block: [['(*', '*)']], quotes: '"' }, ['ocaml']],
    [{ line: [], block: [['{#', '#}']], quotes: '' }, ['jinja']],
    [{ line: [], block: [['{{--', '--}}'], HTML_BLOCK], quotes: '' }, ['blade']],
    [MARKUP, ['html', 'xml', 'markdown', 'mdx', 'razor', 'handlebars']],
    [COMPONENT, ['vue', 'svelte', 'astro']],
    [NONE, ['plaintext', 'csv', 'log', 'diff']],
];

const syntaxByLanguage = new Map(groups.flatMap(([syntax, ids]) => ids.map((id) => [id, syntax] as const)));

/** Comment markers of a language id as the editor names it. */
export function commentSyntax(languageId: string): CommentSyntax {
    return syntaxByLanguage.get(languageId) ?? FALLBACK;
}

const TAG_AFTER_MARKER = /^[*/!#;%-]*[ \t]*(TODO|FIXME|HACK|XXX|BUG)(?=[:(\s]|$)/;

/** The tag right after a comment marker that ends at `from`, if there is one. */
function tagAfter(text: string, from: number): CommentTag | undefined {
    const match = TAG_AFTER_MARKER.exec(text.slice(from));
    const tag = match?.[1];
    if (!match || !tag) return undefined;
    return { tag, index: from + match[0].length - tag.length };
}

/** Index just past the string literal that opens at `start`, or `start + 1` when it does not close on this line. */
function skipString(text: string, start: number): number {
    const quote = text[start];
    for (let i = start + 1; i < text.length; i += 1) {
        if (text[i] === '\\') i += 1;
        else if (text[i] === quote) return i + 1;
    }
    return start + 1;
}

function blockContinuation(text: string, syntax: CommentSyntax): CommentTag | undefined {
    if (!syntax.block.some(([open]) => open === '/*')) return undefined;
    const start = text.search(/\S/);
    return start !== -1 && text[start] === '*' ? tagAfter(text, start + 1) : undefined;
}

/**
 * Finds a TODO-style tag in comment context on one line of source text, meaning right after a line
 * or block comment marker of the language, outside string literals. A ` * TODO` line counts as the
 * inside of a C-style block comment. Prose mentions of the word, like in Markdown text, do not count.
 */
export function findCommentTag(text: string, syntax: CommentSyntax): CommentTag | undefined {
    const continued = blockContinuation(text, syntax);
    if (continued) return continued;
    let i = 0;
    while (i < text.length) {
        if (syntax.quotes.includes(text.charAt(i))) {
            i = skipString(text, i);
            continue;
        }
        const line = syntax.line.find((marker) => text.startsWith(marker, i));
        if (line) return tagAfter(text, i + line.length);
        const block = syntax.block.find(([open]) => text.startsWith(open, i));
        if (!block) {
            i += 1;
            continue;
        }
        const found = tagAfter(text, i + block[0].length);
        if (found) return found;
        const close = text.indexOf(block[1], i + block[0].length);
        if (close === -1) return undefined;
        i = close + block[1].length;
    }
    return undefined;
}
