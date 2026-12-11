import type { Accessor } from 'solid-js';
import { createTerminal, revealTerminal } from '@/contrib/terminal/state';
import { call } from '@/lib/rpc';
import { setting, updateSetting } from '@/lib/settings';
import { showDialog } from '@/workbench/dialog';
import { showInputBox } from '@/workbench/quickinput';
import type { AuthState } from './api';
import { session, signIn } from './state';

/** What the GitHub extension exports, so the `github` authentication provider of VS Code extensions uses Tiny VSC's sign-in. */
export interface GitHubAuthApi {
    /** The signed-in account, or why there is none. Reactive. */
    session: Accessor<AuthState | undefined>;
    /** The token Tiny VSC signs in with. It is kept in memory only. `refresh` reads it again, for a new `gh auth login`. */
    token(refresh: boolean): Promise<string | undefined>;
    /** Checks the token again and updates every GitHub view. */
    signIn(refresh: boolean): Promise<AuthState>;
    /** Asks the user to sign in, with the GitHub CLI or a token. Resolves the new state, signed in or not. */
    promptSignIn(reason: string, detail?: string): Promise<AuthState>;
}

async function token(refresh: boolean): Promise<string | undefined> {
    const result = await call<{ token: string } | null>('github.token', { token: setting<string>('github.token') || undefined, refresh });
    return result?.token;
}

async function signInWithCli(): Promise<AuthState> {
    const terminal = createTerminal({ name: 'GitHub Sign In', command: 'gh auth login --web --git-protocol https' });
    revealTerminal(terminal);
    const result = await showDialog({
        message: 'Finish signing in to GitHub in the terminal.',
        detail: 'The GitHub CLI opens your browser. Come back here once it reports that you are logged in.',
        buttons: ['Continue'],
        cancel: 'Cancel',
    });
    return result.button === 'Continue' ? signIn(true) : (session() ?? { authenticated: false });
}

async function signInWithToken(): Promise<AuthState> {
    const value = await showInputBox({ title: 'Sign in to GitHub', prompt: 'A personal access token with the repo, read:org and workflow scopes. Tiny VSC saves it as the github.token setting.', password: true });
    if (!value?.trim()) return session() ?? { authenticated: false };
    const state = await call<AuthState>('github.auth', { token: value.trim(), refresh: true });
    if (state.authenticated) await updateSetting('github.token', value.trim());
    return signIn(true);
}

const CLI = 'Sign In with GitHub CLI';
const TOKEN = 'Use a Token';

async function promptSignIn(reason: string, detail?: string): Promise<AuthState> {
    const result = await showDialog({ message: reason, detail: detail ?? 'Tiny VSC signs in to GitHub through the GitHub CLI or a personal access token.', buttons: [CLI, TOKEN], cancel: 'Cancel' });
    if (result.button === CLI) return signInWithCli();
    if (result.button === TOKEN) return signInWithToken();
    return session() ?? { authenticated: false };
}

export const githubAuthApi: GitHubAuthApi = { session, token, signIn, promptSignIn };
