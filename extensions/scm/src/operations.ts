import { getDocument } from '@/editor/documents';
import { activeInput, diffInput, type DiffSide, type EditorInput, inputPath, openEditor, openFile } from '@/editor/editors';
import { git, hasHead } from '@ext/git/src/api';
import { activeRepository, type Repository, repositoryFor, runGit } from '@ext/git/src/repository';
import { basename, dirname, join, relative } from '@/lib/paths';
import { call } from '@/lib/rpc';
import { showDialog } from '@/workbench/dialog';
import { showSidebarView } from '@/workbench/layout';
import { notify } from '@/workbench/notifications';
import { setFocused, setSelection } from '@/views/explorer/actions';
import { revealPath } from '@/views/explorer/model';
import { workspaceRoot } from '@/workspace';
import { type Resource, resourceGroups } from './model';

/** The repository a command acts on. Tells the user when there is none. */
export function targetRepository(): Repository | undefined {
    const repo = activeRepository();
    if (!repo) notify.info('There are no available repositories.');
    return repo;
}

/** Runs git with paths fed on stdin, so long selections never hit the command line limit. */
function gitPaths(repo: string, args: string[], paths: string[]): Promise<string> {
    return git(repo, ['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { stdin: paths.join('\0') });
}

export async function stagePaths(repo: Repository, paths: string[]): Promise<void> {
    if (paths.length) await gitPaths(repo.root, ['add', '-A'], paths);
}

export async function unstagePaths(repo: Repository, paths: string[]): Promise<void> {
    if (!paths.length) return;
    if (await hasHead(repo.root)) await gitPaths(repo.root, ['restore', '--staged'], paths);
    else await gitPaths(repo.root, ['rm', '--cached', '-r', '--quiet'], paths);
}

function hasConflictMarkers(text: string): boolean {
    return /^<{7}( |$)/m.test(text) && /^>{7}( |$)/m.test(text);
}

async function confirmConflictStage(resources: Resource[]): Promise<boolean> {
    const unresolved: Resource[] = [];
    for (const resource of resources.filter((r) => r.group === 'merge' && !r.deleted)) {
        const doc = getDocument(resource.abs);
        const text = doc ? doc.model.getValue() : (await call<{ content: string }>('fs.readFile', { path: resource.abs })).content;
        if (hasConflictMarkers(text)) unresolved.push(resource);
    }
    if (!unresolved.length) return true;
    const message =
        unresolved.length === 1
            ? `Are you sure you want to stage ${basename(unresolved[0].path)} with merge conflicts?`
            : `Are you sure you want to stage ${unresolved.length} files with merge conflicts?`;
    const result = await showDialog({ message, severity: 'warning', buttons: ['Yes'], cancel: 'Cancel' });
    return result.button === 'Yes';
}

export async function stageResources(resources: Resource[]): Promise<void> {
    const repo = resources[0]?.repo;
    if (!repo || !(await confirmConflictStage(resources))) return;
    await runGit(repo, 'Staging', () => stagePaths(repo, resources.map((r) => r.path)));
}

export async function unstageResources(resources: Resource[]): Promise<void> {
    const repo = resources[0]?.repo;
    if (!repo) return;
    const paths = resources.flatMap((r) => (r.origPath ? [r.path, r.origPath] : [r.path]));
    await runGit(repo, 'Unstaging', () => unstagePaths(repo, paths));
}

function discardPrompt(tracked: Resource[], untracked: Resource[]): { message: string; detail?: string; button: string } {
    if (untracked.length && !tracked.length) {
        return untracked.length === 1
            ? { message: `Are you sure you want to delete '${basename(untracked[0].path)}'?`, detail: 'The file will be moved to the Trash.', button: 'Delete File' }
            : { message: `Are you sure you want to delete ${untracked.length} untracked files?`, detail: 'The files will be moved to the Trash.', button: `Delete ${untracked.length} Files` };
    }
    const total = tracked.length + untracked.length;
    const detail = untracked.length ? `${untracked.length} untracked ${untracked.length === 1 ? 'file' : 'files'} will be moved to the Trash.` : 'This action is irreversible.';
    return total === 1
        ? { message: `Are you sure you want to discard changes in '${basename(tracked[0].path)}'?`, detail, button: 'Discard File' }
        : { message: `Are you sure you want to discard changes in ${total} files?`, detail, button: `Discard ${total} Files` };
}

/** Restores tracked files from the index and moves untracked ones to the trash, after asking. */
export async function discardResources(resources: Resource[], confirmFirst = true): Promise<boolean> {
    const repo = resources[0]?.repo;
    const changes = resources.filter((r) => r.group === 'workingTree' || r.group === 'untracked');
    if (!repo || !changes.length) return false;
    const untracked = changes.filter((r) => r.untracked);
    const tracked = changes.filter((r) => !r.untracked);
    if (confirmFirst) {
        const prompt = discardPrompt(tracked, untracked);
        const result = await showDialog({ message: prompt.message, detail: prompt.detail, severity: 'warning', buttons: [prompt.button], cancel: 'Cancel' });
        if (result.button !== prompt.button) return false;
    }
    const done = await runGit(repo, 'Discarding', async () => {
        if (tracked.length) await gitPaths(repo.root, ['restore', '--worktree'], tracked.map((r) => r.path));
        for (const resource of untracked) await call('fs.delete', { path: resource.abs, useTrash: true });
        return true;
    });
    return done === true;
}

/** Discards a whole group of changes, offering to keep untracked files. */
export async function discardAll(changes: Resource[]): Promise<void> {
    if (!changes.length) {
        notify.info('There are no changes to discard.');
        return;
    }
    const untracked = changes.filter((r) => r.untracked);
    const tracked = changes.filter((r) => !r.untracked);
    if (!untracked.length || !tracked.length) {
        await discardResources(changes);
        return;
    }
    const all = `Discard All ${changes.length} Files`;
    const trackedOnly = `Discard ${tracked.length} Tracked ${tracked.length === 1 ? 'File' : 'Files'}`;
    const result = await showDialog({
        message: `There are ${untracked.length} untracked files which will be moved to the Trash if discarded.`,
        detail: `Do you want to discard all changes in ${changes.length} files, or only the ${tracked.length} tracked ones?`,
        severity: 'warning',
        buttons: [all, trackedOnly],
        cancel: 'Cancel',
    });
    if (result.button === all) await discardResources(changes, false);
    else if (result.button === trackedOnly) await discardResources(tracked, false);
}

function gitSide(resource: Resource, rev: string, path = resource.path): DiffSide {
    return { type: 'git', repo: resource.repo.root, rev, path };
}

/** The diff editor input VS Code opens for a change, or undefined when the plain file opens instead. */
export function changeInput(resource: Resource): EditorInput | undefined {
    const name = basename(resource.path);
    const extra = { repo: resource.repo.root, path: resource.abs, description: dirname(resource.path) === '.' ? undefined : dirname(resource.path) };
    if (resource.group === 'merge' || resource.untracked) return undefined;
    if (resource.group === 'index') {
        if (resource.deleted) return diffInput(`${name} (Deleted)`, gitSide(resource, 'HEAD'), { type: 'empty', name }, extra);
        return diffInput(`${name} (Index)`, gitSide(resource, 'HEAD', resource.origPath ?? resource.path), gitSide(resource, ''), extra);
    }
    if (resource.deleted) return diffInput(`${name} (Deleted)`, gitSide(resource, ''), { type: 'empty', name }, extra);
    return diffInput(`${name} (Working Tree)`, gitSide(resource, ''), { type: 'file', path: resource.abs }, extra);
}

export async function openChange(resource: Resource, options: { preview?: boolean; preserveFocus?: boolean; sideBySide?: boolean } = {}): Promise<void> {
    const input = changeInput(resource);
    if (input) await openEditor(input, options);
    else if (!resource.deleted) await openFile(resource.abs, options);
}

export async function openResourceFile(resource: Resource, options: { preview?: boolean; preserveFocus?: boolean } = {}): Promise<void> {
    if (resource.deleted) {
        notify.info(`${basename(resource.path)} was deleted.`);
        return;
    }
    await openFile(resource.abs, options);
}

export async function revealInExplorer(path: string): Promise<void> {
    const root = workspaceRoot();
    if (!root) return;
    showSidebarView('explorer');
    await revealPath(root, path);
    setFocused(path);
    setSelection([path]);
    queueMicrotask(() => document.querySelector('.file-tree .tree-row.focused')?.scrollIntoView({ block: 'nearest' }));
}

/** Appends paths to the `.gitignore` at the repository root. */
export async function addToGitignore(repo: Repository, paths: string[]): Promise<void> {
    const file = join(repo.root, '.gitignore');
    const existing = await call<{ size: number } | null>('fs.stat', { path: file });
    const content = existing ? (await call<{ content: string }>('fs.readFile', { path: file })).content : '';
    const lines = paths.map((p) => `/${p}`).filter((line) => !content.split(/\r?\n/).includes(line));
    if (!lines.length) return;
    const separator = content && !content.endsWith('\n') ? '\n' : '';
    await runGit(repo, 'Updating .gitignore', () => call('fs.writeFile', { path: file, content: `${content}${separator}${lines.join('\n')}\n` }));
}

/** Absolute paths from a command argument, or the file of the active editor. */
export function argumentPaths(arg: unknown): string[] {
    if (typeof arg === 'string') return [arg];
    if (Array.isArray(arg)) return arg.filter((a): a is string => typeof a === 'string');
    const input = activeInput();
    const path = input ? inputPath(input) : undefined;
    return path ? [path] : [];
}

/** Resources of every group that match the given absolute paths, from their repository's status. */
export function resourcesFor(paths: string[]): Resource[] {
    const out: Resource[] = [];
    for (const path of paths) {
        const repo = repositoryFor(path);
        if (!repo) continue;
        const rel = relative(repo.root, path) ?? '';
        for (const group of resourceGroups(repo)()) {
            out.push(...group.resources.filter((r) => rel === '' || r.path === rel || r.path.startsWith(`${rel}/`)));
        }
    }
    return out;
}
