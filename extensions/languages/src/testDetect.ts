import { shellQuote } from './shell';

export type TestLanguage = 'go' | 'python' | 'rust' | 'js' | 'php';

export interface TestItem {
    /** Name shown in the terminal title. */
    name: string;
    /** 1-based line of the declaration. */
    line: number;
    /** Go benchmarks and fuzz targets run with other flags than tests. */
    kind: 'test' | 'benchmark' | 'fuzz' | 'suite';
    /** Enclosing names, outermost first, like the pytest class, Rust inline modules or JS describe blocks. */
    parents: string[];
}

const JS_EXTENSIONS = 'js|jsx|ts|tsx|mjs|cjs|mts|cts';

/** The test framework a file belongs to, judged by language and file name. */
export function testLanguage(languageId: string, fileName: string): TestLanguage | undefined {
    if (languageId === 'go') return fileName.endsWith('_test.go') ? 'go' : undefined;
    if (languageId === 'python') return /^test_.*\.py$|_test\.py$/.test(fileName) ? 'python' : undefined;
    if (languageId === 'rust') return 'rust';
    if (languageId === 'php') return /Test\.php$/.test(fileName) ? 'php' : undefined;
    return new RegExp(`\\.(test|spec)\\.(${JS_EXTENSIONS})$`).test(fileName) ? 'js' : undefined;
}

function goTests(lines: string[]): TestItem[] {
    const re = /^func\s+((Test|Benchmark|Fuzz)(?:[^a-z]\w*)?)\s*\(\s*\w+\s+\*testing\.([TBF])\s*\)/;
    return lines.flatMap((text, index) => {
        const match = re.exec(text);
        if (!match) return [];
        const kind = match[2] === 'Benchmark' ? 'benchmark' : match[2] === 'Fuzz' ? 'fuzz' : 'test';
        return [{ name: match[1], line: index + 1, kind, parents: [] }];
    });
}

function indentOf(text: string): number {
    return /^\s*/.exec(text)?.[0].length ?? 0;
}

/** Module level `test_*` functions and `test*` methods of `Test*` classes, like pytest collects them. */
function pythonTests(lines: string[]): TestItem[] {
    const items: TestItem[] = [];
    let testClass: string | undefined;
    lines.forEach((text, index) => {
        if (!text.trim() || text.trimStart().startsWith('#')) return;
        const indent = indentOf(text);
        if (indent === 0) {
            const cls = /^class\s+(Test\w*)\s*[(:]/.exec(text);
            testClass = cls?.[1];
            if (cls) items.push({ name: cls[1], line: index + 1, kind: 'suite', parents: [] });
            const fn = /^(?:async\s+)?def\s+(test\w*)\s*\(/.exec(text);
            if (fn) items.push({ name: fn[1], line: index + 1, kind: 'test', parents: [] });
            return;
        }
        const method = testClass ? /^\s+(?:async\s+)?def\s+(test\w*)\s*\(/.exec(text) : null;
        if (method && testClass) items.push({ name: method[1], line: index + 1, kind: 'test', parents: [testClass] });
    });
    return items;
}

function braceDelta(text: string): number {
    const code = text.replace(/\/\/.*$/, '').replaceAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)'/g, '');
    return (code.match(/\{/g)?.length ?? 0) - (code.match(/\}/g)?.length ?? 0);
}

/** `#[test]` and `#[tokio::test]` functions with the inline modules around them. */
function rustTests(lines: string[]): TestItem[] {
    const items: TestItem[] = [];
    const modules: { name: string; depth: number }[] = [];
    let depth = 0;
    let pendingTest = false;
    lines.forEach((text, index) => {
        const trimmed = text.trim();
        if (/^#\[(?:\w+::)*test(?:\(.*\))?\]/.test(trimmed)) pendingTest = true;
        const mod = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*\{/.exec(trimmed);
        if (mod) modules.push({ name: mod[1], depth });
        const fn = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)/.exec(trimmed);
        if (fn && pendingTest) {
            items.push({ name: fn[1], line: index + 1, kind: 'test', parents: modules.map((m) => m.name) });
            pendingTest = false;
        } else if (fn) {
            pendingTest = false;
        }
        depth += braceDelta(text);
        while (modules.length > 0 && depth <= (modules.at(-1)?.depth ?? 0)) modules.pop();
    });
    return items;
}

/** `describe`, `test` and `it` calls with a literal name. Nesting follows indentation. */
function jsTests(lines: string[]): TestItem[] {
    const items: TestItem[] = [];
    const suites: { name: string; indent: number }[] = [];
    const re = /^\s*(describe|test|it)(?:\.(?:only|skip|todo|concurrent|failing|each\s*\(.*?\)|each`[^`]*`))*\s*\(\s*(['"`])((?:\\.|(?!\2).)*)\2/;
    lines.forEach((text, index) => {
        const match = re.exec(text);
        if (!match) return;
        const indent = indentOf(text);
        while (suites.length > 0 && (suites.at(-1)?.indent ?? 0) >= indent) suites.pop();
        const name = match[3];
        const suite = match[1] === 'describe';
        items.push({ name, line: index + 1, kind: suite ? 'suite' : 'test', parents: suites.map((s) => s.name) });
        if (suite) suites.push({ name, indent });
    });
    return items;
}

/** `public function test*` methods, and methods marked with `#[Test]` or `@test`. */
function phpTests(lines: string[]): TestItem[] {
    const items: TestItem[] = [];
    let marked = false;
    lines.forEach((text, index) => {
        if (/#\[(?:\\?PHPUnit\\Framework\\Attributes\\)?Test\]|@test\b/.test(text)) marked = true;
        const fn = /^\s*(?:final\s+)?public\s+(?:static\s+)?function\s+(\w+)\s*\(/.exec(text);
        if (!fn) return;
        if (fn[1].startsWith('test') || marked) items.push({ name: fn[1], line: index + 1, kind: 'test', parents: [] });
        marked = false;
    });
    return items;
}

export function findTests(language: TestLanguage, text: string): TestItem[] {
    const lines = text.split(/\r?\n/);
    switch (language) {
        case 'go':
            return goTests(lines);
        case 'python':
            return pythonTests(lines);
        case 'rust':
            return rustTests(lines);
        case 'js':
            return jsTests(lines);
        case 'php':
            return phpTests(lines);
    }
}

/** The declaration the cursor is in, taken as the last test or suite starting at or above the line. */
export function testAtLine(items: TestItem[], line: number): TestItem | undefined {
    return items.findLast((item) => item.line <= line);
}

function escapeRegex(text: string): string {
    return text.replaceAll(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** A Go `-run` or `-bench` pattern matching exactly these names. */
function anchored(names: string[]): string {
    return names.length === 1 ? `^${names[0]}$` : `^(${names.join('|')})$`;
}

export type JsRunner = 'bun' | 'vitest' | 'jest';

/** Everything about a test file's project that the command needs, found on disk by the caller. */
export interface RunContext {
    /** Folder the command runs in. */
    cwd: string;
    /** The test file relative to `cwd`, with `/` separators. */
    file: string;
    /** Go package of the file relative to the module root, like `./internal/db`. */
    goPackage?: string;
    python?: string;
    rustCrate?: string;
    /** Module path of the Rust file inside its crate. */
    rustModule?: string[];
    /** Cargo target flags for files outside `src`, like `--test api`. */
    rustTarget?: string[];
    jsRunner?: JsRunner;
    /** Package runner that starts vitest or jest, `bunx` or `npx`. */
    jsExec?: string;
    phpunit?: string;
}

export interface TestRun {
    /** Terminal title. */
    name: string;
    command: string;
    cwd: string;
}

function goCommand(ctx: RunContext, items: TestItem[]): string {
    const benches = items.filter((i) => i.kind === 'benchmark').map((i) => i.name);
    const tests = items.filter((i) => i.kind !== 'benchmark').map((i) => i.name);
    const args = ['go', 'test', '-run', shellQuote(tests.length > 0 ? anchored(tests) : '^$')];
    if (benches.length > 0) args.push('-bench', shellQuote(anchored(benches)));
    args.push('-v', ctx.goPackage ?? '.');
    return args.join(' ');
}

function pythonCommand(ctx: RunContext, item: TestItem | undefined): string {
    const target = item ? [ctx.file, ...item.parents, item.name].join('::') : ctx.file;
    return `${shellQuote(ctx.python ?? 'python3')} -m pytest ${shellQuote(target)}`;
}

function rustCommand(ctx: RunContext, item: TestItem | undefined): string {
    const args = ['cargo', 'test'];
    if (ctx.rustCrate) args.push('-p', ctx.rustCrate);
    args.push(...(ctx.rustTarget ?? []));
    const module = ctx.rustModule ?? [];
    if (item) args.push(shellQuote([...module, ...item.parents, item.name].join('::')), '--', '--exact');
    else if (module.length > 0) args.push(shellQuote(module.join('::')));
    return args.join(' ');
}

function jsCommand(ctx: RunContext, item: TestItem | undefined): string {
    const file = shellQuote(ctx.jsRunner === 'bun' ? `./${ctx.file}` : ctx.file);
    const base = ctx.jsRunner === 'bun' ? `bun test ${file}` : `${ctx.jsExec ?? 'npx'} ${ctx.jsRunner === 'jest' ? 'jest' : 'vitest run'} ${file}`;
    if (!item) return base;
    const fullName = escapeRegex([...item.parents, item.name].join(' '));
    return `${base} -t ${shellQuote(item.kind === 'suite' ? `^${fullName}` : `^${fullName}$`)}`;
}

function phpCommand(ctx: RunContext, item: TestItem | undefined): string {
    const phpunit = ctx.phpunit ?? 'vendor/bin/phpunit';
    if (!item) return `${phpunit} ${shellQuote(ctx.file)}`;
    return `${phpunit} --filter ${shellQuote(`/::${item.name}( .*)?$/`)} ${shellQuote(ctx.file)}`;
}

/**
 * The shell command that runs one test, or every test of the file when `item` is undefined.
 * `items` are all tests found in the file, which Go needs to run a whole file.
 */
export function testRun(language: TestLanguage, ctx: RunContext, items: TestItem[], item: TestItem | undefined): TestRun {
    const name = `Test: ${item ? item.name : (ctx.file.split('/').at(-1) ?? ctx.file)}`;
    let command: string;
    switch (language) {
        case 'go':
            command = goCommand(ctx, item ? [item] : items.filter((i) => i.kind !== 'benchmark'));
            break;
        case 'python':
            command = pythonCommand(ctx, item);
            break;
        case 'rust':
            command = rustCommand(ctx, item);
            break;
        case 'js':
            command = jsCommand(ctx, item);
            break;
        case 'php':
            command = phpCommand(ctx, item);
            break;
    }
    return { name, command, cwd: ctx.cwd };
}

/**
 * A launch configuration that debugs one test, for the languages the debugger supports.
 * `dir` is the folder of the test file.
 */
export function debugConfig(language: TestLanguage, ctx: RunContext, item: TestItem, dir: string): Record<string, unknown> | undefined {
    const name = `Debug ${item.name}`;
    if (language === 'go') {
        const args = item.kind === 'benchmark' ? ['-test.run', '^$', '-test.bench', anchored([item.name])] : ['-test.run', anchored([item.name])];
        return { type: 'go', name, request: 'launch', mode: 'test', program: dir, args };
    }
    if (language === 'python') {
        const target = [ctx.file, ...item.parents, item.name].join('::');
        return { type: 'debugpy', name, request: 'launch', module: 'pytest', args: [target], cwd: ctx.cwd, python: ctx.python, justMyCode: false };
    }
    return undefined;
}

/** Module path and Cargo target flags of a Rust file, from its path relative to the crate root. */
export function rustLocation(rel: string): { module: string[]; target: string[] } {
    const parts = rel.replace(/\.rs$/, '').split('/');
    const top = parts.shift();
    if (top === 'tests' || top === 'benches' || top === 'examples') {
        const flag = { tests: '--test', benches: '--bench', examples: '--example' }[top];
        const target = parts.shift() ?? '';
        const module = parts.filter((p) => p !== 'main' && p !== 'mod');
        return { module, target: target ? [flag, target] : [] };
    }
    if (top === 'src' && parts[0] === 'bin' && parts.length >= 2) {
        return { module: parts.slice(2).filter((p) => p !== 'main' && p !== 'mod'), target: ['--bin', parts[1]] };
    }
    if (parts.length === 1 && (parts[0] === 'lib' || parts[0] === 'main')) return { module: [], target: [] };
    return { module: parts.filter((p) => p !== 'mod'), target: [] };
}

/** The `name` of the `[package]` table of a Cargo.toml. */
export function cargoPackageName(toml: string): string | undefined {
    let inPackage = false;
    for (const line of toml.split(/\r?\n/)) {
        const header = /^\s*\[([^\]]+)\]/.exec(line);
        if (header) inPackage = header[1].trim() === 'package';
        const name = inPackage ? /^\s*name\s*=\s*["']([^"']+)["']/.exec(line) : null;
        if (name) return name[1];
    }
    return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The JS test runner of a package, from its package.json and whether the project has a Bun lockfile. */
export function jsRunnerFor(packageJson: string | undefined, hasBunLock: boolean): JsRunner {
    let parsed: unknown;
    try {
        parsed = packageJson === undefined ? undefined : JSON.parse(packageJson);
    } catch {
        // A broken package.json says nothing about the runner, so the lockfile decides.
        parsed = undefined;
    }
    const pkg = isRecord(parsed) ? parsed : {};
    const deps = { ...(isRecord(pkg.dependencies) ? pkg.dependencies : {}), ...(isRecord(pkg.devDependencies) ? pkg.devDependencies : {}) };
    const script = isRecord(pkg.scripts) && typeof pkg.scripts.test === 'string' ? pkg.scripts.test : '';
    if (Object.hasOwn(deps, 'vitest') || /\bvitest\b/.test(script)) return 'vitest';
    if (Object.hasOwn(deps, 'jest') || /\bjest\b/.test(script)) return 'jest';
    if (hasBunLock || /\bbun test\b/.test(script)) return 'bun';
    return 'vitest';
}
