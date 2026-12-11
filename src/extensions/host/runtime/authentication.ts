import { Disposable, EventEmitter, type Event } from './events';
import { rpc } from './host';

export interface AuthenticationSessionAccount {
    id: string;
    label: string;
}

export interface AuthenticationSession {
    id: string;
    accessToken: string;
    idToken?: string;
    account: AuthenticationSessionAccount;
    scopes: readonly string[];
}

/** `getSession` options in the form the window takes. Objects VS Code accepts in place of `true` become `true` plus their detail. */
export interface SessionOptionsDto {
    createIfNone: boolean;
    silent: boolean;
    forceNewSession: boolean;
    detail?: string;
    clearSessionPreference: boolean;
    account?: AuthenticationSessionAccount;
}

interface GetSessionOptions {
    createIfNone?: boolean | { detail?: string };
    silent?: boolean;
    forceNewSession?: boolean | { detail?: string };
    clearSessionPreference?: boolean;
    account?: AuthenticationSessionAccount;
}

interface AuthenticationProvider {
    onDidChangeSessions: Event<unknown>;
    getSessions(scopes: readonly string[] | undefined, options?: { account?: AuthenticationSessionAccount }): Thenable<readonly AuthenticationSession[]>;
    createSession(scopes: readonly string[], options?: { account?: AuthenticationSessionAccount }): Thenable<AuthenticationSession>;
    removeSession(sessionId: string): Thenable<void>;
}

interface Thenable<T> {
    then<R>(onfulfilled?: (value: T) => R | Thenable<R>, onrejected?: (reason: unknown) => R | Thenable<R>): Thenable<R>;
}

const providers = new Map<string, AuthenticationProvider>();
const sessionsChanged = new EventEmitter<{ provider: { id: string; label: string } }>();
let installed = false;

/** A session as plain JSON, so it crosses to the window and back. */
function plain(session: AuthenticationSession): AuthenticationSession {
    return { id: session.id, accessToken: session.accessToken, idToken: session.idToken, account: { id: session.account.id, label: session.account.label }, scopes: [...session.scopes] };
}

function provider(id: string): AuthenticationProvider {
    const found = providers.get(id);
    if (!found) throw new Error(`No authentication provider '${id}' is registered in this extension host.`);
    return found;
}

/** Answers the window, which asks the host that registered a provider for its sessions. */
function install(): void {
    if (installed) return;
    installed = true;
    const host = rpc();
    host.handle('$authSessionsChanged', (id: string, label: string) => sessionsChanged.fire({ provider: { id, label } }));
    host.handle('$authProviderGetSessions', async (id: string, scopes: string[] | null, account?: AuthenticationSessionAccount) =>
        (await provider(id).getSessions(scopes ?? undefined, { account })).map(plain),
    );
    host.handle('$authProviderCreateSession', async (id: string, scopes: string[], account?: AuthenticationSessionAccount) => plain(await provider(id).createSession(scopes, { account })));
    host.handle('$authProviderRemoveSession', (id: string, sessionId: string) => provider(id).removeSession(sessionId));
}

function detail(option: boolean | { detail?: string } | undefined): string | undefined {
    return typeof option === 'object' ? option.detail : undefined;
}

function toOptions(options: GetSessionOptions): SessionOptionsDto {
    return {
        createIfNone: Boolean(options.createIfNone),
        silent: options.silent === true,
        forceNewSession: Boolean(options.forceNewSession),
        detail: detail(options.forceNewSession) ?? detail(options.createIfNone),
        clearSessionPreference: options.clearSessionPreference === true,
        account: options.account && { id: options.account.id, label: options.account.label },
    };
}

/** VS Code also takes a WWW-Authenticate challenge in place of scopes. Tiny VSC's providers only know scopes. */
function scopesOf(scopes: readonly string[] | { scopes?: readonly string[] } | undefined): string[] {
    if (Array.isArray(scopes)) return [...scopes];
    return [...((scopes as { scopes?: readonly string[] } | undefined)?.scopes ?? [])];
}

/** `vscode.authentication` for one extension. Sessions come from the window, which owns the built-in GitHub provider and routes the others. */
export function createAuthenticationApi(extensionId: string, extensionName: string | undefined) {
    install();
    return {
        getSession: async (providerId: string, scopes: readonly string[] | { scopes?: readonly string[] }, options: GetSessionOptions = {}) => {
            const session = await rpc().request<AuthenticationSession | null>('$authGetSession', providerId, scopesOf(scopes), toOptions(options), extensionId, extensionName ?? extensionId);
            return session ?? undefined;
        },
        getAccounts: (providerId: string) => rpc().request<AuthenticationSessionAccount[]>('$authGetAccounts', providerId),
        onDidChangeSessions: sessionsChanged.event,
        registerAuthenticationProvider: (id: string, label: string, registered: AuthenticationProvider) => {
            if (providers.has(id)) throw new Error(`An authentication provider with id '${id}' is already registered.`);
            providers.set(id, registered);
            rpc().notify('$authRegisterProvider', id, label);
            const listener = registered.onDidChangeSessions(() => rpc().notify('$authProviderChanged', id));
            return new Disposable(() => {
                listener.dispose();
                if (providers.get(id) !== registered) return;
                providers.delete(id);
                rpc().notify('$authUnregisterProvider', id);
            });
        },
    };
}
