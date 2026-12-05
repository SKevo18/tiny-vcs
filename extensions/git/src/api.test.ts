import { describe, expect, test } from 'bun:test';
import { mergeDiffStats, parseGitHubRemote } from './api';

describe('mergeDiffStats', () => {
    test('pairs name-status entries with numstat counts, including renames and binaries', () => {
        const nameStatus = 'M\0src/a.ts\0R087\0old.ts\0new.ts\0A\0logo.png\0';
        const numstat = '3\t1\tsrc/a.ts\0' + '2\t2\t\0old.ts\0new.ts\0' + '-\t-\tlogo.png\0';
        expect(mergeDiffStats(nameStatus, numstat)).toEqual([
            { status: 'M', path: 'src/a.ts', additions: 3, deletions: 1, binary: false },
            { status: 'R', origPath: 'old.ts', path: 'new.ts', additions: 2, deletions: 2, binary: false },
            { status: 'A', path: 'logo.png', additions: 0, deletions: 0, binary: true },
        ]);
    });
});

describe('parseGitHubRemote', () => {
    test('accepts https and ssh remotes', () => {
        expect(parseGitHubRemote('https://github.com/skevo18/tiny-vsc.git')).toEqual({ owner: 'skevo18', repo: 'tiny-vsc' });
        expect(parseGitHubRemote('git@github.com:skevo18/tiny-vsc.git')).toEqual({ owner: 'skevo18', repo: 'tiny-vsc' });
        expect(parseGitHubRemote('ssh://git@github.com/a/b')).toEqual({ owner: 'a', repo: 'b' });
        expect(parseGitHubRemote('https://gitlab.com/a/b.git')).toBeUndefined();
    });
});
