import { describe, expect, test } from 'bun:test';
import type { ControlList, OpenVsxLatest } from '../management';
import type { ExtensionDescription } from '../registry';
import { attentionSummary, classifyExtension, compareVersions, needsAttention } from './health';

const EMPTY: ControlList = { malicious: [], deprecated: new Map() };

function extension(id: string, version: string, kind: ExtensionDescription['kind'] = 'user'): ExtensionDescription {
    const [publisher, name] = id.split('.');
    return { id, kind, path: `/ext/${id}`, manifest: { name, publisher, version } };
}

function release(version: string, extra: Partial<OpenVsxLatest> = {}): OpenVsxLatest {
    return { namespace: 'acme', name: 'demo', version, preRelease: false, deprecated: false, ...extra };
}

describe('compareVersions', () => {
    test('compares numeric parts as numbers and puts pre-releases first', () => {
        const sorted = ['1.10.0', '1.2.0', '1.2.0-beta.2', '1.2.0-beta.10', '1.2.0-alpha', '1.2', '0.9.9', '1.2.0-beta'].toSorted(compareVersions);
        expect(sorted).toEqual(['0.9.9', '1.2.0-alpha', '1.2.0-beta', '1.2.0-beta.2', '1.2.0-beta.10', '1.2.0', '1.2', '1.10.0']);
        expect(compareVersions('1.2.0+build.5', '1.2.0')).toBe(0);
        expect(compareVersions('v2.0.0', '1.99.0')).toBe(1);
    });
});

describe('classifyExtension', () => {
    test('offers a newer stable release but never a pre-release or an older one', () => {
        const installed = extension('acme.demo', '1.2.0');
        expect(classifyExtension(installed, 'active', release('1.3.0'), EMPTY).update?.version).toBe('1.3.0');
        expect(classifyExtension(installed, 'active', release('1.3.0', { preRelease: true }), EMPTY).update).toBeUndefined();
        expect(classifyExtension(installed, 'active', release('1.2.0'), EMPTY).update).toBeUndefined();
        expect(classifyExtension(installed, 'active', release('1.2.0-rc.1'), EMPTY).update).toBeUndefined();
        expect(classifyExtension(installed, 'active', undefined, EMPTY).update).toBeUndefined();
    });

    test('flags malicious and deprecated extensions from the control list', () => {
        const control: ControlList = {
            malicious: ['evil.stealer'],
            deprecated: new Map([['old.tool', { replacement: { id: 'new.tool', displayName: 'New Tool' } }]]),
        };
        const evil = classifyExtension(extension('evil.stealer', '1.0.0'), 'active', undefined, control);
        expect(evil.malicious).toBe(true);
        expect(needsAttention(evil)).toBe(true);
        const old = classifyExtension(extension('old.tool', '1.0.0'), 'active', undefined, control);
        expect(old.malicious).toBe(false);
        expect(old.deprecation?.replacement?.id).toBe('new.tool');
    });

    test('takes the Open VSX replacement when VS Code lists none', () => {
        const replacement = { id: 'unifiedjs.vscode-mdx', displayName: 'MDX', url: 'https://open-vsx.org/extension/unifiedjs/vscode-mdx' };
        const health = classifyExtension(extension('silvenon.mdx', '0.1.1'), 'enabled', release('0.1.1', { deprecated: true, replacement }), EMPTY);
        expect(health.deprecation?.replacement).toEqual(replacement);
        const listed: ControlList = { malicious: [], deprecated: new Map([['silvenon.mdx', { additionalInfo: 'Use MDX.' }]]) };
        const merged = classifyExtension(extension('silvenon.mdx', '0.1.1'), 'enabled', release('0.1.1', { deprecated: true, replacement }), listed);
        expect(merged.deprecation).toEqual({ additionalInfo: 'Use MDX.', replacement });
    });

    test('counts problem states for built-ins too, but not healthy or disabled extensions', () => {
        const builtin = extension('tiny-vsc.git', '0.0.1', 'builtin');
        expect(classifyExtension(builtin, 'missingDependency', undefined, EMPTY).problem).toBe('missingDependency');
        expect(classifyExtension(builtin, 'restartRequired', undefined, EMPTY).problem).toBe('restartRequired');
        for (const state of ['active', 'enabled', 'disabled'] as const) expect(needsAttention(classifyExtension(builtin, state, undefined, EMPTY))).toBe(false);
        const listed: ControlList = { malicious: ['tiny-vsc.git'], deprecated: new Map() };
        expect(classifyExtension(builtin, 'active', release('9.0.0'), listed)).toEqual({ update: undefined, malicious: false, deprecation: undefined, problem: undefined });
    });
});

describe('attentionSummary', () => {
    test('says what the badge counts and is empty when nothing needs attention', () => {
        expect(attentionSummary([{ malicious: false }])).toBeUndefined();
        const summary = attentionSummary([{ malicious: false, update: release('2.0.0') }, { malicious: true, problem: 'failed' }, { malicious: false }]);
        expect(summary).toBe('2 extensions need attention (1 update, 1 malicious, 1 problem)');
    });
});
