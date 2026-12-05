import { describe, expect, test } from 'bun:test';
import { type CommonJsFactory, runCommonJs, VscodeModules, workerScript } from './require-shim';

describe('runCommonJs', () => {
    test('runs a bundle with module.exports and this bound to exports', () => {
        const factory: CommonJsFactory = function (this: unknown, exports, require, module, filename, dirname) {
            const vscode = require('vscode') as { version: string };
            (exports as Record<string, unknown>).version = vscode.version;
            (exports as Record<string, unknown>).same = this === exports;
            (exports as Record<string, unknown>).where = `${dirname}|${filename}`;
            void module;
        };
        const result = runCommonJs(factory, '/ext/dist/extension.js', { vscode: { version: '1.0' } }) as Record<string, unknown>;
        expect(result).toEqual({ version: '1.0', same: true, where: '/ext/dist|/ext/dist/extension.js' });
    });

    test('module.exports replacement wins, like esbuild bundles that assign it', () => {
        const factory: CommonJsFactory = (_exports, _require, module) => {
            module.exports = { activate: () => 'ok' };
        };
        const result = runCommonJs(factory, '/e/x.js', {}) as { activate(): string };
        expect(result.activate()).toBe('ok');
    });

    test('unknown modules throw an error that names what the web host provides', () => {
        const factory: CommonJsFactory = (_exports, require) => {
            require('left-pad');
        };
        expect(() => runCommonJs(factory, '/e/x.js', { vscode: {} })).toThrow("Cannot find module 'left-pad'. The web extension host only provides 'vscode'");
    });
});

describe('workerScript', () => {
    test('wraps code so a trailing line comment cannot swallow the closing brace', () => {
        const script = workerScript('/*runtime*/', 'exports.a = 1; // no newline at the end', 'tiny-vsc-extension://p.n/x.js');
        expect(script).toContain('exports.a = 1; // no newline at the end\n};');
        expect(script.indexOf('__tinyVscFactory')).toBeLessThan(script.indexOf('/*runtime*/'));
        expect(script.trimEnd().endsWith('//# sourceURL=tiny-vsc-extension://p.n/x.js')).toBe(true);
    });

    test('the generated factory runs through runCommonJs', () => {
        const scope: { __tinyVscFactory?: CommonJsFactory } = {};
        const script = workerScript('', 'module.exports = { value: require("vscode").version };', 'x');
        // The test evaluates the generated script the way a classic worker would, with `self` as the global.
        new Function('self', script)(scope);
        const factory = scope.__tinyVscFactory;
        expect(factory).toBeDefined();
        expect(runCommonJs(factory as CommonJsFactory, '/x.js', { vscode: { version: '9' } })).toEqual({ value: '9' });
    });
});

describe('VscodeModules', () => {
    test('each extension gets its own API, also through a real path, and folder prefixes do not match', () => {
        const modules = new VscodeModules<string>();
        modules.add(['/tmp/exts/go', '/private/tmp/exts/go'], 'go');
        modules.add(['/tmp/exts/go-tools/'], 'tools');
        expect(modules.resolve('/private/tmp/exts/go/dist/goMain.js')).toBe('go');
        expect(modules.resolve('/tmp/exts/go/node_modules/x/index.js')).toBe('go');
        expect(modules.resolve('/tmp/exts/go-tools/out/main.js')).toBe('tools');
        expect(modules.resolve('')).toBe('tools');
    });

    test('nested folders pick the deepest, and Windows paths ignore case and separators', () => {
        const modules = new VscodeModules<string>(true);
        modules.add(['C:\\Exts\\outer'], 'outer');
        modules.add(['C:\\Exts\\outer\\inner'], 'inner');
        expect(modules.resolve('c:/exts/OUTER/inner/main.js')).toBe('inner');
        expect(modules.resolve('C:\\Exts\\outer\\main.js')).toBe('outer');
    });
});
