import { createEffect, createMemo, createRoot, createSignal } from 'solid-js';
import { gitRaw, type RepoStatus, type StatusFile } from '@ext/git/src/api';
import { absolutePath, type Repository, repositories, repositoryFor } from '@ext/git/src/repository';
import { debounce } from '@/lib/emitter';
import { dirname, relative } from '@/lib/paths';
import { setting } from '@/lib/settings';
import { type FileDecoration, registerDecorationProvider } from '@/workbench/decorations';
import { color } from './model';

interface Decoration {
    color: string;
    badge: string;
    tooltip: string;
    /** Higher ranks win when a folder contains several kinds of changes. */
    rank: number;
}

const CONFLICT: Decoration = { color: color('conflicting'), badge: '!', tooltip: 'Conflict', rank: 6 };
const LETTERS: Record<string, Decoration> = {
    M: { color: color('modified'), badge: 'M', tooltip: 'Modified', rank: 4 },
    T: { color: color('modified'), badge: 'T', tooltip: 'Type Changed', rank: 4 },
    D: { color: color('deleted'), badge: 'D', tooltip: 'Deleted', rank: 5 },
    A: { color: color('added'), badge: 'A', tooltip: 'Added', rank: 3 },
    C: { color: color('added'), badge: 'A', tooltip: 'Copied', rank: 3 },
    R: { color: color('renamed'), badge: 'R', tooltip: 'Renamed', rank: 2 },
    '?': { color: color('untracked'), badge: 'U', tooltip: 'Untracked', rank: 1 },
};

function fileDecoration(file: StatusFile): Decoration | undefined {
    if (file.conflict) return CONFLICT;
    if (file.untracked) return LETTERS['?'];
    if (file.index === 'A' && file.worktree !== 'D') return LETTERS.A;
    return LETTERS[file.worktree] ?? LETTERS[file.index];
}

interface DecorationIndex {
    files: Map<string, Decoration>;
    folders: Map<string, Decoration>;
}

function indexStatus(repo: Repository, status: RepoStatus, out: DecorationIndex) {
    for (const file of status.files) {
        if (file.ignored) continue;
        const decoration = fileDecoration(file);
        if (!decoration) continue;
        const abs = absolutePath(repo, file.path);
        out.files.set(abs, decoration);
        for (let dir = dirname(abs); dir.length > repo.root.length; dir = dirname(dir)) {
            const current = out.folders.get(dir);
            if (current && current.rank >= decoration.rank) break;
            out.folders.set(dir, decoration);
        }
    }
}

/** Ignored paths of a repository, relative and `/`-separated. Folders end with a slash. */
const [ignored, setIgnored] = createSignal<Map<string, Set<string>>>(new Map());

async function loadIgnored(repo: Repository): Promise<void> {
    const result = await gitRaw(repo.root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
    if (result.code !== 0) return;
    const paths = new Set(result.stdout.split('\0').filter(Boolean));
    setIgnored((current) => new Map(current).set(repo.root, paths));
}

function isIgnored(path: string, isFolder: boolean): boolean {
    const repo = repositoryFor(path);
    const paths = repo ? ignored().get(repo.root) : undefined;
    if (!repo || !paths?.size) return false;
    let rel = relative(repo.root, path);
    if (!rel) return false;
    if (paths.has(isFolder ? `${rel}/` : rel)) return true;
    for (let slash = rel.lastIndexOf('/'); slash > 0; slash = rel.lastIndexOf('/')) {
        rel = rel.slice(0, slash);
        if (paths.has(`${rel}/`)) return true;
    }
    return false;
}

/** Colors and badges for the explorer from the git status of every repository. */
export function installDecorations(): void {
    const index = createRoot(() => {
        const loaders = new Map<string, () => void>();
        const seen = new WeakMap<Repository, RepoStatus>();
        createEffect(() => {
            if (!setting<boolean>('git.decorations.enabled')) return;
            for (const repo of repositories()) {
                const status = repo.status();
                if (!status || seen.get(repo) === status) continue;
                seen.set(repo, status);
                let load = loaders.get(repo.root);
                if (!load) {
                    load = debounce(() => void loadIgnored(repo), 1000);
                    loaders.set(repo.root, load);
                }
                load();
            }
        });
        return createMemo(() => {
            const out: DecorationIndex = { files: new Map(), folders: new Map() };
            for (const repo of repositories()) {
                const status = repo.status();
                if (status) indexStatus(repo, status, out);
            }
            return out;
        });
    });
    registerDecorationProvider((path, isFolder): FileDecoration | undefined => {
        if (!setting<boolean>('git.decorations.enabled')) return undefined;
        const decorations = index();
        const found = isFolder ? decorations.folders.get(path) : decorations.files.get(path);
        if (found) return isFolder ? { color: found.color, tooltip: `${found.tooltip} changes inside` } : { color: found.color, badge: found.badge, tooltip: found.tooltip, strike: found.badge === 'D' };
        if (isIgnored(path, isFolder)) return { color: color('ignored'), faded: true, tooltip: 'Ignored' };
        return undefined;
    });
}
