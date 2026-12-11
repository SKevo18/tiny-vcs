import { branches, configGet, configSet, GitError, git, gitRaw, hasHead, remotes } from '@ext/git/src/api';
import { activeRepository } from '@ext/git/src/repository';
import { type Command, executeCommand, registerCommands } from '@/lib/commands';
import { setting } from '@/lib/settings';
import { showDialog } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { showInputBox, showQuickPick } from '@/workbench/quickinput';
import { conflictedFiles, runIn } from './git';
import { detectGitflow, FLOW_KINDS, type FlowKind, type FlowNames, resolveFlowNames } from './gitflowNames';

const FINISHABLE: FlowKind[] = ['feature', 'bugfix', 'release', 'hotfix'];

export interface FlowConfig extends FlowNames {
    /** The repository's git config has git-flow's branch names. */
    initialized: boolean;
    /** No git-flow config, but the branches follow the GitFlow model. */
    detected: boolean;
}

const title = (kind: FlowKind) => kind[0].toUpperCase() + kind.slice(1);
const validName = (value: string) => (!value.trim() ? 'Enter a name' : /[\s~^:?*[\\]|\.\.|@\{|\/$|\.lock$|^-/.test(value) ? 'Not a valid git ref name' : undefined);
const validPrefix = (value: string) => (/[\s~^:?*[\\]|\.\.|@\{|\.lock$|^-/.test(value) ? 'Not a valid branch name prefix' : undefined);

/** Names from the `gitflow.branch.*` and `gitflow.prefix.*` settings. */
function settingNames(): FlowNames {
    return {
        master: setting<string>('gitflow.branch.main') || 'main',
        develop: setting<string>('gitflow.branch.develop') || 'develop',
        prefixes: Object.fromEntries(FLOW_KINDS.map((kind) => [kind, setting<string>(`gitflow.prefix.${kind}`) ?? `${kind}/`])) as Record<FlowKind, string>,
        versionTag: setting<string>('gitflow.prefix.versiontag') ?? '',
    };
}

async function localBranches(root: string): Promise<string[]> {
    return (await branches(root)).filter((b) => !b.remote).map((b) => b.name);
}

/** GitFlow names from git config, falling back to the settings, and whether the branches already follow GitFlow. */
export async function readFlowConfig(root: string): Promise<FlowConfig> {
    const [master, main, develop, versionTag, ...prefixes] = await Promise.all([
        configGet(root, 'gitflow.branch.master'),
        configGet(root, 'gitflow.branch.main'),
        configGet(root, 'gitflow.branch.develop'),
        configGet(root, 'gitflow.prefix.versiontag'),
        ...FLOW_KINDS.map((kind) => configGet(root, `gitflow.prefix.${kind}`)),
    ]);
    const names = resolveFlowNames({ master, main, develop, versionTag, prefixes: Object.fromEntries(FLOW_KINDS.map((kind, i) => [kind, prefixes[i]])) }, settingNames());
    if ((master || main) && develop) return { ...names, initialized: true, detected: false };
    const detection = detectGitflow(await localBranches(root), names);
    return { ...names, master: detection.master, initialized: false, detected: detection.detected };
}

const refExists = async (root: string, ref: string) => (await gitRaw(root, ['rev-parse', '--verify', '--quiet', ref])).code === 0;

async function writeFlowConfig(root: string, names: FlowNames): Promise<void> {
    await configSet(root, 'gitflow.branch.master', names.master);
    await configSet(root, 'gitflow.branch.develop', names.develop);
    for (const kind of FLOW_KINDS) await configSet(root, `gitflow.prefix.${kind}`, names.prefixes[kind]);
    await configSet(root, 'gitflow.prefix.versiontag', names.versionTag);
}

/** Writes the names of a detected GitFlow setup to the repository's git config, like `git flow init -d`. */
export async function saveGitflowSettings(root: string): Promise<void> {
    const config = await readFlowConfig(root);
    await runIn(root, 'Saving GitFlow settings', () => writeFlowConfig(root, config));
}

/** Asks for every GitFlow name, starting from the current ones. Undefined when the user cancels. */
async function askFlowNames(config: FlowNames, guess: string): Promise<FlowNames | undefined> {
    const steps = 3 + FLOW_KINDS.length;
    const ask = (step: number, prompt: string, value: string, validate: (v: string) => string | undefined) => showInputBox({ title: `Initialize Git Flow (${step}/${steps})`, prompt, value, validate });
    const master = await ask(1, 'Branch for production releases', guess, validName);
    if (!master) return undefined;
    const develop = await ask(2, 'Branch for development of the next release', config.develop, (v) => (v === master ? 'Must differ from the production branch' : validName(v)));
    if (!develop) return undefined;
    const prefixes = { ...config.prefixes };
    for (const [i, kind] of FLOW_KINDS.entries()) {
        const prefix = await ask(3 + i, `Prefix of ${kind} branches`, prefixes[kind], (v) => (v.trim() ? validPrefix(v) : 'Enter a prefix'));
        if (prefix === undefined) return undefined;
        prefixes[kind] = prefix.trim();
    }
    const versionTag = await ask(steps, 'Prefix of version tags, like v. Leave empty for none.', config.versionTag, validPrefix);
    if (versionTag === undefined) return undefined;
    return { master, develop, prefixes, versionTag: versionTag.trim() };
}

export async function gitflowInit(root: string): Promise<void> {
    const config = await readFlowConfig(root);
    const local = await localBranches(root);
    const current = (await gitRaw(root, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim();
    const guess = config.initialized || config.detected ? config.master : (['main', 'master'].find((n) => local.includes(n)) ?? (current || config.master));
    const names = await askFlowNames(config, guess);
    if (!names) return;
    await runIn(root, 'Initializing git flow', async () => {
        if (!(await hasHead(root))) {
            await git(root, ['symbolic-ref', 'HEAD', `refs/heads/${names.master}`]);
            await git(root, ['commit', '--allow-empty', '-m', 'Initial commit']);
        } else if (!local.includes(names.master)) {
            await git(root, ['branch', names.master, 'HEAD']);
        }
        if (!(await refExists(root, `refs/heads/${names.develop}`))) await git(root, ['branch', names.develop, names.master]);
        await writeFlowConfig(root, names);
        if (current !== names.develop) await git(root, ['switch', names.develop]);
    });
}

/** The flow configuration, or undefined after offering to initialize a repository without GitFlow. */
async function requireFlow(root: string): Promise<FlowConfig | undefined> {
    const config = await readFlowConfig(root);
    if (config.initialized || config.detected) return config;
    notify.warn('Git flow is not initialized in this repository.', { actions: [{ label: 'Initialize', primary: true, run: () => gitflowInit(root) }] });
    return undefined;
}

export async function gitflowStart(root: string, kind: FlowKind): Promise<void> {
    const config = await requireFlow(root);
    if (!config) return;
    const versioned = kind === 'release' || kind === 'hotfix' || kind === 'support';
    const name = await showInputBox({ title: `Start ${title(kind)}`, prompt: versioned ? 'Version' : `${title(kind)} name`, placeholder: versioned ? '1.2.0' : 'my-change', validate: validName });
    if (!name) return;
    const prefix = config.prefixes[kind];
    if (kind === 'release' || kind === 'hotfix') {
        const active = (await localBranches(root)).find((b) => b.startsWith(prefix));
        if (active) {
            notify.warn(`There is already an active ${kind} branch ${active}. Finish it first.`);
            return;
        }
        if (await refExists(root, `refs/tags/${config.versionTag}${name}`)) {
            notify.warn(`Tag ${config.versionTag}${name} already exists.`);
            return;
        }
    }
    let base = kind === 'hotfix' ? config.master : config.develop;
    if (kind === 'support') {
        const picked = await showInputBox({ title: 'Start Support', prompt: 'Base tag or commit of the support branch', value: config.master });
        if (!picked) return;
        base = picked;
    }
    await runIn(root, `Starting ${kind} ${name}`, () => git(root, ['switch', '-c', `${prefix}${name}`, base]));
}

/** Picks the branch to finish. A given branch wins, then the checked out branch when it has this kind's prefix, then the user's choice. */
async function finishTarget(root: string, config: FlowConfig, kind: FlowKind, branch?: string): Promise<string | undefined> {
    if (branch) return branch;
    const prefix = config.prefixes[kind];
    const local = (await localBranches(root)).filter((b) => b.startsWith(prefix));
    const current = (await gitRaw(root, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim();
    if (local.includes(current)) return current;
    if (local.length === 0) {
        notify.info(`There are no active ${kind} branches.`);
        return undefined;
    }
    if (local.length === 1) return local[0];
    const picked = await showQuickPick({ placeholder: `${title(kind)} to finish`, items: local.map((b) => ({ label: b, icon: 'git-branch' })) });
    return picked?.label;
}

function reportConflict(args: string[], files: string[]): void {
    notify.error(`Git flow stopped because ${args.join(' ')} caused conflicts in ${files.length} file${files.length === 1 ? '' : 's'}. Resolve them, commit the merge and run Finish again.`, {
        actions: [{ label: 'Open Source Control', primary: true, run: () => executeCommand('workbench.view.scm') }],
    });
}

/** Runs git commands in order and stops at the first failure. Merge conflicts get their own notification. */
async function runSteps(root: string, label: string, steps: string[][]): Promise<boolean> {
    const done = await runIn(root, label, async () => {
        for (const args of steps) {
            const result = await gitRaw(root, args);
            if (result.code === 0) continue;
            const conflicts = await conflictedFiles(root);
            if (conflicts.length > 0) {
                reportConflict(['git', ...args], conflicts);
                return false;
            }
            throw new GitError(args, result.code, result.stderr || result.stdout);
        }
        return true;
    });
    return done === true;
}

async function finishSteps(root: string, config: FlowConfig, kind: FlowKind, branch: string, tag: string | undefined, tagMessage: string): Promise<string[][]> {
    if (kind === 'feature' || kind === 'bugfix') {
        return [
            ['switch', config.develop],
            ['merge', '--no-ff', '--no-edit', branch],
            ['branch', '-d', branch],
        ];
    }
    const release = kind === 'hotfix' ? (await localBranches(root)).find((b) => b.startsWith(config.prefixes.release)) : undefined;
    const backTarget = release ?? config.develop;
    const steps = [
        ['switch', config.master],
        ['merge', '--no-ff', '--no-edit', branch],
    ];
    if (tag && !(await refExists(root, `refs/tags/${tag}`))) steps.push(['tag', '-a', tag, '-m', tagMessage]);
    steps.push(['switch', backTarget], ['merge', '--no-ff', '--no-edit', tag ?? config.master], ['branch', '-d', branch]);
    return steps;
}

export async function gitflowFinish(root: string, kind: FlowKind, branch?: string): Promise<void> {
    const config = await requireFlow(root);
    if (!config) return;
    const target = await finishTarget(root, config, kind, branch);
    if (!target) return;
    const name = target.slice(config.prefixes[kind].length);
    const tagged = kind === 'release' || kind === 'hotfix';
    const tag = tagged ? `${config.versionTag}${name}` : undefined;
    const detail = tagged
        ? `Merges ${target} into ${config.master} and tags it ${tag}, merges the tag back into ${config.develop} and deletes the branch.`
        : `Merges ${target} into ${config.develop} with --no-ff and deletes the branch.`;
    const { button } = await showDialog({ message: `Finish ${kind} ${name}?`, detail, buttons: ['Finish'], cancel: 'Cancel' });
    if (button !== 'Finish') return;
    const tagMessage = tag ? await showInputBox({ title: `Finish ${title(kind)}`, prompt: `Message of tag ${tag}`, value: `${title(kind)} ${name}` }) : '';
    if (tagMessage === undefined) return;
    const steps = await finishSteps(root, config, kind, target, tag, tagMessage || `${title(kind)} ${name}`);
    if (!(await runSteps(root, `Finishing ${kind} ${name}`, steps))) return;
    notify.info(`Finished ${kind} ${name}.`);
    await offerPush(root, config, target, tag);
}

async function offerPush(root: string, config: FlowConfig, branch: string, tag: string | undefined): Promise<void> {
    const names = (await remotes(root)).map((r) => r.name);
    const remote = names.includes('origin') ? 'origin' : names[0];
    if (!remote) return;
    const refs = tag ? [config.develop, config.master, `refs/tags/${tag}`] : [config.develop];
    const { button } = await showDialog({ message: `Push ${refs.map((r) => r.replace('refs/tags/', '')).join(', ')} to ${remote}?`, buttons: ['Push'], cancel: 'Not Now', severity: 'info' });
    if (button !== 'Push') return;
    const steps = [['push', remote, ...refs]];
    if (await refExists(root, `refs/remotes/${remote}/${branch}`)) steps.push(['push', remote, '--delete', branch]);
    await runSteps(root, `Pushing to ${remote}`, steps);
}

export function registerGitflowCommands(): void {
    const commands: Command[] = [
        { id: 'gitflow.init', title: 'Initialize Git Flow', category: 'Git Flow', run: () => withRoot((root) => gitflowInit(root)) },
        { id: 'gitflow.saveSettings', title: 'Save GitFlow Settings', category: 'Git Flow', run: () => withRoot((root) => saveGitflowSettings(root)) },
        ...FLOW_KINDS.map((kind) => ({
            id: `gitflow.${kind}.start`,
            title: `Start ${title(kind)}`,
            category: 'Git Flow',
            run: () => withRoot((root) => gitflowStart(root, kind)),
        })),
        ...FINISHABLE.map((kind) => ({
            id: `gitflow.${kind}.finish`,
            title: `Finish ${title(kind)}`,
            category: 'Git Flow',
            run: (branch?: string) => withRoot((root) => gitflowFinish(root, kind, branch)),
        })),
    ];
    registerCommands(commands);
}

/** Runs a git flow task on the active repository. */
async function withRoot(task: (root: string) => Promise<void>): Promise<void> {
    const root = activeRepository()?.root;
    if (root) await task(root);
    else notify.warn('Open a folder with a git repository to use git flow.');
}
