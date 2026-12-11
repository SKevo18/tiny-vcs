import { activeCodeEditor, diffInput, openEditor, pageInput } from '@/editor/editors';
import { branches, git, gitRaw } from '@ext/git/src/api';
import { errorMessage, fromNow } from '@/lib/format';
import { basename } from '@/lib/paths';
import { notify } from '@/workbench/notifications';
import { type QuickPickItem, showQuickPick } from '@/workbench/quickinput';
import { type FileRef, openCommitFileDiff, shortSha, targetFile } from './shared';

/** A commit that touched a file, with the file's path at that commit and in its parent. */
export interface FileCommit {
    hash: string;
    parents: string[];
    author: string;
    email: string;
    time: number;
    subject: string;
    status: string;
    path: string;
    previousPath: string;
}

const RS = '\x1e';
const US = '\x1f';
const FORMAT = `--format=${RS}%H${US}%P${US}%aN${US}%aE${US}%at${US}%s`;

function parseHeader(header: string, rel: string): FileCommit {
    const [hash, parents, author, email, time, subject] = header.split(US);
    return { hash, parents: parents.split(' ').filter(Boolean), author, email, time: Number(time), subject, status: 'M', path: rel, previousPath: rel };
}

/** Parses `git log --name-status` records so renames keep the right path per commit. */
function parseNameStatus(out: string, rel: string): FileCommit[] {
    const commits: FileCommit[] = [];
    let path = rel;
    for (const record of out.split(RS).filter(Boolean)) {
        const [header, ...rest] = record.split('\n');
        const commit = parseHeader(header, path);
        const entry = rest.find((line) => line.includes('\t'));
        if (entry) {
            const [status, first, second] = entry.split('\t');
            commit.status = status[0];
            commit.path = second ?? first;
            commit.previousPath = second ? first : commit.path;
        }
        path = commit.previousPath;
        commits.push(commit);
    }
    return commits;
}

/** Commits touching a file, newest first, following renames. */
export async function fileCommits(ref: FileRef, limit = 200): Promise<FileCommit[]> {
    const out = await git(ref.repo.root, ['log', '--follow', '-M', `-n${limit}`, FORMAT, '--name-status', '--', ref.rel]);
    return parseNameStatus(out, ref.rel);
}

/** Parses `git log -L` records. The patch of each commit names the file paths. */
function parseLineLog(out: string, rel: string): FileCommit[] {
    return out
        .split(RS)
        .filter(Boolean)
        .map((record) => {
            const [header, ...rest] = record.split('\n');
            const commit = parseHeader(header, rel);
            const from = rest.find((line) => line.startsWith('--- '));
            const to = rest.find((line) => line.startsWith('+++ '));
            if (to?.startsWith('+++ b/')) commit.path = to.slice(6);
            if (from?.startsWith('--- a/')) commit.previousPath = from.slice(6);
            else if (from === '--- /dev/null') commit.status = 'A';
            return commit;
        });
}

export async function lineCommits(ref: FileRef, start: number, end: number): Promise<FileCommit[]> {
    const out = await git(ref.repo.root, ['log', `-L${start},${end}:${ref.rel}`, FORMAT, '-n200']);
    return parseLineLog(out, ref.rel);
}

/** Diff of a file at a commit against its first parent. */
export function openFileCommitDiff(ref: FileRef, commit: FileCommit): Promise<void> {
    const short = shortSha(commit.hash);
    if (commit.status === 'A' || commit.parents.length === 0) {
        return openEditor(
            diffInput(`${basename(commit.path)} (added in ${short})`, { type: 'empty', name: commit.path }, { type: 'git', repo: ref.repo.root, rev: commit.hash, path: commit.path }, { repo: ref.repo.root, path: ref.path }),
        );
    }
    if (commit.status === 'D') {
        return openEditor(
            diffInput(`${basename(commit.path)} (deleted in ${short})`, { type: 'git', repo: ref.repo.root, rev: `${commit.hash}^`, path: commit.previousPath }, { type: 'empty', name: commit.path }, { repo: ref.repo.root, path: ref.path }),
        );
    }
    return openCommitFileDiff(ref.repo.root, commit.hash, commit.path, commit.previousPath, ref.path);
}

interface CommitItem extends QuickPickItem {
    commit: FileCommit;
}

function commitItems(commits: FileCommit[]): CommitItem[] {
    return commits.map((commit) => ({
        label: commit.subject || '(no message)',
        description: `${commit.author}, ${fromNow(commit.time)}`,
        detail: `${shortSha(commit.hash)}${commit.path !== commit.previousPath ? `  renamed from ${commit.previousPath}` : ''}`,
        icon: 'git-commit',
        commit,
    }));
}

/** Picker of commits. Accepting one runs `open`. Returns the picked commit. */
async function pickCommit(title: string, load: Promise<FileCommit[]>, open?: (commit: FileCommit) => unknown): Promise<FileCommit | undefined> {
    let commits: FileCommit[];
    try {
        commits = await load;
    } catch (err) {
        notify.error(`Git: ${errorMessage(err)}`);
        return undefined;
    }
    if (commits.length === 0) {
        notify.info('No commits found for this file.');
        return undefined;
    }
    const picked = await showQuickPick<CommitItem>({ title, placeholder: 'Search commits by message', items: commitItems(commits), matchOnDescription: true });
    if (picked && open) await open(picked.commit);
    return picked?.commit;
}

function needFile(path?: string): FileRef | undefined {
    const ref = targetFile(typeof path === 'string' ? path : undefined);
    if (!ref) notify.info('Open a file in a git repository first.');
    return ref;
}

export async function showFileHistory(path?: string): Promise<void> {
    const ref = needFile(path);
    if (ref) await pickCommit(`File History: ${basename(ref.rel)}`, fileCommits(ref), (c) => openFileCommitDiff(ref, c));
}

export async function showLineHistory(): Promise<void> {
    const ref = needFile();
    const selection = activeCodeEditor()?.getSelection();
    if (!ref || !selection) return;
    const end = selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber ? selection.endLineNumber - 1 : selection.endLineNumber;
    const range = selection.startLineNumber === end ? `${end}` : `${selection.startLineNumber}-${end}`;
    await pickCommit(`Line History: ${basename(ref.rel)}:${range}`, lineCommits(ref, selection.startLineNumber, end), (c) => openFileCommitDiff(ref, c));
}

export function openRevision(ref: FileRef, rev: string, rel: string, label: string): Promise<void> {
    return openEditor(pageInput('gitlens-revision', `${basename(rel)} (${label})`, { repo: ref.repo.root, rev, path: rel }, 'file', `${ref.repo.root}:${rev}:${rel}`));
}

export async function openFileAtRevision(path?: string): Promise<void> {
    const ref = needFile(path);
    if (!ref) return;
    await pickCommit(`Open ${basename(ref.rel)} at Revision`, fileCommits(ref), (c) => openRevision(ref, c.hash, c.status === 'D' ? c.previousPath : c.path, shortSha(c.hash)));
}

export async function compareWithHead(path?: string): Promise<void> {
    const ref = needFile(path);
    if (!ref) return;
    await openEditor(diffInput(`${basename(ref.rel)} (HEAD vs Working Tree)`, { type: 'git', repo: ref.repo.root, rev: 'HEAD', path: ref.rel }, { type: 'file', path: ref.path }, { repo: ref.repo.root, path: ref.path }));
}

export async function compareWithBranch(path?: string): Promise<void> {
    const ref = needFile(path);
    if (!ref) return;
    const list = await branches(ref.repo.root);
    const picked = await showQuickPick({
        title: `Compare ${basename(ref.rel)} with Branch`,
        placeholder: 'Select a branch to compare with',
        items: list.map((b) => ({ label: b.name, description: b.current ? 'current' : b.remote ? 'remote' : undefined, detail: `${shortSha(b.hash)} ${b.subject}`, icon: b.remote ? 'cloud' : 'git-branch' })),
    });
    if (!picked) return;
    const exists = await gitRaw(ref.repo.root, ['cat-file', '-e', `${picked.label}:${ref.rel}`]);
    if (exists.code !== 0) notify.info(`${ref.rel} does not exist on ${picked.label}.`);
    await openEditor(diffInput(`${basename(ref.rel)} (${picked.label} vs Working Tree)`, { type: 'git', repo: ref.repo.root, rev: picked.label, path: ref.rel }, { type: 'file', path: ref.path }, { repo: ref.repo.root, path: ref.path }));
}
