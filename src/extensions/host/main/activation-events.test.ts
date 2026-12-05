import { describe, expect, test } from 'bun:test';
import type { ExtensionManifest } from '../../manifest';
import { activationEvents, isEager, literalGlobs, matchesEvent, workspaceContains, workspaceContainsGlobs } from './activation-events';

const manifest = (extra: Partial<ExtensionManifest>): ExtensionManifest => ({ name: 'x', publisher: 'p', version: '1.0.0', ...extra });

describe('activationEvents', () => {
    test('adds implicit events for contributed commands, views and languages', () => {
        const events = activationEvents(
            manifest({
                activationEvents: ['onStartupFinished'],
                contributes: {
                    commands: [{ command: 'x.run' }],
                    views: { explorer: [{ id: 'x.tree' }], custom: [{ id: 'x.other' }] },
                    languages: [{ id: 'xlang' }],
                    debuggers: [{ type: 'xdbg' }, { type: '*' }],
                },
            }),
        );
        expect(events.toSorted()).toEqual(['onCommand:x.run', 'onDebugResolve:xdbg', 'onLanguage:xlang', 'onStartupFinished', 'onView:x.other', 'onView:x.tree']);
    });

    test('tolerates malformed contributions', () => {
        expect(activationEvents(manifest({ contributes: { commands: 'nope', views: { a: null } } }))).toEqual([]);
    });
});

describe('matching', () => {
    test('exact events and the bare onLanguage event', () => {
        expect(matchesEvent(['onCommand:a'], 'onCommand:a')).toBe(true);
        expect(matchesEvent(['onCommand:a'], 'onCommand:b')).toBe(false);
        expect(matchesEvent(['onLanguage'], 'onLanguage:python')).toBe(true);
        expect(matchesEvent(['onLanguage:go'], 'onLanguage:python')).toBe(false);
        expect(matchesEvent(['onLanguage'], 'onView:x')).toBe(false);
    });

    test('* means eager', () => {
        expect(isEager(['*'])).toBe(true);
        expect(isEager(['onStartupFinished'])).toBe(false);
    });

    test('workspaceContains globs match workspace-relative files', () => {
        const globs = workspaceContainsGlobs(['workspaceContains:**/*.csproj', 'workspaceContains:package.json', 'onCommand:x']);
        expect(globs).toEqual(['**/*.csproj', 'package.json']);
        expect(workspaceContains(globs, ['src/app/App.csproj'])).toBe(true);
        expect(workspaceContains(globs, ['package.json'])).toBe(true);
        expect(workspaceContains(globs, ['sub/package.json'])).toBe(false);
        expect(workspaceContains(['./tsconfig.json'], ['tsconfig.json'])).toBe(true);
    });

    test('folder patterns match folders that hold indexed files, and literal globs are listed for a disk check', () => {
        expect(workspaceContains(['**/.mvn'], ['app/.mvn/wrapper/maven-wrapper.properties'])).toBe(true);
        expect(workspaceContains(['gradle'], ['gradle/wrapper/gradle-wrapper.jar'])).toBe(true);
        expect(workspaceContains(['gradle'], ['gradlew'])).toBe(false);
        expect(literalGlobs(['./.git', '**/*.go', 'pom.xml', '{a,b}.txt'])).toEqual(['.git', 'pom.xml']);
    });
});
