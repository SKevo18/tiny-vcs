import { describe, expect, test } from 'bun:test';
import { commitUrl, fileUrl, parseRemote } from './remoteUrl';

describe('parseRemote', () => {
    test('reads https, ssh and scp-like URLs and drops credentials, ports and .git', () => {
        expect(parseRemote('https://github.com/SKevo18/tiny-vsc.git')).toEqual({ kind: 'github', web: 'https://github.com/SKevo18/tiny-vsc' });
        expect(parseRemote('git@github.com:SKevo18/tiny-vsc.git')).toEqual({ kind: 'github', web: 'https://github.com/SKevo18/tiny-vsc' });
        expect(parseRemote('ssh://git@ssh.github.com:443/SKevo18/tiny-vsc.git')).toEqual({ kind: 'github', web: 'https://github.com/SKevo18/tiny-vsc' });
        expect(parseRemote('https://user:token@gitlab.example.com/group/sub/repo/')).toEqual({ kind: 'gitlab', web: 'https://gitlab.example.com/group/sub/repo' });
        expect(parseRemote('git@bitbucket.org:team/repo.git')?.kind).toBe('bitbucket');
        expect(parseRemote('https://codeberg.org/me/repo.git')?.kind).toBe('gitea');
        expect(parseRemote('git@git.sr.ht:~me/repo')).toEqual({ kind: 'sourcehut', web: 'https://git.sr.ht/~me/repo' });
    });

    test('maps Azure DevOps ssh remotes to their web pages', () => {
        expect(parseRemote('git@ssh.dev.azure.com:v3/org/project/repo')).toEqual({ kind: 'azure', web: 'https://dev.azure.com/org/project/_git/repo' });
        expect(parseRemote('https://org@dev.azure.com/org/project/_git/repo')).toEqual({ kind: 'azure', web: 'https://dev.azure.com/org/project/_git/repo' });
        expect(parseRemote('org@vs-ssh.visualstudio.com:v3/org/project/repo')?.web).toBe('https://org.visualstudio.com/project/_git/repo');
    });

    test('has no web page for local remotes', () => {
        expect(parseRemote('/srv/git/repo.git')).toBeUndefined();
        expect(parseRemote('../other')).toBeUndefined();
    });
});

describe('fileUrl', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const at = { kind: 'commit', name: sha } as const;
    const github = { kind: 'github', web: 'https://github.com/o/r' } as const;

    test('writes each host its own line anchor', () => {
        const lines = { startLine: 10, endLine: 12 };
        expect(fileUrl(github, at, 'src/a.ts', { range: lines })).toBe(`https://github.com/o/r/blob/${sha}/src/a.ts#L10-L12`);
        expect(fileUrl(github, at, 'src/a.ts', { range: { startLine: 3, endLine: 3 } })).toBe(`https://github.com/o/r/blob/${sha}/src/a.ts#L3`);
        expect(fileUrl({ kind: 'gitlab', web: 'https://gitlab.com/o/r' }, at, 'a.ts', { range: lines })).toBe(`https://gitlab.com/o/r/-/blob/${sha}/a.ts#L10-12`);
        expect(fileUrl({ kind: 'bitbucket', web: 'https://bitbucket.org/o/r' }, at, 'a.ts', { range: lines })).toBe(`https://bitbucket.org/o/r/src/${sha}/a.ts#lines-10:12`);
        expect(fileUrl({ kind: 'gitea', web: 'https://codeberg.org/o/r' }, { kind: 'branch', name: 'main' }, 'a.ts', { range: lines })).toBe('https://codeberg.org/o/r/src/branch/main/a.ts#L10-L12');
        expect(fileUrl({ kind: 'sourcehut', web: 'https://git.sr.ht/~o/r' }, at, 'a.ts', { range: lines })).toBe(`https://git.sr.ht/~o/r/tree/${sha}/item/a.ts#L10-12`);
    });

    test('keeps columns where the host supports them', () => {
        const chars = { startLine: 10, endLine: 12, startColumn: 5, endColumn: 8 };
        expect(fileUrl(github, at, 'a.ts', { range: chars })).toBe(`https://github.com/o/r/blob/${sha}/a.ts#L10C5-L12C8`);
        expect(fileUrl({ kind: 'gitlab', web: 'https://gitlab.com/o/r' }, at, 'a.ts', { range: chars })).toBe(`https://gitlab.com/o/r/-/blob/${sha}/a.ts#L10-12`);
        const azure = { kind: 'azure', web: 'https://dev.azure.com/org/p/_git/r' } as const;
        expect(fileUrl(azure, { kind: 'branch', name: 'main' }, 'src/a.ts', { range: chars })).toBe(
            'https://dev.azure.com/org/p/_git/r?path=%2Fsrc%2Fa.ts&version=GBmain&line=10&lineEnd=12&lineStartColumn=5&lineEndColumn=8&lineStyle=plain&_a=contents',
        );
        expect(fileUrl(azure, at, 'a.ts', { range: { startLine: 4, endLine: 4 } })).toContain('&line=4&lineEnd=5&lineStartColumn=1&lineEndColumn=1&');
    });

    test('links folders, the repository root and paths that need escaping', () => {
        expect(fileUrl(github, { kind: 'branch', name: 'feature/x' }, 'src/my dir', { folder: true })).toBe('https://github.com/o/r/tree/feature/x/src/my%20dir');
        expect(fileUrl(github, at, '', { folder: true })).toBe(`https://github.com/o/r/tree/${sha}`);
        expect(fileUrl(github, at, 'docs/#1.md')).toBe(`https://github.com/o/r/blob/${sha}/docs/%231.md`);
    });
});

describe('commitUrl', () => {
    test('uses each host commit page', () => {
        expect(commitUrl({ kind: 'github', web: 'https://github.com/o/r' }, 'abc')).toBe('https://github.com/o/r/commit/abc');
        expect(commitUrl({ kind: 'gitlab', web: 'https://gitlab.com/o/r' }, 'abc')).toBe('https://gitlab.com/o/r/-/commit/abc');
        expect(commitUrl({ kind: 'bitbucket', web: 'https://bitbucket.org/o/r' }, 'abc')).toBe('https://bitbucket.org/o/r/commits/abc');
    });
});
