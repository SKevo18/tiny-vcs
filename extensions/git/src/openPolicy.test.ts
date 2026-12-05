import { describe, expect, test } from 'bun:test';
import { closeInMemory, resolveOpenRepositories, scanMemory, workspaceRepository } from './openPolicy';

const ROOT = '/work/app';
const NESTED = ['/work/app', '/work/app/libs/a', '/work/app/tmp/scratch'];

describe('workspaceRepository', () => {
    test('prefers the root and falls back to the innermost parent repository', () => {
        expect(workspaceRepository(ROOT, NESTED)).toBe('/work/app');
        expect(workspaceRepository('/work/app/src', ['/work', '/work/app', '/work/app/src/x'])).toBe('/work/app');
        expect(workspaceRepository('/elsewhere', NESTED)).toBeUndefined();
    });
});

describe('resolveOpenRepositories', () => {
    test('opens only the workspace repository the first time and remembers the rest as closed', () => {
        const { open, memory } = resolveOpenRepositories(ROOT, NESTED, undefined);
        expect(open).toEqual(['/work/app']);
        expect(memory.closed).toEqual(['/work/app/libs/a', '/work/app/tmp/scratch']);
        expect(memory.seen).toEqual(NESTED);
    });

    test('opens repositories that were never seen before and keeps closed ones closed', () => {
        const first = resolveOpenRepositories(ROOT, NESTED, undefined).memory;
        const { open, memory } = resolveOpenRepositories(ROOT, [...NESTED, '/work/app/new'], first);
        expect(open).toEqual(['/work/app', '/work/app/new']);
        expect(memory.seen).toContain('/work/app/new');
        expect(memory.closed).toEqual(first.closed);
    });

    test('opens the parent repository when the workspace is a subfolder', () => {
        const { open } = resolveOpenRepositories('/work/app/src', ['/work/app', '/work/app/src/vendor'], undefined);
        expect(open).toEqual(['/work/app']);
    });

    test('a closed repository stays closed across reloads until a scan', () => {
        let memory = resolveOpenRepositories(ROOT, NESTED, undefined).memory;
        memory = scanMemory(NESTED, memory);
        expect(resolveOpenRepositories(ROOT, NESTED, memory).open).toEqual(NESTED);
        memory = closeInMemory(memory, '/work/app/libs/a');
        expect(resolveOpenRepositories(ROOT, NESTED, memory).open).toEqual(['/work/app', '/work/app/tmp/scratch']);
        expect(resolveOpenRepositories(ROOT, NESTED, scanMemory(NESTED, memory)).open).toEqual(NESTED);
    });

    test('lists the workspace repository first', () => {
        const memory = { seen: ['/work', '/work/a'], closed: [] };
        expect(resolveOpenRepositories('/work/b', ['/work/a', '/work'], memory).open).toEqual(['/work', '/work/a']);
    });
});
