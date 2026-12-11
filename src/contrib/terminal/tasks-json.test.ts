import { expect, test } from 'bun:test';
import { parseTasksJson } from './tasks-json';

test('top-level defaults and platform overrides apply to each task', () => {
    const [task] = parseTasksJson(
        {
            version: '2.0.0',
            options: { cwd: '${workspaceFolder}/app' },
            presentation: { reveal: 'silent' },
            tasks: [{ label: 'build', type: 'shell', command: 'make', args: ['all', 'a b'], osx: { command: 'gmake' }, presentation: { panel: 'dedicated' }, group: { kind: 'build', isDefault: true } }],
        },
        'macos',
    );
    expect(task).toMatchObject({ label: 'build', command: 'gmake', args: ['all', "'a b'"], options: { cwd: '${workspaceFolder}/app' }, group: { kind: 'build', isDefault: true } });
    expect(task.presentation).toMatchObject({ reveal: 'silent', panel: 'dedicated' });
});

test('dependsOn, its order and compound tasks', () => {
    const [all] = parseTasksJson({ tasks: [{ label: 'all', dependsOn: ['lint', { type: 'npm', label: 'npm: test' }], dependsOrder: 'sequence' }] }, 'linux');
    expect(all).toMatchObject({ type: 'compound', dependsOn: ['lint', 'npm: test'], dependsOrder: 'sequence' });
});

test('custom types keep their definition and default labels', () => {
    const [npm, tsc, go] = parseTasksJson({ tasks: [{ type: 'npm', script: 'lint', problemMatcher: ['$eslint-stylish'] }, { type: 'typescript', tsconfig: 'tsconfig.json', option: 'watch' }, { type: 'go', command: 'test', label: 'go tests', group: 'test' }] }, 'linux');
    expect(npm).toMatchObject({ label: 'npm: lint', matchers: ['$eslint-stylish'], defaultMatchers: false });
    expect(tsc).toMatchObject({ label: 'tsc: watch - tsconfig.json', defaultMatchers: true });
    expect(go.definition).toEqual({ type: 'go', command: 'test' });
    expect(go.group).toEqual({ kind: 'test', isDefault: false });
});
