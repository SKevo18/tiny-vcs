import { describe, expect, test } from 'bun:test';
import { globToRegExp } from './glob';

describe('globToRegExp', () => {
    test('double star prefix matches at any depth including the root', () => {
        const re = globToRegExp('**/.git');
        expect(re.test('.git')).toBe(true);
        expect(re.test('vendor/lib/.git')).toBe(true);
        expect(re.test('.github')).toBe(false);
    });

    test('single star stays inside one path segment', () => {
        const re = globToRegExp('src/*.ts');
        expect(re.test('src/main.ts')).toBe(true);
        expect(re.test('src/lib/main.ts')).toBe(false);
    });

    test('braces, question marks and literal dots', () => {
        const re = globToRegExp('**/*.{db,sqlite}?');
        expect(re.test('data/app.db3')).toBe(true);
        expect(re.test('data/appxdb3')).toBe(false);
        expect(globToRegExp('a?c').test('abc')).toBe(true);
        expect(globToRegExp('a?c').test('a/c')).toBe(false);
    });

    test('anyDepth matches file names in any folder', () => {
        const re = globToRegExp('*.tpl', true);
        expect(re.test('templates/page.tpl')).toBe(true);
        expect(re.test('page.tpl')).toBe(true);
        expect(re.test('page.tpl.bak')).toBe(false);
    });
});
