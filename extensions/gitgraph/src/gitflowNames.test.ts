import { describe, expect, test } from 'bun:test';
import { detectGitflow, type FlowNames, resolveFlowNames } from './gitflowNames';

const DEFAULTS: FlowNames = {
    master: 'main',
    develop: 'develop',
    prefixes: { feature: 'feature/', bugfix: 'bugfix/', release: 'release/', hotfix: 'hotfix/', support: 'support/' },
    versionTag: '',
};

describe('detectGitflow', () => {
    test('recognizes main, develop and prefixed branches without git-flow config', () => {
        const result = detectGitflow(['main', 'develop', 'feature/x', 'feature/y', 'hotfix/1.0.1'], DEFAULTS);
        expect(result.detected).toBe(true);
        expect(result.master).toBe('main');
        expect(result.counts).toEqual({ feature: 2, bugfix: 0, release: 0, hotfix: 1, support: 0 });
    });

    test('accepts master when the configured main branch is main', () => {
        expect(detectGitflow(['master', 'develop'], DEFAULTS)).toMatchObject({ detected: true, master: 'master' });
    });

    test('needs both the main and the development branch', () => {
        expect(detectGitflow(['main', 'feature/x'], DEFAULTS).detected).toBe(false);
        expect(detectGitflow(['develop', 'feature/x'], DEFAULTS).detected).toBe(false);
    });

    test('uses configured names', () => {
        const names = { ...DEFAULTS, master: 'production', develop: 'next', prefixes: { ...DEFAULTS.prefixes, feature: 'feat-' } };
        const result = detectGitflow(['production', 'next', 'feat-login', 'main'], names);
        expect(result).toMatchObject({ detected: true, master: 'production' });
        expect(result.counts.feature).toBe(1);
        expect(detectGitflow(['main', 'develop'], names).detected).toBe(false);
    });
});

describe('resolveFlowNames', () => {
    test('git config wins over settings key by key', () => {
        const names = resolveFlowNames({ main: 'trunk', prefixes: { feature: 'f/' } }, DEFAULTS);
        expect(names.master).toBe('trunk');
        expect(names.develop).toBe('develop');
        expect(names.prefixes.feature).toBe('f/');
        expect(names.prefixes.bugfix).toBe('bugfix/');
    });

    test('prefers git-flow master over main and keeps an empty version tag prefix', () => {
        const names = resolveFlowNames({ master: 'master', main: 'main', versionTag: '', prefixes: {} }, { ...DEFAULTS, versionTag: 'v' });
        expect(names.master).toBe('master');
        expect(names.versionTag).toBe('');
    });
});
