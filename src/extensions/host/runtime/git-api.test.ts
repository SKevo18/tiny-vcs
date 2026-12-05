import { expect, test } from 'bun:test';
import { parseRefs, RefType } from './git-api';

const line = (...fields: string[]) => fields.join('\x1f');

test('parseRefs keeps upstreams, peels annotated tags and drops remote HEAD symrefs', () => {
    const output = [
        line('refs/heads/main', 'aaa', '', 'origin/main'),
        line('refs/remotes/origin/HEAD', 'bbb', '', ''),
        line('refs/remotes/origin/feature/x', 'ccc', '', ''),
        line('refs/tags/v1', 'tagobject', 'commit1', ''),
        line('refs/tags/light', 'commit2', '', ''),
        '',
    ].join('\n');
    expect(parseRefs(output)).toEqual([
        { type: RefType.Head, name: 'main', commit: 'aaa', upstream: 'origin/main' },
        { type: RefType.RemoteHead, name: 'origin/feature/x', commit: 'ccc', remote: 'origin' },
        { type: RefType.Tag, name: 'v1', commit: 'commit1' },
        { type: RefType.Tag, name: 'light', commit: 'commit2' },
    ]);
});
