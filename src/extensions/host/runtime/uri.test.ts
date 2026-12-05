import { afterEach, describe, expect, test } from 'bun:test';
import { setWindowsPaths, Uri, type UriComponents } from './uri';

afterEach(() => setWindowsPaths(false));

describe('Uri', () => {
    test('parses components and decodes percent escapes', () => {
        const uri = Uri.parse('https://user@Example.com:8080/a%20b/c?q=1&r=2#frag');
        expect(uri.scheme).toBe('https');
        expect(uri.authority).toBe('user@Example.com:8080');
        expect(uri.path).toBe('/a b/c');
        expect(uri.query).toBe('q=1&r=2');
        expect(uri.fragment).toBe('frag');
    });

    test('formats like VS Code, encoding the path and lowercasing the host', () => {
        expect(Uri.parse('https://Example.com/a b/ü?x=1').toString()).toBe('https://example.com/a%20b/%C3%BC?x%3D1');
        expect(Uri.parse('https://example.com/a b').toString(true)).toBe('https://example.com/a b');
        expect(Uri.file('/Users/me/my file.ts').toString()).toBe('file:///Users/me/my%20file.ts');
    });

    test('round-trips file paths with special characters', () => {
        const path = '/tmp/a b/#hash?/ü.txt';
        const uri = Uri.file(path);
        expect(uri.fsPath).toBe(path);
        expect(Uri.parse(uri.toString()).fsPath).toBe(path);
    });

    test('a string without scheme parses as file, strict parsing rejects it', () => {
        expect(Uri.parse('/just/a/path').scheme).toBe('file');
        expect(() => Uri.parse('/just/a/path', true)).toThrow('Scheme is missing');
    });

    test('Windows drive letters and UNC paths', () => {
        setWindowsPaths(true);
        const drive = Uri.file('C:\\Users\\me\\x.ts');
        expect(drive.path).toBe('/C:/Users/me/x.ts');
        expect(drive.fsPath).toBe('c:\\Users\\me\\x.ts');
        expect(drive.toString()).toBe('file:///c:/Users/me/x.ts');
        const unc = Uri.file('\\\\server\\share\\x.ts');
        expect(unc.authority).toBe('server');
        expect(unc.fsPath).toBe('\\\\server\\share\\x.ts');
    });

    test('joinPath normalizes segments and with replaces components', () => {
        const base = Uri.file('/ext/root');
        expect(Uri.joinPath(base, 'media', '../dist', './icon.svg').path).toBe('/ext/root/dist/icon.svg');
        expect(Uri.joinPath(base, '..', 'other').path).toBe('/ext/other');
        const changed = base.with({ scheme: 'untitled', path: '/Untitled-1' });
        expect(changed.toString()).toBe('untitled:/Untitled-1');
        expect(base.with({})).toBe(base);
    });

    test('toJSON and revive keep the components', () => {
        const uri = Uri.parse('vscode-notebook-cell:/a/b.ipynb#cell1');
        const json = JSON.parse(JSON.stringify(uri)) as UriComponents & { $mid: number };
        expect(json.$mid).toBe(1);
        const revived = Uri.revive(json);
        expect(revived.toString()).toBe(uri.toString());
        expect(Uri.isUri(revived)).toBe(true);
        expect(Uri.isUri(json)).toBe(false);
    });

    test('rejects illegal schemes', () => {
        expect(() => Uri.from({ scheme: 'a b' })).toThrow('Scheme contains illegal characters');
    });
});
