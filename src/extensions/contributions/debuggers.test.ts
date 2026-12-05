import { describe, expect, test } from 'bun:test';
import { parseDebugger, snippetValue } from './debuggers';

describe('snippetValue', () => {
    test('placeholders become their default text and ^ strings are raw JSON', () => {
        const body = { name: '${2:Launch Package}', program: '^"\\${workspaceFolder}${1:}"', file: '^"${1:\\${file\\}}"', port: '^${1:2345}', args: ['$1', 'x'] };
        expect(snippetValue(body)).toEqual({ name: 'Launch Package', program: '${workspaceFolder}', file: '${file}', port: 2345, args: ['', 'x'] });
    });

    test('a raw value that is not JSON stays text', () => {
        expect(snippetValue('^${1:auto}')).toBe('auto');
    });
});

describe('parseDebugger', () => {
    const extension = { id: 'p.x', path: '/ext' };

    test('resolves the program against the extension and takes the platform override', () => {
        const parsed = parseDebugger(extension, { type: 'x', label: 'X', program: './out/a.js', runtime: 'node', osx: { program: './out/mac.js' }, variables: { pick: 'x.pick', bad: 1 } }, 'osx');
        expect(parsed?.program).toBe('/ext/out/mac.js');
        expect(parsed?.runtime).toBe('node');
        expect(parsed?.variables).toEqual({ pick: 'x.pick' });
    });

    test('keeps only well-formed initial configurations and rejects entries without a type', () => {
        expect(parseDebugger(extension, { type: 'x', initialConfigurations: [{ type: 'x', name: 'a', request: 'launch' }, { name: 'b' }] }, 'linux')?.initialConfigurations).toHaveLength(1);
        expect(parseDebugger(extension, { label: 'none' }, 'linux')).toBeUndefined();
    });
});
