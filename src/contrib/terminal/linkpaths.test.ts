import { describe, expect, test } from 'bun:test';
import { linkLocations, pathCandidates } from './linkpaths';

describe('pathCandidates', () => {
    test('reads line and column after colons', () => {
        expect(pathCandidates('error in src/a.ts:12:4 here')).toEqual([{ start: 9, text: 'src/a.ts:12:4', path: 'src/a.ts', line: 12, column: 4 }]);
    });

    test('drops trailing punctuation from compiler output', () => {
        expect(pathCandidates('src/a.ts:12:4: error')[0]).toEqual({ start: 0, text: 'src/a.ts:12:4', path: 'src/a.ts', line: 12, column: 4 });
        expect(pathCandidates('see README.md.')).toEqual([{ start: 4, text: 'README.md', path: 'README.md' }]);
    });

    test('reads the parenthesized position of tsc', () => {
        expect(pathCandidates('src/a.ts(7,3): error TS2304')).toEqual([{ start: 0, text: 'src/a.ts(7,3)', path: 'src/a.ts', line: 7, column: 3 }]);
    });

    test('ignores URLs, numbers and plain words', () => {
        expect(pathCandidates('https://example.com/a.ts 12:30 1.5 hello world')).toEqual([]);
    });

    test('keeps quoted paths without their quotes', () => {
        expect(pathCandidates('File "/tmp/x.py", line 3')[0]).toMatchObject({ start: 6, path: '/tmp/x.py' });
    });
});

describe('linkLocations', () => {
    test('keeps absolute paths', () => {
        expect(linkLocations('/etc/hosts', ['/w'], '/home/u')).toEqual(['/etc/hosts']);
    });

    test('expands the home folder', () => {
        expect(linkLocations('~/notes.md', ['/w'], '/home/u')).toEqual(['/home/u/notes.md']);
    });

    test('tries every root and the git diff prefixes', () => {
        expect(linkLocations('./a/src/x.ts', ['/cwd', '/w', '/w'], null)).toEqual(['/cwd/a/src/x.ts', '/cwd/src/x.ts', '/w/a/src/x.ts', '/w/src/x.ts']);
    });
});
