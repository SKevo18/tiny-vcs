import { type Accessor, createMemo, createRoot, createSignal, type Setter } from 'solid-js';
import type { RepoStatus, StatusFile } from '@ext/git/src/api';
import { absolutePath, type Repository } from '@ext/git/src/repository';
import { setting } from '@/lib/settings';
import { loadState, saveState } from '@/lib/storage';

export type GroupId = 'merge' | 'index' | 'workingTree' | 'untracked';

export interface Resource {
    repo: Repository;
    group: GroupId;
    /** Path relative to the repository root with `/` separators. */
    path: string;
    abs: string;
    origPath?: string;
    letter: string;
    color: string;
    tooltip: string;
    deleted: boolean;
    untracked: boolean;
    added: boolean;
}

export interface ResourceGroup {
    id: GroupId;
    label: string;
    resources: Resource[];
}

/** CSS color of a `gitDecoration.*ResourceForeground` theme key, like `modified`. */
export const color = (name: string) => `var(--vscode-gitDecoration-${name}ResourceForeground)`;

interface Kind {
    letter: string;
    color: string;
    tooltip: string;
}

const STAGED_KINDS: Record<string, Kind> = {
    M: { letter: 'M', color: color('modified'), tooltip: 'Index Modified' },
    A: { letter: 'A', color: color('added'), tooltip: 'Index Added' },
    D: { letter: 'D', color: color('deleted'), tooltip: 'Index Deleted' },
    R: { letter: 'R', color: color('renamed'), tooltip: 'Index Renamed' },
    C: { letter: 'C', color: color('added'), tooltip: 'Index Copied' },
    T: { letter: 'T', color: color('modified'), tooltip: 'Index Type Changed' },
};

const WORKTREE_KINDS: Record<string, Kind> = {
    M: { letter: 'M', color: color('modified'), tooltip: 'Modified' },
    A: { letter: 'A', color: color('added'), tooltip: 'Intent to Add' },
    D: { letter: 'D', color: color('deleted'), tooltip: 'Deleted' },
    R: { letter: 'R', color: color('renamed'), tooltip: 'Intent to Rename' },
    T: { letter: 'T', color: color('modified'), tooltip: 'Type Changed' },
    '?': { letter: 'U', color: color('untracked'), tooltip: 'Untracked' },
};

const CONFLICT_TOOLTIPS: Record<string, string> = {
    UU: 'Conflict: Both Modified',
    AA: 'Conflict: Both Added',
    DD: 'Conflict: Both Deleted',
    AU: 'Conflict: Added By Us',
    UA: 'Conflict: Added By Them',
    DU: 'Conflict: Deleted By Us',
    UD: 'Conflict: Deleted By Them',
};

function resource(repo: Repository, file: StatusFile, group: GroupId, code: string, kind: Kind): Resource {
    return {
        repo,
        group,
        path: file.path,
        abs: absolutePath(repo, file.path),
        origPath: group === 'index' ? file.origPath : undefined,
        letter: kind.letter,
        color: kind.color,
        tooltip: kind.tooltip,
        deleted: code === 'D',
        untracked: file.untracked,
        added: code === 'A' || file.untracked,
    };
}

function conflictResource(repo: Repository, file: StatusFile): Resource {
    const xy = `${file.index}${file.worktree}`;
    return {
        ...resource(repo, file, 'merge', '', { letter: 'C', color: color('conflicting'), tooltip: CONFLICT_TOOLTIPS[xy] ?? 'Conflict' }),
        deleted: xy === 'DD',
    };
}

const byPath = (a: Resource, b: Resource) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Splits a status into VS Code's resource groups. Empty Merge, Staged and Untracked groups are left out. */
export function groupStatus(repo: Repository, status: RepoStatus | undefined): ResourceGroup[] {
    const merge: Resource[] = [];
    const index: Resource[] = [];
    const workingTree: Resource[] = [];
    const untracked: Resource[] = [];
    const untrackedMode = setting<string>('git.untrackedChanges');
    for (const file of status?.files ?? []) {
        if (file.ignored) continue;
        if (file.conflict) {
            merge.push(conflictResource(repo, file));
        } else if (file.untracked) {
            if (untrackedMode === 'hidden') continue;
            (untrackedMode === 'separate' ? untracked : workingTree).push(resource(repo, file, untrackedMode === 'separate' ? 'untracked' : 'workingTree', '?', WORKTREE_KINDS['?']));
        } else {
            const staged = STAGED_KINDS[file.index];
            if (staged) index.push(resource(repo, file, 'index', file.index, staged));
            const changed = WORKTREE_KINDS[file.worktree];
            if (changed) workingTree.push(resource(repo, file, 'workingTree', file.worktree, changed));
        }
    }
    const groups: ResourceGroup[] = [];
    if (merge.length) groups.push({ id: 'merge', label: 'Merge Changes', resources: merge.toSorted(byPath) });
    if (index.length) groups.push({ id: 'index', label: 'Staged Changes', resources: index.toSorted(byPath) });
    groups.push({ id: 'workingTree', label: 'Changes', resources: workingTree.toSorted(byPath) });
    if (untracked.length) groups.push({ id: 'untracked', label: 'Untracked Changes', resources: untracked.toSorted(byPath) });
    return groups;
}

const groupMemos = new WeakMap<Repository, Accessor<ResourceGroup[]>>();

/** Resource groups of a repository. Memoized per repository and reactive. */
export function resourceGroups(repo: Repository): Accessor<ResourceGroup[]> {
    let memo = groupMemos.get(repo);
    if (!memo) {
        memo = createRoot(() => createMemo(() => groupStatus(repo, repo.status())));
        groupMemos.set(repo, memo);
    }
    return memo;
}

export function groupResources(repo: Repository, id: GroupId): Resource[] {
    return resourceGroups(repo)().find((g) => g.id === id)?.resources ?? [];
}

/** Number of changes shown in the activity badge, following `git.countBadge`. */
export function changeCount(repo: Repository): number {
    const mode = setting<string>('git.countBadge');
    if (mode === 'off') return 0;
    return resourceGroups(repo)().reduce((sum, group) => sum + (mode === 'all' ? group.resources.length : group.resources.filter((r) => !r.untracked).length), 0);
}

export function isDirty(repo: Repository): boolean {
    return (repo.status()?.files ?? []).some((f) => !f.ignored);
}

export function branchLabel(repo: Repository): string {
    const branch = repo.status()?.branch;
    if (!branch) return '';
    if (branch.detached) return branch.oid?.slice(0, 8) ?? 'HEAD';
    return branch.head ?? '';
}

const messages = new Map<string, [Accessor<string>, Setter<string>]>();

function messageSignal(repo: Repository): [Accessor<string>, Setter<string>] {
    let signal = messages.get(repo.root);
    if (!signal) {
        const created = createRoot(() => createSignal(''));
        signal = created;
        messages.set(repo.root, created);
        void loadState<string>(`scm.message:${repo.root}`, '').then((saved) => {
            if (saved && !created[0]()) created[1](saved);
        });
    }
    return signal;
}

/** Commit message typed in the view, persisted per repository. */
export function commitMessage(repo: Repository): string {
    return messageSignal(repo)[0]();
}

export function setCommitMessage(repo: Repository, value: string): void {
    messageSignal(repo)[1](value);
    saveState(`scm.message:${repo.root}`, value);
}

export type ViewMode = 'list' | 'tree';

const [viewMode, setViewModeSignal] = createSignal<ViewMode>('list');
export { viewMode };

export async function loadViewMode(): Promise<void> {
    setViewModeSignal(await loadState<ViewMode>('scm.viewMode', setting<string>('scm.defaultViewMode') === 'tree' ? 'tree' : 'list'));
}

export function setViewMode(mode: ViewMode): void {
    setViewModeSignal(mode);
    saveState('scm.viewMode', mode);
}
