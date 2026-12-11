import { describe, expect, test } from 'bun:test';
import { LineSplitter, type Problem, ProblemCollector, resolveMatcher } from './problem-matchers';

function collect(ref: Parameters<typeof resolveMatcher>[0], lines: string[]): Problem[] {
    const matcher = resolveMatcher(ref);
    if (!matcher) throw new Error('no matcher');
    const found: Problem[] = [];
    const collector = new ProblemCollector(matcher, (base) => base.replace('${workspaceFolder}', '/ws').replace('${cwd}', '/ws'), (p) => found.push(p));
    for (const line of lines) collector.line(line);
    return found;
}

describe('built-in matchers', () => {
    test('$tsc reads relative files, severity and code', () => {
        const [problem] = collect('$tsc', ['src/a.ts(3,7): error TS2322: Type string is not assignable.']);
        expect(problem).toMatchObject({ owner: 'typescript', file: '/ws/src/a.ts', line: 3, column: 7, severity: 'error', code: '2322', message: 'Type string is not assignable.' });
    });

    test('$tsc also reads the pretty watch format', () => {
        const [problem] = collect('$tsc-watch', ['src/a.ts:4:1 - warning TS6133: x is declared but never used.']);
        expect(problem).toMatchObject({ file: '/ws/src/a.ts', line: 4, column: 1, severity: 'warning' });
    });

    test('$go joins files to the workspace and leaves the column optional', () => {
        const found = collect('$go', ['./main.go:12:5: undefined: foo', 'main_test.go:13: Add(1, 1) = 2, want 3']);
        expect(found.map((p) => [p.file, p.line, p.column, p.message])).toEqual([
            ['/ws/main.go', 12, 5, 'undefined: foo'],
            ['/ws/main_test.go', 13, 1, 'Add(1, 1) = 2, want 3'],
        ]);
    });

    test('$eslint-stylish loops over the lines below a file name', () => {
        const found = collect('$eslint-stylish', ['/ws/a.js', '  1:10  error    x is not defined  no-undef', '  2:1   warning  Unexpected console  no-console', '', '/ws/b.js', '  5:3  error  Missing semicolon  semi']);
        expect(found.map((p) => [p.file, p.line, p.severity, p.code])).toEqual([
            ['/ws/a.js', 1, 'error', 'no-undef'],
            ['/ws/a.js', 2, 'warning', 'no-console'],
            ['/ws/b.js', 5, 'error', 'semi'],
        ]);
    });

    test('$msCompile reads a four part location', () => {
        const [problem] = collect('$msCompile', ['C:\\src\\a.cs(10,5,10,9): error CS1002: ; expected']);
        expect(problem).toMatchObject({ line: 10, column: 5, endLine: 10, endColumn: 9, code: 'CS1002' });
    });

    test('unknown names give no matcher', () => {
        expect(resolveMatcher('$nope')).toBeUndefined();
    });
});

describe('matchers from tasks.json', () => {
    test('inline matcher with defaults and a fixed severity', () => {
        const found = collect({ owner: 'mine', severity: 'warning', fileLocation: 'absolute', pattern: { regexp: '^(.*):(\\d+):(\\d+):\\s+(.*)$', file: 1, line: 2, column: 3, message: 4 } }, ['/x/y.c:1:2: odd']);
        expect(found).toEqual([{ owner: 'mine', source: undefined, file: '/x/y.c', severity: 'warning', message: 'odd', code: undefined, line: 1, column: 2, endLine: 1, endColumn: 2 }]);
    });

    test('base extends a built-in matcher', () => {
        const matcher = resolveMatcher({ base: '$tsc', fileLocation: ['relative', '/other'] });
        expect(matcher?.owner).toBe('typescript');
        expect(matcher?.fileLocation).toEqual({ kind: 'relative', base: '/other' });
    });

    test('background patterns resolve', () => {
        expect(resolveMatcher('$tsc-watch')?.background?.ends?.test('[10:00:00 AM] Found 1 error. Watching for file changes.')).toBe(true);
        expect(resolveMatcher('$tsc-watch')?.background?.begins?.test('[10:00:00 AM] File change detected. Starting incremental compilation...')).toBe(true);
    });
});

test('LineSplitter keeps partial lines and strips escapes', () => {
    const lines: string[] = [];
    const splitter = new LineSplitter();
    splitter.push('\x1b[31mone\x1b[0m\r\ntw', (l) => lines.push(l));
    splitter.push('o\r\n', (l) => lines.push(l));
    expect(lines).toEqual(['one', 'two']);
});
