import { describe, expect, test } from 'bun:test';
import { basename, dirname, extname, fileUri, join, pathFromUri, relative, resolve, tildify } from './paths';

describe('paths', () => {
    test('basename and dirname handle both separators', () => {
        expect(basename('/a/b/c.ts')).toBe('c.ts');
        expect(basename('C:\\a\\b\\')).toBe('b');
        expect(dirname('/a/b/c.ts')).toBe('/a/b');
        expect(dirname('/a')).toBe('/');
    });

    test('extname ignores dotfiles', () => {
        expect(extname('/a/.gitignore')).toBe('');
        expect(extname('/a/App.TSX')).toBe('tsx');
    });

    test('join keeps the native separator', () => {
        expect(join('/a/', 'b', '/c/')).toBe('/a/b/c');
        expect(join('C:\\proj', 'src/main.ts')).toBe('C:\\proj\\src\\main.ts');
    });

    test('relative returns undefined outside the root', () => {
        expect(relative('/repo', '/repo/src/a.ts')).toBe('src/a.ts');
        expect(relative('/repo', '/repo')).toBe('');
        expect(relative('/repo', '/repository/a.ts')).toBeUndefined();
        expect(resolve('/repo', 'src/a.ts')).toBe('/repo/src/a.ts');
    });

    test('file URIs round trip, including Windows drives and special characters', () => {
        expect(pathFromUri(fileUri('/tmp/a b#c.ts'))).toBe('/tmp/a b#c.ts');
        expect(pathFromUri(fileUri('C:\\x\\y.ts'))).toBe('C:\\x\\y.ts');
    });

    test('tildify shortens the home directory', () => {
        expect(tildify('/Users/me/code', '/Users/me')).toBe('~/code');
        expect(tildify('/Users/meow/code', '/Users/me')).toBe('/Users/meow/code');
    });
});
