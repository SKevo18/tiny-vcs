import { describe, expect, test } from 'bun:test';
import { type HeadContext, headFor, parseLinkedBranches, preferredPullRequest } from './prLookup';

const context: HeadContext = {
    ref: { owner: 'upstream', repo: 'project', root: '/repo', remote: 'origin' },
    owners: new Map([
        ['origin', 'upstream'],
        ['fork', 'contributor'],
        ['team/fork', 'another-contributor'],
    ]),
    linked: new Map([['pr/42', 42]]),
};

describe('branch pull request heads', () => {
    test('a renamed local branch follows its upstream into the fork', () => {
        expect(headFor(context, { name: 'my-local-name', upstream: 'fork/fix/bug' })).toEqual({ owner: 'contributor', name: 'fix/bug' });
    });

    test('the longest remote name wins when remote names contain slashes', () => {
        expect(headFor(context, { name: 'work', upstream: 'team/fork/fix/bug' })).toEqual({ owner: 'another-contributor', name: 'fix/bug' });
    });

    test('a non-GitHub upstream does not inherit the owner of the GitHub remote', () => {
        expect(headFor(context, { name: 'work', upstream: 'local/work' })).toBeUndefined();
    });

    test('remote rows accept both qualified names and names without the remote', () => {
        expect(headFor(context, { name: 'fork/fix/bug', remote: 'fork' })).toEqual({ owner: 'contributor', name: 'fix/bug' });
        expect(headFor(context, { name: 'fix/bug', remote: 'fork' })).toEqual({ owner: 'contributor', name: 'fix/bug' });
    });

    test('a pull request checkout follows its number even when the local name differs', () => {
        expect(headFor(context, { name: 'pr/42', upstream: 'origin/main' })).toEqual({ owner: 'upstream', name: 'pr/42', number: 42 });
    });

    test('pull request branch links do not link to a different GitHub repository', () => {
        const output = [
            'branch.pr/42.github-pr-owner-number Upstream#Project#42',
            'branch.other.github-pr-owner-number someone#project#99',
            'branch.different.github-pr-owner-number upstream#another#11',
            'branch.ordinary.remote origin',
        ].join('\n');
        expect([...parseLinkedBranches(output, context.ref)]).toEqual([['pr/42', 42]]);
    });

    test('an open or draft pull request takes precedence over a more recently updated merged one', () => {
        const merged = { state: 'merged' as const, number: 1 };
        const draft = { state: 'draft' as const, number: 2 };
        expect(preferredPullRequest([merged, draft])).toBe(draft);
        expect(preferredPullRequest([merged])).toBe(merged);
    });
});
