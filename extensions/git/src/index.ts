import { type Accessor, createEffect, createRoot, on } from 'solid-js';
import { appendOutput, showOutput } from '@/contrib/output';
import { registerCommands } from '@/lib/commands';
import { setting } from '@/lib/settings';
import { registerSettings } from '@/lib/settings-schema';
import { workspaceRoot } from '@/workspace';
import { type ExecOptions, type ExecResult, type GitCommandEvent, gitRaw, onGitCommand } from './api';
import { activeRepository, closeRepository, discoverRepositories, installRepositoryWatchers, type Repository, repositories, repositoryFor, scanRepositories } from './repository';

/** What the git extension exports, for window code that must not import extension modules, like the `vscode.git` API shim. */
export interface GitExtensionApi {
    repositories: Accessor<Repository[]>;
    enabled(): boolean;
    /** Runs git in a repository, logged to the Git output like Tiny VSC's own commands. */
    exec(repo: string, args: string[], options?: ExecOptions): Promise<ExecResult>;
    /** Opens the repository at or above `path` and returns its root. */
    openRepository(path: string): Promise<string | undefined>;
}

const GIT_CHANNEL = 'Git';

function timestamp(): string {
    const now = new Date();
    const pad = (n: number, width = 2) => String(n).padStart(width, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
}

/** One Git output line per command, like VS Code's Git log, with stderr below failures. */
export function formatGitCommand(event: GitCommandEvent, time = timestamp()): string {
    const failed = event.code !== 0;
    const head = `${time} [${failed ? 'error' : 'info'}] > git ${event.args.join(' ')} [${Math.round(event.durationMs)}ms]${failed ? ` (exit code ${event.code})` : ''} in ${event.repo}`;
    const stderr = failed ? event.stderr.trim() : '';
    return stderr ? `${head}\n${stderr}` : head;
}

function registerGitSettings(): void {
    registerSettings({
        'git.branchProtection': { type: 'array', default: [], description: 'Protected branches, as names or globs. Committing on them asks first, see `git.branchProtectionPrompt`.' },
        'git.branchProtectionPrompt': {
            type: 'string',
            default: 'alwaysPrompt',
            description: 'What committing on a protected branch does.',
            enum: ['alwaysCommit', 'alwaysCommitToNewBranch', 'alwaysPrompt'],
        },
    });
}

/** Resolves a command argument to a repository root. A Source Control row passes its root, the palette nothing. */
function repositoryArgument(arg: unknown): string | undefined {
    if (typeof arg === 'string' && repositories().some((r) => r.root === arg)) return arg;
    return activeRepository()?.root;
}

function registerGitCommands(): void {
    registerCommands([
        { id: 'git.showOutput', title: 'Show Git Output', category: 'Git', icon: 'output', run: () => showOutput(GIT_CHANNEL) },
        {
            id: 'git.close',
            title: 'Close Repository',
            category: 'Git',
            icon: 'close',
            run: (arg?: unknown) => {
                const root = repositoryArgument(arg);
                return root ? closeRepository(root) : undefined;
            },
        },
        { id: 'git.scanRepositories', title: 'Scan for Repositories', category: 'Git', icon: 'search', run: () => scanRepositories() },
    ]);
}

/** Watches the workspace for repositories. Other git extensions read them through `repository.ts`. */
export function activate(): GitExtensionApi {
    registerGitSettings();
    registerGitCommands();
    onGitCommand((event) => appendOutput(GIT_CHANNEL, formatGitCommand(event)));
    installRepositoryWatchers();
    createRoot(() => {
        createEffect(
            on(workspaceRoot, (root) => {
                if (root) void discoverRepositories();
            }),
        );
    });
    return {
        repositories,
        enabled: () => setting<boolean>('git.enabled'),
        exec: gitRaw,
        openRepository: async (path) => {
            await scanRepositories();
            return repositoryFor(path)?.root;
        },
    };
}
