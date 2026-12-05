import type { GitHubAuthApi } from '@ext/github/src/auth';
import { createEffect, createRoot, on } from 'solid-js';
import { loadState, saveState } from '../../../lib/storage';
import { showDialog } from '../../../workbench/dialog';
import { getExtensionExports } from '../../registry';
import type { AuthenticationSession, AuthenticationSessionAccount, SessionOptionsDto } from '../runtime/authentication';
import { fireActivationEvent } from './activation';
import type { HostConnection } from './connection';
import { liveConnections } from './hosts';

interface ExtensionProvider {
    label: string;
    connection: HostConnection;
}

interface Request {
    providerId: string;
    scopes: string[];
    options: SessionOptionsDto;
    extensionId: string;
    extensionName: string;
}

const GITHUB = 'github';
const providers = new Map<string, ExtensionProvider>();
const allowedCache = new Map<string, Set<string>>();

const allowedKey = (providerId: string) => `authentication.allowed.${providerId}`;

async function allowedExtensions(providerId: string): Promise<Set<string>> {
    let allowed = allowedCache.get(providerId);
    if (!allowed) {
        allowed = new Set(await loadState<string[]>(allowedKey(providerId), []));
        allowedCache.set(providerId, allowed);
    }
    return allowed;
}

async function allow(providerId: string, extensionId: string): Promise<void> {
    const allowed = await allowedExtensions(providerId);
    allowed.add(extensionId);
    saveState(allowedKey(providerId), [...allowed]);
}

/** Asks once per extension and provider, like VS Code's "The extension wants to sign in using GitHub". */
async function consent(request: Request, label: string, account: string): Promise<boolean> {
    if ((await allowedExtensions(request.providerId)).has(request.extensionId) && !request.options.clearSessionPreference) return true;
    const result = await showDialog({
        message: `The extension '${request.extensionName}' wants to sign in using ${label}.`,
        detail: request.options.detail ?? `It gets access to your ${label} account ${account}.`,
        buttons: ['Allow'],
        cancel: 'Cancel',
    });
    if (result.button !== 'Allow') return false;
    await allow(request.providerId, request.extensionId);
    return true;
}

const notConsented = () => new Error('User did not consent to login.');

function githubApi(): GitHubAuthApi {
    const api = getExtensionExports<GitHubAuthApi>('tiny-vsc.github');
    if (!api) throw new Error("The 'github' authentication provider needs Tiny VSC's built-in GitHub extension, which is disabled.");
    return api;
}

async function githubSession(scopes: string[], refresh: boolean): Promise<AuthenticationSession | undefined> {
    const api = githubApi();
    const state = await api.signIn(refresh);
    if (!state.authenticated) return undefined;
    const accessToken = await api.token(false);
    if (!accessToken) return undefined;
    const login = state.login ?? 'github';
    return { id: `github-${login}`, accessToken, account: { id: login, label: login }, scopes };
}

/** The built-in `github` provider, backed by Tiny VSC's GitHub sign-in (`gh auth token` or `github.token`). */
async function getGitHubSession(request: Request): Promise<AuthenticationSession | null> {
    const { options } = request;
    const interactive = !options.silent && (options.createIfNone || options.forceNewSession);
    let session = await githubSession(request.scopes, options.forceNewSession);
    if (!interactive) return session && (await allowedExtensions(GITHUB)).has(request.extensionId) ? session : null;
    if (!session || options.forceNewSession) {
        const reason = session ? `The extension '${request.extensionName}' wants you to sign in to GitHub again.` : `The extension '${request.extensionName}' wants to sign in using GitHub.`;
        const state = await githubApi().promptSignIn(reason, options.detail);
        if (!state.authenticated) throw notConsented();
        session = await githubSession(request.scopes, false);
        if (!session) throw notConsented();
        await allow(GITHUB, request.extensionId);
        return session;
    }
    if (!(await consent(request, 'GitHub', session.account.label))) throw notConsented();
    return session;
}

/** A provider an extension registered. The window asks the host that registered it. */
async function getProviderSession(provider: ExtensionProvider, request: Request): Promise<AuthenticationSession | null> {
    const { options } = request;
    const rpc = provider.connection.rpc;
    const interactive = !options.silent && (options.createIfNone || options.forceNewSession);
    const sessions = await rpc.request<AuthenticationSession[]>('$authProviderGetSessions', request.providerId, request.scopes, options.account);
    const existing = sessions.find((s) => !options.account || s.account.id === options.account.id);
    if (!interactive) return existing && (await allowedExtensions(request.providerId)).has(request.extensionId) ? existing : null;
    if (existing && !options.forceNewSession) {
        if (!(await consent(request, provider.label, existing.account.label))) throw notConsented();
        return existing;
    }
    if (!(await consent({ ...request, options: { ...options, clearSessionPreference: true } }, provider.label, 'once you sign in'))) throw notConsented();
    return rpc.request<AuthenticationSession>('$authProviderCreateSession', request.providerId, request.scopes, options.account);
}

async function getSession(request: Request): Promise<AuthenticationSession | null> {
    if (request.providerId === GITHUB) return getGitHubSession(request);
    if (!providers.has(request.providerId)) await fireActivationEvent(`onAuthenticationRequest:${request.providerId}`);
    const provider = providers.get(request.providerId);
    if (provider) return getProviderSession(provider, request);
    const { options } = request;
    if (options.silent || (!options.createIfNone && !options.forceNewSession)) return null;
    throw new Error(`Tiny VSC cannot sign in to '${request.providerId}'. It offers GitHub sign-in and the providers extensions register.`);
}

async function getAccounts(providerId: string): Promise<AuthenticationSessionAccount[]> {
    if (providerId === GITHUB) {
        const state = await githubApi().signIn(false);
        return state.authenticated && state.login ? [{ id: state.login, label: state.login }] : [];
    }
    const provider = providers.get(providerId);
    if (!provider) return [];
    const sessions = await provider.connection.rpc.request<AuthenticationSession[]>('$authProviderGetSessions', providerId, null);
    return [...new Map(sessions.map((s) => [s.account.id, s.account])).values()];
}

function broadcast(providerId: string, label: string): void {
    for (const connection of liveConnections()) connection.rpc.notify('$authSessionsChanged', providerId, label);
}

let watching = false;

/** Tells extensions when Tiny VSC's GitHub account changes, through `onDidChangeSessions`. */
function watchGitHub(): void {
    if (watching) return;
    const api = getExtensionExports<GitHubAuthApi>('tiny-vsc.github');
    if (!api) return;
    watching = true;
    createRoot(() => {
        createEffect(
            on(
                () => {
                    const state = api.session();
                    return state?.authenticated ? (state.login ?? '') : undefined;
                },
                () => broadcast(GITHUB, 'GitHub'),
                { defer: true },
            ),
        );
    });
}

export function installAuthentication(connection: HostConnection): void {
    watchGitHub();
    connection.rpc.handle('$authGetSession', (providerId: string, scopes: string[], options: SessionOptionsDto, extensionId: string, extensionName: string) =>
        getSession({ providerId, scopes, options, extensionId, extensionName }),
    );
    connection.rpc.handle('$authGetAccounts', getAccounts);
    connection.rpc.handle('$authRegisterProvider', (id: string, label: string) => {
        providers.set(id, { label, connection });
        broadcast(id, label);
    });
    connection.rpc.handle('$authUnregisterProvider', (id: string) => {
        if (providers.get(id)?.connection === connection) providers.delete(id);
    });
    connection.rpc.handle('$authProviderChanged', (id: string) => broadcast(id, providers.get(id)?.label ?? id));
    connection.onDispose(() => {
        for (const [id, provider] of providers) if (provider.connection === connection) providers.delete(id);
    });
}
