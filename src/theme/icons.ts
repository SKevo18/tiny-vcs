import { currentTheme } from './theme';
import seti from './vscode/vs-seti-icon-theme.json';
import setiFont from './vscode/seti.woff?url';

interface IconDefinition {
    fontCharacter: string;
    fontColor?: string;
}

interface IconMap {
    file?: string;
    fileExtensions?: Record<string, string>;
    fileNames?: Record<string, string>;
    languageIds?: Record<string, string>;
}

// The JSON import infers literal key sets, and the lookups below index it with arbitrary file names.
const theme: IconMap & { iconDefinitions: Record<string, IconDefinition>; light: IconMap } = seti;

export interface FileIcon {
    char: string;
    color: string;
}

let installed = false;

/** Registers the Seti font. Call once at startup. */
export function installIconFont(): void {
    if (installed) return;
    installed = true;
    const style = document.createElement('style');
    style.textContent = `@font-face { font-family: 'seti'; src: url('${setiFont}') format('woff'); font-display: block; }`;
    document.head.append(style);
}

/** Seti maps many file types through VS Code language ids, so the icon lookup needs them too. */
const LANGUAGE_BY_EXTENSION: Record<string, string> = {
    ts: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    tsx: 'typescriptreact',
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'javascriptreact',
    json: 'json',
    jsonc: 'jsonc',
    md: 'markdown',
    py: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    cs: 'csharp',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    cc: 'cpp',
    hpp: 'cpp',
    php: 'php',
    rb: 'ruby',
    sh: 'shellscript',
    zsh: 'shellscript',
    bash: 'shellscript',
    html: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    yml: 'yaml',
    yaml: 'yaml',
    xml: 'xml',
    sql: 'sql',
    swift: 'swift',
    lua: 'lua',
    dart: 'dart',
    vue: 'vue',
    svelte: 'svelte',
    toml: 'toml',
    dockerfile: 'dockerfile',
    ps1: 'powershell',
    bat: 'bat',
    r: 'r',
    scala: 'scala',
    clj: 'clojure',
    ex: 'elixir',
    exs: 'elixir',
    hs: 'haskell',
    pl: 'perl',
    tf: 'terraform',
};

const LANGUAGE_BY_NAME: Record<string, string> = { dockerfile: 'dockerfile', makefile: 'makefile', '.gitignore': 'ignore', '.dockerignore': 'ignore', justfile: 'makefile' };

function resolve(map: IconMap, name: string, languageId: string | undefined): string | undefined {
    const lower = name.toLowerCase();
    const byName = map.fileNames?.[lower];
    if (byName) return byName;
    const parts = lower.split('.');
    for (let i = 1; i < parts.length; i += 1) {
        const ext = parts.slice(i).join('.');
        const byExt = map.fileExtensions?.[ext];
        if (byExt) return byExt;
    }
    const inferred = languageId ?? LANGUAGE_BY_EXTENSION[parts.at(-1) ?? ''] ?? LANGUAGE_BY_NAME[lower];
    return inferred ? map.languageIds?.[inferred] : undefined;
}

const cache = new Map<string, FileIcon>();

/** Seti icon (the VS Code default icon theme) for a file name. */
export function fileIcon(name: string, languageId?: string): FileIcon {
    const light = currentTheme().kind === 'light';
    const key = `${light ? 'l' : 'd'}:${name}:${languageId ?? ''}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const id = (light ? resolve(theme.light, name, languageId) : undefined) ?? resolve(theme, name, languageId) ?? (light ? theme.light.file : undefined) ?? theme.file ?? '_default';
    const definition = theme.iconDefinitions[id] ?? theme.iconDefinitions._default;
    const code = Number.parseInt(definition.fontCharacter.replace('\\', ''), 16);
    const icon = { char: String.fromCodePoint(code), color: definition.fontColor ?? 'inherit' };
    cache.set(key, icon);
    return icon;
}
