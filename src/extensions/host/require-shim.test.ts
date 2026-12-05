import { describe, expect, test } from 'bun:test';
import { type CommonJsFactory, runCommonJs, workerScript } from './require-shim';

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
