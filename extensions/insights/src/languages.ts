import type { LanguageStats } from '@ext/git/src/api';

interface LanguageInfo {
    name: string;
    color: string;
}

const OTHER_COLOR = 'var(--vscode-descriptionForeground)';

const LANGUAGES: Record<string, LanguageInfo> = {
    ts: { name: 'TypeScript', color: '#3178c6' },
    tsx: { name: 'TypeScript', color: '#3178c6' },
    mts: { name: 'TypeScript', color: '#3178c6' },
    cts: { name: 'TypeScript', color: '#3178c6' },
    js: { name: 'JavaScript', color: '#f1e05a' },
    jsx: { name: 'JavaScript', color: '#f1e05a' },
    mjs: { name: 'JavaScript', color: '#f1e05a' },
    cjs: { name: 'JavaScript', color: '#f1e05a' },
    rs: { name: 'Rust', color: '#dea584' },
    go: { name: 'Go', color: '#00ADD8' },
    py: { name: 'Python', color: '#3572A5' },
    pyi: { name: 'Python', color: '#3572A5' },
    php: { name: 'PHP', color: '#4F5D95' },
    vue: { name: 'Vue', color: '#41b883' },
    svelte: { name: 'Svelte', color: '#ff3e00' },
    css: { name: 'CSS', color: '#563d7c' },
    scss: { name: 'SCSS', color: '#c6538c' },
    less: { name: 'Less', color: '#1d365d' },
    html: { name: 'HTML', color: '#e34c26' },
    htm: { name: 'HTML', color: '#e34c26' },
    java: { name: 'Java', color: '#b07219' },
    cs: { name: 'C#', color: '#178600' },
    kt: { name: 'Kotlin', color: '#A97BFF' },
    kts: { name: 'Kotlin', color: '#A97BFF' },
    swift: { name: 'Swift', color: '#F05138' },
    rb: { name: 'Ruby', color: '#701516' },
    c: { name: 'C', color: '#555555' },
    h: { name: 'C', color: '#555555' },
    cpp: { name: 'C++', color: '#f34b7d' },
    cc: { name: 'C++', color: '#f34b7d' },
    hpp: { name: 'C++', color: '#f34b7d' },
    lua: { name: 'Lua', color: '#000080' },
    dart: { name: 'Dart', color: '#00B4AB' },
    scala: { name: 'Scala', color: '#c22d40' },
    md: { name: 'Markdown', color: '#083fa1' },
    mdx: { name: 'Markdown', color: '#083fa1' },
    json: { name: 'JSON', color: '#cbcb41' },
    jsonc: { name: 'JSON', color: '#cbcb41' },
    yaml: { name: 'YAML', color: '#cb171e' },
    yml: { name: 'YAML', color: '#cb171e' },
    toml: { name: 'TOML', color: '#9c4221' },
    xml: { name: 'XML', color: '#0060ac' },
    sql: { name: 'SQL', color: '#e38c00' },
    sh: { name: 'Shell', color: '#89e051' },
    bash: { name: 'Shell', color: '#89e051' },
    zsh: { name: 'Shell', color: '#89e051' },
    ps1: { name: 'PowerShell', color: '#012456' },
    dockerfile: { name: 'Dockerfile', color: '#384d54' },
    Dockerfile: { name: 'Dockerfile', color: '#384d54' },
    Makefile: { name: 'Makefile', color: '#427819' },
    just: { name: 'Just', color: '#384d54' },
    justfile: { name: 'Just', color: '#384d54' },
    twig: { name: 'Twig', color: '#c1d026' },
    phtml: { name: 'PHP', color: '#4F5D95' },
    graphql: { name: 'GraphQL', color: '#e10098' },
    proto: { name: 'Protocol Buffers', color: '#3d5a80' },
    svg: { name: 'SVG', color: '#ff9900' },
    fish: { name: 'Fish', color: '#4aae47' },
    1: { name: 'Roff', color: '#ecdebe' },
    5: { name: 'Roff', color: '#ecdebe' },
    8: { name: 'Roff', color: '#ecdebe' },
    roff: { name: 'Roff', color: '#ecdebe' },
};

export interface LanguageRow {
    name: string;
    color: string;
    files: number;
    lines: number;
    /** Share of all counted lines, 0..100. */
    percent: number;
}

const MAX_ROWS = 12;

/** Lock files, checksums and source maps are generated, so they would drown out the real languages. */
const GENERATED: Record<string, true> = { lock: true, sum: true, map: true, snap: true };

/** Own-property lookup, so that file names like `constructor` do not hit Object.prototype. */
function languageOf(ext: string): LanguageInfo | undefined {
    if (Object.hasOwn(LANGUAGES, ext)) return LANGUAGES[ext];
    const lower = ext.toLowerCase();
    return Object.hasOwn(LANGUAGES, lower) ? LANGUAGES[lower] : undefined;
}

/** Groups extensions into languages, largest first, folding the long tail into "Other". */
export function languageRows(stats: LanguageStats[]): LanguageRow[] {
    const byName = new Map<string, LanguageRow>();
    let total = 0;
    for (const entry of stats) {
        if (Object.hasOwn(GENERATED, entry.ext)) continue;
        const info = languageOf(entry.ext);
        const name = info?.name ?? entry.ext;
        const row = byName.get(name) ?? { name, color: info?.color ?? OTHER_COLOR, files: 0, lines: 0, percent: 0 };
        row.files += entry.files;
        row.lines += entry.lines;
        total += entry.lines;
        byName.set(name, row);
    }
    const sorted = [...byName.values()].filter((r) => r.lines > 0).toSorted((a, b) => b.lines - a.lines);
    const head = sorted.slice(0, MAX_ROWS);
    const tail = sorted.slice(MAX_ROWS);
    if (tail.length > 0) {
        head.push({
            name: `Other (${tail.length})`,
            color: OTHER_COLOR,
            files: tail.reduce((sum, r) => sum + r.files, 0),
            lines: tail.reduce((sum, r) => sum + r.lines, 0),
            percent: 0,
        });
    }
    for (const row of head) row.percent = (row.lines / total) * 100;
    return head;
}
