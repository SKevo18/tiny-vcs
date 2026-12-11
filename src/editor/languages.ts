import * as monaco from 'monaco-editor';
import type { Disposer } from '../lib/emitter';
import { globToRegExp } from '../lib/glob';
import { basename, extname } from '../lib/paths';
import { setting } from '../lib/settings';

interface ExtraLanguage {
    id: string;
    aliases: string[];
    extensions?: string[];
    filenames?: string[];
    lineComment?: string;
    blockComment?: [string, string];
}

/** Languages Monaco does not ship. Highlighting comes from shiki TextMate grammars. */
const EXTRA_LANGUAGES: ExtraLanguage[] = [
    { id: 'vue', aliases: ['Vue'], extensions: ['.vue'], blockComment: ['<!--', '-->'] },
    { id: 'svelte', aliases: ['Svelte'], extensions: ['.svelte'], blockComment: ['<!--', '-->'] },
    { id: 'astro', aliases: ['Astro'], extensions: ['.astro'], blockComment: ['<!--', '-->'] },
    { id: 'templ', aliases: ['Templ'], extensions: ['.templ'], lineComment: '//', blockComment: ['/*', '*/'] },
    { id: 'toml', aliases: ['TOML'], extensions: ['.toml'], filenames: ['Cargo.lock', 'uv.lock', 'poetry.lock', 'Pipfile'], lineComment: '#' },
    { id: 'just', aliases: ['Just'], extensions: ['.just'], filenames: ['justfile', 'Justfile', '.justfile'], lineComment: '#' },
    { id: 'makefile', aliases: ['Makefile'], extensions: ['.mk', '.mak'], filenames: ['Makefile', 'makefile', 'GNUmakefile'], lineComment: '#' },
    { id: 'go.mod', aliases: ['Go Module'], filenames: ['go.mod', 'go.work'], lineComment: '//' },
    { id: 'dotenv', aliases: ['Environment'], extensions: ['.env'], filenames: ['.env', '.env.local', '.env.example', '.env.development', '.env.production', '.env.test'], lineComment: '#' },
    { id: 'ignore', aliases: ['Ignore'], filenames: ['.gitignore', '.dockerignore', '.npmignore', '.prettierignore', '.eslintignore', '.ignore', '.vscodeignore'], lineComment: '#' },
    { id: 'nginx', aliases: ['Nginx'], filenames: ['nginx.conf'], extensions: ['.nginx'], lineComment: '#' },
    { id: 'prisma', aliases: ['Prisma'], extensions: ['.prisma'], lineComment: '//' },
    { id: 'zig', aliases: ['Zig'], extensions: ['.zig'], lineComment: '//' },
    { id: 'nix', aliases: ['Nix'], extensions: ['.nix'], lineComment: '#', blockComment: ['/*', '*/'] },
    { id: 'diff', aliases: ['Diff'], extensions: ['.diff', '.patch', '.rej'] },
    { id: 'git-commit', aliases: ['Git Commit Message'], filenames: ['COMMIT_EDITMSG', 'MERGE_MSG', 'TAG_EDITMSG'], lineComment: '#' },
    { id: 'git-rebase', aliases: ['Git Rebase Message'], filenames: ['git-rebase-todo'], lineComment: '#' },
    { id: 'groovy', aliases: ['Groovy', 'Gradle'], extensions: ['.groovy', '.gradle', '.gvy'], lineComment: '//', blockComment: ['/*', '*/'] },
    { id: 'cmake', aliases: ['CMake'], extensions: ['.cmake'], filenames: ['CMakeLists.txt'], lineComment: '#' },
    { id: 'hlsl', aliases: ['HLSL'], extensions: ['.hlsl', '.hlsli', '.fx', '.cginc', '.compute'], lineComment: '//', blockComment: ['/*', '*/'] },
    { id: 'shaderlab', aliases: ['ShaderLab'], extensions: ['.shader'], lineComment: '//', blockComment: ['/*', '*/'] },
    { id: 'glsl', aliases: ['GLSL'], extensions: ['.glsl', '.vert', '.frag', '.geom', '.comp'], lineComment: '//', blockComment: ['/*', '*/'] },
    { id: 'haskell', aliases: ['Haskell'], extensions: ['.hs'], lineComment: '--', blockComment: ['{-', '-}'] },
    { id: 'ocaml', aliases: ['OCaml'], extensions: ['.ml', '.mli'], blockComment: ['(*', '*)'] },
    { id: 'erlang', aliases: ['Erlang'], extensions: ['.erl', '.hrl'], lineComment: '%' },
    { id: 'gleam', aliases: ['Gleam'], extensions: ['.gleam'], lineComment: '//' },
    { id: 'nim', aliases: ['Nim'], extensions: ['.nim'], lineComment: '#' },
    { id: 'crystal', aliases: ['Crystal'], extensions: ['.cr'], lineComment: '#' },
    { id: 'jinja', aliases: ['Jinja'], extensions: ['.j2', '.jinja', '.jinja2'], blockComment: ['{#', '#}'] },
    { id: 'blade', aliases: ['Blade'], extensions: ['.blade.php'], blockComment: ['{{--', '--}}'] },
    { id: 'csv', aliases: ['CSV'], extensions: ['.csv', '.tsv'] },
    { id: 'log', aliases: ['Log'], extensions: ['.log'] },
    { id: 'yara', aliases: ['YARA'], extensions: ['.yar', '.yara'], lineComment: '//', blockComment: ['/*', '*/'] },
];

/** Extra file mappings onto languages Monaco already knows. */
const EXTRA_MAPPINGS: Record<string, { extensions?: string[]; filenames?: string[] }> = {
    json: { extensions: ['.jsonc', '.json5', '.code-workspace', '.babelrc'], filenames: ['tsconfig.json', 'jsconfig.json', '.eslintrc', '.prettierrc', 'composer.lock', 'flake.lock'] },
    shell: { extensions: ['.zsh', '.bash', '.envrc'], filenames: ['.zshrc', '.bashrc', '.bash_profile', '.zprofile', '.profile', 'PKGBUILD'] },
    dockerfile: { filenames: ['Containerfile'] },
    xml: { extensions: ['.csproj', '.fsproj', '.vbproj', '.props', '.targets', '.sln', '.plist', '.xaml', '.svg', '.resx', '.config', '.nuspec'] },
    yaml: { filenames: ['.clang-format', '.clangd', 'CITATION.cff'] },
    ini: { extensions: ['.cfg', '.conf', '.editorconfig', '.properties', '.desktop'], filenames: ['.editorconfig', '.gitconfig', '.npmrc', '.gitattributes'] },
    hcl: { extensions: ['.tf', '.tfvars'] },
    kotlin: { extensions: ['.kts'] },
    typescript: { extensions: ['.mts', '.cts'] },
    javascript: { extensions: ['.mjs', '.cjs'] },
    python: { extensions: ['.pyi', '.pyw'], filenames: ['SConstruct', 'SConscript'] },
    ruby: { filenames: ['Gemfile', 'Rakefile', 'Podfile', 'Brewfile'] },
    php: { extensions: ['.phtml'] },
    plaintext: { extensions: ['.txt'], filenames: ['LICENSE', 'NOTICE'] },
};

/** Monaco language id to shiki grammar id where they differ. `null` keeps Monaco's tokenizer. */
export const SHIKI_IDS: Record<string, string | null> = {
    shell: 'shellscript',
    protobuf: 'proto',
    restructuredtext: 'rst',
    systemverilog: 'system-verilog',
    mysql: 'sql',
    pgsql: 'sql',
    json: 'jsonc',
    'go.mod': null,
    ignore: null,
    log: 'log',
    csv: null,
    yara: null,
    plaintext: null,
};

/** A language from an extension's `contributes.languages`, in VS Code's format. */
export interface LanguageContribution {
    id: string;
    aliases?: string[];
    extensions?: string[];
    filenames?: string[];
    filenamePatterns?: string[];
    firstLine?: string;
    mimetypes?: string[];
}

/** Associations of the languages Monaco and Tiny VSC ship. Registered languages go on top of them. */
const base = { filename: new Map<string, string>(), lowerFilename: new Map<string, string>(), extension: new Map<string, string>() };
const byFilename = new Map<string, string>();
const byExtension = new Map<string, string>();
const byLowerFilename = new Map<string, string>();
/** Extensions without a leading dot, like `frontend.txt`, which VS Code matches as a suffix of the file name. */
const bySuffix = new Map<string, string>();
const byPattern: [RegExp, string][] = [];
const byFirstLine: [RegExp, string][] = [];

interface RegisteredLanguage {
    language: LanguageContribution;
    patterns: RegExp[];
    firstLine?: RegExp;
}

const registeredLanguages: RegisteredLanguage[] = [];

function addBaseFilename(name: string, language: string) {
    base.filename.set(name, language);
    base.lowerFilename.set(name.toLowerCase(), language);
}

/** Rebuilds the lookup tables from the shipped associations and every registered language, later ones winning. */
function rebuildAssociations() {
    for (const [target, source] of [
        [byFilename, base.filename],
        [byLowerFilename, base.lowerFilename],
        [byExtension, base.extension],
    ]) {
        target.clear();
        for (const [key, id] of source) target.set(key, id);
    }
    bySuffix.clear();
    byPattern.length = 0;
    byFirstLine.length = 0;
    for (const { language, patterns, firstLine } of registeredLanguages) {
        for (const ext of language.extensions ?? []) (ext.startsWith('.') ? byExtension : bySuffix).set(ext.toLowerCase(), language.id);
        for (const name of language.filenames ?? []) {
            byFilename.set(name, language.id);
            byLowerFilename.set(name.toLowerCase(), language.id);
        }
        for (const pattern of patterns) byPattern.push([pattern, language.id]);
        if (firstLine) byFirstLine.push([firstLine, language.id]);
    }
}

function firstLinePattern(language: LanguageContribution): RegExp | undefined {
    if (!language.firstLine) return undefined;
    try {
        return new RegExp(language.firstLine);
    } catch (err) {
        // An invalid firstLine pattern only loses first line detection for that language.
        console.warn(`invalid firstLine pattern for ${language.id}`, err);
        return undefined;
    }
}

/**
 * Registers a language or adds file associations to a known one. Later registrations win for the same
 * file name or extension, so installed extensions override the defaults. The disposer takes the
 * associations back. Monaco keeps the language id, which matches no file once nothing maps to it.
 */
export function registerLanguage(language: LanguageContribution): Disposer {
    if (!monaco.languages.getLanguages().some((l) => l.id === language.id)) {
        monaco.languages.register({ id: language.id, aliases: language.aliases, extensions: language.extensions, filenames: language.filenames, mimetypes: language.mimetypes, firstLine: language.firstLine });
    }
    const entry: RegisteredLanguage = { language, patterns: (language.filenamePatterns ?? []).map((glob) => globToRegExp(glob, true)), firstLine: firstLinePattern(language) };
    registeredLanguages.push(entry);
    rebuildAssociations();
    return () => {
        const index = registeredLanguages.indexOf(entry);
        if (index === -1) return;
        registeredLanguages.splice(index, 1);
        rebuildAssociations();
    };
}

/** Registers extra languages and builds the file lookup tables. Call after Monaco loads. */
export function registerLanguages(): void {
    for (const language of EXTRA_LANGUAGES) {
        monaco.languages.register({ id: language.id, aliases: language.aliases, extensions: language.extensions, filenames: language.filenames });
        monaco.languages.setLanguageConfiguration(language.id, {
            comments: { lineComment: language.lineComment, blockComment: language.blockComment },
            brackets: [
                ['{', '}'],
                ['[', ']'],
                ['(', ')'],
            ],
            autoClosingPairs: [
                { open: '{', close: '}' },
                { open: '[', close: ']' },
                { open: '(', close: ')' },
                { open: '"', close: '"', notIn: ['string'] },
                { open: "'", close: "'", notIn: ['string', 'comment'] },
                { open: '`', close: '`', notIn: ['string', 'comment'] },
            ],
            surroundingPairs: [
                { open: '{', close: '}' },
                { open: '[', close: ']' },
                { open: '(', close: ')' },
                { open: '"', close: '"' },
                { open: "'", close: "'" },
                { open: '`', close: '`' },
            ],
        });
    }
    for (const language of monaco.languages.getLanguages()) {
        for (const name of language.filenames ?? []) addBaseFilename(name, language.id);
        for (const ext of language.extensions ?? []) if (!base.extension.has(ext.toLowerCase())) base.extension.set(ext.toLowerCase(), language.id);
    }
    for (const [id, mapping] of Object.entries(EXTRA_MAPPINGS)) {
        for (const ext of mapping.extensions ?? []) base.extension.set(ext, id);
        for (const name of mapping.filenames ?? []) addBaseFilename(name, id);
    }
    for (const language of EXTRA_LANGUAGES) {
        for (const ext of language.extensions ?? []) base.extension.set(ext, language.id);
        for (const name of language.filenames ?? []) addBaseFilename(name, language.id);
    }
    rebuildAssociations();
}


const SHEBANGS: [RegExp, string][] = [
    [/^#!.*\b(python[\d.]*)\b/, 'python'],
    [/^#!.*\b(bash|sh|zsh|dash|ksh)\b/, 'shell'],
    [/^#!.*\bnode\b/, 'javascript'],
    [/^#!.*\b(deno|bun)\b/, 'typescript'],
    [/^#!.*\bruby\b/, 'ruby'],
    [/^#!.*\bperl\b/, 'perl'],
    [/^#!.*\bphp\b/, 'php'],
    [/^#!.*\bjust\b/, 'just'],
    [/^<\?php/, 'php'],
    [/^<\?xml/, 'xml'],
];

/** The language of the longest extension that ends `name`, the way VS Code prefers `.d.ts` over `.ts`. */
function longestExtension(name: string): string | undefined {
    let best: { length: number; language: string } | undefined;
    for (let dot = name.indexOf('.', 1); dot !== -1 && !best; dot = name.indexOf('.', dot + 1)) {
        const hit = byExtension.get(name.slice(dot));
        if (hit) best = { length: name.length - dot, language: hit };
    }
    for (const [suffix, language] of bySuffix) {
        if (suffix.length > (best?.length ?? 0) && name.endsWith(suffix)) best = { length: suffix.length, language };
    }
    return best?.language;
}

/** Picks the language for a file from `files.associations`, its name, extension or first line. */
export function languageForPath(path: string, firstLine = ''): string {
    const name = basename(path);
    const associations = setting<Record<string, string>>('files.associations');
    for (const [pattern, language] of Object.entries(associations)) {
        const glob = pattern.includes('*') || pattern.includes('/') ? pattern : `*${pattern.startsWith('.') ? '' : '.'}${pattern}`;
        if (globToRegExp(glob, true).test(path.replaceAll('\\', '/'))) return language;
    }
    const exact = byFilename.get(name) ?? byLowerFilename.get(name.toLowerCase());
    if (exact) return exact;
    const normalized = path.replaceAll('\\', '/');
    for (const [pattern, language] of byPattern.toReversed()) if (pattern.test(normalized)) return language;
    const lower = name.toLowerCase();
    const extension = longestExtension(lower);
    if (extension) return extension;
    if (lower.startsWith('.') && byExtension.has(lower)) return byExtension.get(lower) ?? 'plaintext';
    if (lower.startsWith('dockerfile')) return 'dockerfile';
    if (lower.startsWith('.env')) return 'dotenv';
    for (const [pattern, language] of byFirstLine.toReversed()) if (pattern.test(firstLine)) return language;
    for (const [pattern, language] of SHEBANGS) if (pattern.test(firstLine)) return language;
    return extname(path) === '' && lower.endsWith('rc') ? 'shell' : 'plaintext';
}

export function languageName(id: string): string {
    return monaco.languages.getLanguages().find((l) => l.id === id)?.aliases?.[0] ?? id;
}

export function allLanguages(): { id: string; name: string }[] {
    return monaco.languages
        .getLanguages()
        .map((l) => ({ id: l.id, name: l.aliases?.[0] ?? l.id }))
        .toSorted((a, b) => a.name.localeCompare(b.name));
}
