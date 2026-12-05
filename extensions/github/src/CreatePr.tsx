import { createSignal, For, onMount, Show } from 'solid-js';
import { branches, git, gitRaw } from '@ext/git/src/api';
import { repositories, type Repository, runGit } from '@ext/git/src/repository';
import { closeEditor } from '@/editor/editors';
import type { PageProps } from '@/editor/pages';
import { errorMessage } from '@/lib/format';
import { setting } from '@/lib/settings';
import { confirm } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { Button, ProgressBar } from '@/workbench/ui';
import { api, type PullRequest, type RepoRef, repoPath } from './api';
import { headOf } from './branch';
import { type CreatePullRequestOptions, openPullRequestPage } from './pages';
import { createLoader, refreshAll, requireRepo } from './state';
import { pageVisible } from './visibility';

interface FormDefaults {
    ref: RepoRef;
    repo: Repository;
    branch: string;
    base: string;
    baseBranches: string[];
    /** Prefilled title and description, which commit subjects do not replace. */
    title?: string;
    body?: string;
}

export interface CreatePullRequestBody {
    title: string;
    body: string;
    head: string;
    base: string;
    draft: boolean;
}

/** `feature/add-login_page` becomes `Feature add login page`. */
export function humanizeBranch(branch: string): string {
    const words = (branch.split('/').at(-1) ?? branch).replaceAll(/[-_]+/g, ' ').trim();
    return words ? words[0].toUpperCase() + words.slice(1) : branch;
}

/** Subjects of the commits on the branch that are not on the base branch, oldest first. */
async function commitSubjects(ref: RepoRef, base: string, branch: string): Promise<string[]> {
    const result = await gitRaw(ref.root, ['log', '--format=%s', '--reverse', '--max-count=250', `${ref.remote}/${base}..refs/heads/${branch}`]);
    return result.code === 0 ? result.stdout.split('\n').filter(Boolean) : [];
}

async function loadDefaults(root: string, options: CreatePullRequestOptions): Promise<FormDefaults> {
    const ref = await requireRepo(root);
    const repo = repositories().find((r) => r.root === ref.root);
    if (!repo) throw new Error('Open a folder with a git repository to create a pull request.');
    const branch = options.branch ?? repo.status()?.branch.head;
    if (!branch) throw new Error('Check out a branch before creating a pull request.');
    const [info, all] = await Promise.all([api<{ default_branch: string }>(repoPath(ref)), branches(ref.root)]);
    const prefix = `${ref.remote}/`;
    const remoteBranches = all.filter((b) => b.remote && b.name.startsWith(prefix)).map((b) => b.name.slice(prefix.length));
    const base = options.base && options.base !== branch ? options.base : info.default_branch;
    return { ref, repo, branch, base, baseBranches: [...new Set([base, info.default_branch, ...remoteBranches])], title: options.title, body: options.body };
}

async function localBranch(defaults: FormDefaults) {
    return (await branches(defaults.ref.root)).find((b) => !b.remote && b.name === defaults.branch);
}

/** Pushes the branch when it has no upstream or unpushed commits, following `githubPullRequests.pushBranch`. */
async function pushIfNeeded(defaults: FormDefaults): Promise<boolean> {
    const local = await localBranch(defaults);
    if (local?.upstream && !local.gone && local.ahead === 0) return true;
    const tracked = local?.upstream !== undefined && !local.gone;
    const what = tracked ? `${local.ahead} unpushed commit${local.ahead === 1 ? '' : 's'}` : 'no upstream branch';
    if (setting<string>('githubPullRequests.pushBranch') === 'prompt') {
        const ok = await confirm(`Branch ${defaults.branch} has ${what}. Push it to ${defaults.ref.remote}?`, undefined, 'Push');
        if (!ok) return tracked;
    }
    const pushed = await runGit(defaults.repo, 'Publishing branch', () => git(defaults.ref.root, ['push', '-u', defaults.ref.remote, defaults.branch]));
    return pushed !== undefined;
}

async function createPullRequest(defaults: FormDefaults, form: Omit<CreatePullRequestBody, 'head'>): Promise<PullRequest | undefined> {
    if (!(await pushIfNeeded(defaults))) return undefined;
    const upstream = (await localBranch(defaults))?.upstream;
    const head = await headOf({ ref: defaults.ref, branch: defaults.branch, upstream });
    const body: CreatePullRequestBody = { ...form, head: head.owner === defaults.ref.owner ? head.branch : `${head.owner}:${head.branch}` };
    return api<PullRequest>(`${repoPath(defaults.ref)}/pulls`, { method: 'POST', body });
}

/** Signals of the create form. Title and description follow the commits until the user edits them. */
function createFormState(defaults: FormDefaults, onCreated: (pr: PullRequest) => void) {
    const [base, setBase] = createSignal(defaults.base);
    const [title, setTitle] = createSignal(defaults.title ?? humanizeBranch(defaults.branch));
    const [body, setBody] = createSignal(defaults.body ?? '');
    const [draft, setDraft] = createSignal(false);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal<string>();
    const edited = { title: defaults.title !== undefined, body: defaults.body !== undefined };
    const fillFromCommits = async () => {
        const subjects = await commitSubjects(defaults.ref, base(), defaults.branch);
        if (!edited.title) setTitle(subjects.length === 1 ? subjects[0] : humanizeBranch(defaults.branch));
        if (!edited.body) setBody(subjects.length > 1 ? subjects.map((s) => `- ${s}`).join('\n') : '');
    };
    const submit = async () => {
        const problem = !title().trim() ? 'Enter a title.' : base() === defaults.branch ? 'The base branch must differ from the branch you are on.' : undefined;
        setError(problem);
        if (problem) return;
        setBusy(true);
        try {
            const pr = await createPullRequest(defaults, { title: title().trim(), body: body(), base: base(), draft: draft() });
            if (pr) onCreated(pr);
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    };
    return { base, setBase, title, setTitle, body, setBody, draft, setDraft, busy, error, edited, fillFromCommits, submit };
}

function BaseField(props: { value: string; branches: string[]; onChange: (value: string) => void }) {
    return (
        <label class="gh-field">
            <span>Base branch</span>
            <input class="input" list="gh-base-branches" value={props.value} onChange={(e) => props.onChange(e.currentTarget.value.trim())} />
            <datalist id="gh-base-branches">
                <For each={props.branches}>{(name) => <option value={name} />}</For>
            </datalist>
        </label>
    );
}

function Form(props: { defaults: FormDefaults; onCreated: (pr: PullRequest) => void }) {
    const form = createFormState(props.defaults, props.onCreated);
    onMount(() => void form.fillFromCommits());
    return (
        <form
            class="gh-form"
            onSubmit={(e) => {
                e.preventDefault();
                void form.submit();
            }}
        >
            <BaseField
                value={form.base()}
                branches={props.defaults.baseBranches}
                onChange={(value) => {
                    form.setBase(value);
                    void form.fillFromCommits();
                }}
            />
            <label class="gh-field">
                <span>Head branch</span>
                <input class="input" value={props.defaults.branch} disabled />
            </label>
            <label class="gh-field">
                <span>Title</span>
                <input
                    class="input"
                    value={form.title()}
                    onInput={(e) => {
                        form.edited.title = true;
                        form.setTitle(e.currentTarget.value);
                    }}
                />
            </label>
            <label class="gh-field">
                <span>Description</span>
                <textarea
                    class="textarea"
                    rows={12}
                    value={form.body()}
                    placeholder="Describe the change. Markdown is supported."
                    onInput={(e) => {
                        form.edited.body = true;
                        form.setBody(e.currentTarget.value);
                    }}
                />
            </label>
            <label class="gh-checkbox">
                <input type="checkbox" checked={form.draft()} onChange={(e) => form.setDraft(e.currentTarget.checked)} /> Create as draft
            </label>
            <Show when={form.error()}>{(message) => <p class="gh-error-text">{message()}</p>}</Show>
            <div class="gh-form-actions">
                <Button type="submit" icon="git-pull-request-create" disabled={form.busy()}>
                    {form.draft() ? 'Create Draft Pull Request' : 'Create Pull Request'}
                </Button>
            </div>
        </form>
    );
}

export function CreatePullRequestPage(props: PageProps) {
    const text = (key: string) => {
        const value = props.props[key];
        return typeof value === 'string' ? value : undefined;
    };
    const loader = createLoader(
        () => String(props.props.root),
        (root) => loadDefaults(root, { branch: text('branch'), base: text('base'), title: text('title'), body: text('body') }),
        undefined,
        () => pageVisible(props),
    );
    const defaults = loader.data;
    const error = loader.error;
    const created = (pr: PullRequest) => {
        const ref = defaults();
        notify.info(`Created pull request #${pr.number}.`);
        refreshAll();
        void closeEditor(props.groupId, props.inputId, true);
        if (ref) void openPullRequestPage(ref.ref.owner, ref.ref.repo, pr.number);
    };
    return (
        <div class="gh-page">
            <ProgressBar active={!defaults() && !error()} />
            <div class="gh-page-header">
                <h1 class="gh-title">Create Pull Request</h1>
                <Show when={defaults()}>
                    {(d) => (
                        <div class="gh-subtitle muted">
                            Into {d().ref.owner}/{d().ref.repo} from <code class="gh-branch">{d().branch}</code>
                        </div>
                    )}
                </Show>
            </div>
            <Show when={error()}>{(message) => <p class="gh-error-text gh-page-message">{message()}</p>}</Show>
            <Show when={defaults()} keyed>
                {(d) => <Form defaults={d} onCreated={created} />}
            </Show>
        </div>
    );
}
