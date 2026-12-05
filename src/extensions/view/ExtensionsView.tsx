import { createMemo, createResource, createSignal, For, type JSX, Match, Show, Switch } from 'solid-js';
import { openEditor, pageInput } from '../../editor/editors';
import { executeCommand } from '../../lib/commands';
import { errorMessage, formatNumber } from '../../lib/format';
import { call } from '../../lib/rpc';
import { confirm } from '../../workbench/dialog';
import { notify } from '../../workbench/notifications';
import { Button, Codicon, EmptyState, ProgressBar, ViewSection } from '../../workbench/ui';
import { compatibility, type Deprecation, type OpenVsxExtension, uninstallExtension } from '../management';
import { type ExtensionDescription, type ExtensionState, extensionError, extensionState, extensions, extensionsNeedReload, extensionsNeedRestart, getExtension, setExtensionEnabled } from '../registry';
import { extensionIcon, installing, installOpenVsx, marketplace, query, updateQuery } from './model';
import { extensionHealth, updateExtension } from './updates';

const COMPATIBILITY = {
    declarative: { label: 'Declarative', tooltip: 'Contributes only data such as languages, grammars, themes, snippets and settings' },
    web: { label: 'Web', tooltip: 'Runs in the web extension host' },
    node: { label: 'Node', tooltip: 'Needs the Node extension host, which runs on the system Node.js when available' },
} as const;

export const STATE_LABELS: Record<ExtensionState, string> = {
    active: 'Active',
    enabled: 'Enabled',
    disabled: 'Disabled',
    dependencyDisabled: 'Dependency disabled',
    missingDependency: 'Missing dependency',
    failed: 'Failed',
    restartRequired: 'Restart to apply',
};

export type ExtensionPageTab = 'details' | 'contributions' | 'changelog' | 'dependencies';

const [tabRequest, setTabRequest] = createSignal<{ id: string; tab: ExtensionPageTab }>();

/** The tab the page of extension `id` was asked to show, once. Reactive, so an open page switches tabs. */
export function takeTabRequest(id: string): ExtensionPageTab | undefined {
    const request = tabRequest();
    if (request?.id !== id) return undefined;
    setTabRequest(undefined);
    return request.tab;
}

export function openExtensionPage(extension: ExtensionDescription, tab?: ExtensionPageTab): void {
    if (tab) setTabRequest({ id: extension.id, tab });
    void openEditor(pageInput('extension', extension.manifest.displayName ?? extension.manifest.name, { id: extension.id }, 'extensions', extension.id));
}

/** Opens the Open VSX page of an extension that is not installed, like a search result or a replacement. */
export function openMarketplacePage(namespace: string, name: string, title = name): void {
    const id = `${namespace}.${name}`.toLowerCase();
    const installed = getExtension(id);
    if (installed) return openExtensionPage(installed);
    void openEditor(pageInput('extension', title, { namespace, name }, 'extensions', `openvsx:${id}`));
}

/** Opens a replacement extension's Open VSX page in Tiny VSC, or its web page when it is no extension. */
export function openReplacement(deprecation: Deprecation): void {
    const replacement = deprecation.replacement;
    const dot = replacement?.id?.indexOf('.') ?? -1;
    if (replacement?.id && dot > 0) return openMarketplacePage(replacement.id.slice(0, dot), replacement.id.slice(dot + 1), replacement.displayName);
    if (replacement?.url) void call('fs.openExternal', { target: replacement.url });
}

export function deprecationText(deprecation: Deprecation): string {
    const replacement = deprecation.replacement;
    if (replacement) return `This extension is deprecated. Use ${replacement.displayName ?? replacement.id ?? replacement.url} instead.`;
    if (deprecation.settings?.length) return `This extension is deprecated. Its features are built in now, see ${deprecation.settings.join(', ')}.`;
    return 'This extension is deprecated and no longer maintained.';
}

export const MALICIOUS_TEXT = "VS Code's marketplace flags this extension as malicious. Uninstall it.";

export async function uninstall(extension: ExtensionDescription): Promise<void> {
    const name = extension.manifest.displayName ?? extension.id;
    if (!(await confirm(`Uninstall ${name}?`, 'The extension folder is removed. Reload the window to stop code that already runs.', 'Uninstall'))) return;
    try {
        await uninstallExtension(extension.id);
        notify.info(`Uninstalled ${name}.`);
    } catch (err) {
        notify.error(`Cannot uninstall ${name}: ${errorMessage(err)}`);
    }
}

export function ExtensionIcon(props: { extension?: ExtensionDescription; url?: string; size?: 'large' }) {
    const [icon] = createResource(
        () => props.extension,
        (extension) => extensionIcon(extension),
    );
    const source = () => props.url ?? icon();
    return (
        <div class="extension-icon" classList={{ large: props.size === 'large' }}>
            <Show when={source()} fallback={<Codicon name="extensions" />}>
                {(url) => <img src={url()} alt="" draggable={false} />}
            </Show>
        </div>
    );
}

/** A badge that does something when clicked, without opening the row's page. */
function BadgeButton(props: { class: string; title: string; onClick: () => void; children: JSX.Element }) {
    return (
        <button
            type="button"
            class={props.class}
            title={props.title}
            onClick={(e) => {
                e.stopPropagation();
                props.onClick();
            }}
        >
            {props.children}
        </button>
    );
}

function StateBadge(props: { extension: ExtensionDescription }) {
    const state = () => extensionState(props.extension.id);
    const label = () => STATE_LABELS[state()];
    const dependencyProblem = () => state() === 'missingDependency' || state() === 'dependencyDisabled';
    return (
        <Show when={dependencyProblem() || state() === 'failed'} fallback={<span class={`extension-state ${state()}`} title={label()}>{label()}</span>}>
            <BadgeButton
                class={`extension-state clickable ${state()}`}
                title={dependencyProblem() ? `${label()}. Show the dependencies` : `Failed: ${extensionError(props.extension.id) ?? 'unknown error'}`}
                onClick={() => openExtensionPage(props.extension, dependencyProblem() ? 'dependencies' : 'details')}
            >
                {label()}
            </BadgeButton>
        </Show>
    );
}

export function ExtensionBadges(props: { extension: ExtensionDescription }) {
    const kind = () => COMPATIBILITY[compatibility(props.extension.manifest)];
    const health = () => extensionHealth(props.extension);
    return (
        <span class="extension-badges">
            <Show when={props.extension.kind === 'user'} fallback={<span class="extension-badge" title="Ships with Tiny VSC">Built-in</span>}>
                <span class="extension-badge" title={kind().tooltip}>
                    {kind().label}
                </span>
            </Show>
            <Show when={health().malicious}>
                <span class="extension-state malicious" title={MALICIOUS_TEXT}>
                    <Codicon name="error" /> Malicious
                </span>
            </Show>
            <Show when={health().deprecation}>
                {(deprecation) => (
                    <BadgeButton class="extension-state clickable deprecated" title={deprecationText(deprecation())} onClick={() => openReplacement(deprecation())}>
                        <Codicon name="warning" /> Deprecated
                    </BadgeButton>
                )}
            </Show>
            <StateBadge extension={props.extension} />
        </span>
    );
}

type PrimaryKind = 'malicious' | 'update' | 'dependencies';

/** The action an extension needs most. A row offers the dependencies, the page has them in a tab. */
function primaryKind(extension: ExtensionDescription, row: boolean): PrimaryKind | undefined {
    const health = extensionHealth(extension);
    if (health.malicious) return 'malicious';
    if (health.update) return 'update';
    const state = extensionState(extension.id);
    return row && (state === 'missingDependency' || state === 'dependencyDisabled') ? 'dependencies' : undefined;
}

function PrimaryAction(props: { extension: ExtensionDescription; kind: PrimaryKind }) {
    const update = () => extensionHealth(props.extension).update;
    const busy = () => {
        const target = update();
        return Boolean(target && installing().has(`${target.namespace}.${target.name}`.toLowerCase()));
    };
    return (
        <Switch>
            <Match when={props.kind === 'malicious'}>
                <Button class="danger" title={MALICIOUS_TEXT} onClick={() => void uninstall(props.extension)}>
                    Uninstall
                </Button>
            </Match>
            <Match when={props.kind === 'update' && update()}>
                {(target) => (
                    <Button disabled={busy()} title={`Install ${target().version} from Open VSX`} onClick={() => void updateExtension(props.extension)}>
                        {busy() ? 'Updating' : `Update to ${target().version}`}
                    </Button>
                )}
            </Match>
            <Match when={props.kind === 'dependencies'}>
                <Button secondary onClick={() => openExtensionPage(props.extension, 'dependencies')}>
                    Show Dependencies
                </Button>
            </Match>
        </Switch>
    );
}

/**
 * The extension's buttons. A row with an action that needs attention shows only that one, always visible, and
 * keeps Disable and Uninstall for the page. Otherwise those two appear while the row is hovered.
 */
export function ExtensionActions(props: { extension: ExtensionDescription; row?: boolean }) {
    const enabled = () => extensionState(props.extension.id) !== 'disabled';
    const primary = () => primaryKind(props.extension, props.row ?? false);
    return (
        <span class="extension-actions" onClick={(e) => e.stopPropagation()}>
            <Show when={primary()}>{(kind) => <PrimaryAction extension={props.extension} kind={kind()} />}</Show>
            <Show when={!props.row || !primary()}>
                <Button secondary class="extension-secondary" onClick={() => setExtensionEnabled(props.extension.id, !enabled())}>
                    {enabled() ? 'Disable' : 'Enable'}
                </Button>
                <Show when={props.extension.kind === 'user' && primary() !== 'malicious'}>
                    <Button secondary class="extension-secondary" onClick={() => void uninstall(props.extension)}>
                        Uninstall
                    </Button>
                </Show>
            </Show>
        </span>
    );
}

function ExtensionRow(props: { extension: ExtensionDescription }) {
    const manifest = () => props.extension.manifest;
    return (
        <div
            class="extension-row"
            classList={{ malicious: extensionHealth(props.extension).malicious }}
            role="button"
            tabIndex={0}
            onClick={() => openExtensionPage(props.extension)}
            onKeyDown={(e) => e.key === 'Enter' && openExtensionPage(props.extension)}
        >
            <ExtensionIcon extension={props.extension} />
            <div class="extension-details">
                <div class="extension-title">
                    <span class="extension-name">{manifest().displayName ?? manifest().name}</span>
                    <span class="extension-version">{manifest().version}</span>
                </div>
                <div class="extension-description" title={manifest().description}>
                    {manifest().description}
                </div>
                <div class="extension-footer">
                    <span class="extension-info">
                        <span class="extension-publisher" title={manifest().publisher}>
                            {manifest().publisher}
                        </span>
                        <ExtensionBadges extension={props.extension} />
                    </span>
                    <ExtensionActions extension={props.extension} row />
                </div>
            </div>
        </div>
    );
}

function MarketplaceRow(props: { item: OpenVsxExtension }) {
    const id = () => `${props.item.namespace}.${props.item.name}`.toLowerCase();
    const busy = () => installing().has(id());
    const open = () => openMarketplacePage(props.item.namespace, props.item.name, props.item.displayName ?? props.item.name);
    return (
        <div class="extension-row" role="button" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === 'Enter' && open()}>
            <ExtensionIcon url={props.item.files?.icon} />
            <div class="extension-details">
                <div class="extension-title">
                    <span class="extension-name">{props.item.displayName ?? props.item.name}</span>
                    <span class="extension-version">{props.item.version}</span>
                    <Show when={props.item.downloadCount}>
                        {(count) => (
                            <span class="extension-downloads" title="Downloads">
                                <Codicon name="cloud-download" /> {formatNumber(count())}
                            </span>
                        )}
                    </Show>
                </div>
                <div class="extension-description" title={props.item.description}>
                    {props.item.description}
                </div>
                <div class="extension-footer">
                    <span class="extension-info">
                        <span class="extension-publisher" title={props.item.namespace}>
                            {props.item.namespace}
                        </span>
                    </span>
                    <Show when={!getExtension(id())} fallback={<span class="extension-badge extension-installed">Installed</span>}>
                        <span class="extension-actions" onClick={(e) => e.stopPropagation()}>
                            <Button disabled={busy()} onClick={() => void installOpenVsx(props.item.namespace, props.item.name)}>
                                {busy() ? 'Installing' : 'Install'}
                            </Button>
                        </span>
                    </Show>
                </div>
            </div>
        </div>
    );
}

function matches(extension: ExtensionDescription, text: string): boolean {
    const m = extension.manifest;
    return [m.displayName, m.name, m.publisher, m.description, extension.id].some((field) => field?.toLowerCase().includes(text));
}

function ReloadNotices() {
    return (
        <>
            <Show when={extensionsNeedRestart()}>
                <div class="extensions-reload">
                    <span>A changed extension still runs in the shared Node extension host. Restart the extension hosts to apply the change.</span>
                    <Button onClick={() => void executeCommand('workbench.action.restartExtensionHost')}>Restart Extensions</Button>
                </div>
            </Show>
            <Show when={extensionsNeedReload()}>
                <div class="extensions-reload">
                    <span>Built-in extensions run inside the window. Reload the window to apply the change.</span>
                    <Button onClick={() => void executeCommand('workbench.action.reloadWindow')}>Reload Window</Button>
                </div>
            </Show>
        </>
    );
}

export function ExtensionsView() {
    const filtered = createMemo(() => {
        const text = query().trim().toLowerCase();
        return extensions().filter((e) => !text || matches(e, text));
    });
    const installed = () => filtered().filter((e) => e.kind === 'user');
    const builtin = () => filtered().filter((e) => e.kind === 'builtin');
    return (
        <div class="extensions-view" data-context="extensionsViewletFocus">
            <div class="extensions-search">
                <input class="input" type="search" placeholder="Search Extensions in Open VSX" aria-label="Search Extensions in Open VSX" spellcheck={false} value={query()} onInput={(e) => updateQuery(e.currentTarget.value)} />
            </div>
            <ReloadNotices />
            <ProgressBar active={marketplace.loading} />
            <div class="extensions-sections">
                <Show when={query().trim()}>
                    <ViewSection title="Open VSX" badge={marketplace()?.totalSize} grow>
                        <div class="extensions-list">
                            <For each={marketplace()?.extensions ?? []} fallback={<EmptyState>{marketplace.loading ? 'Searching Open VSX' : 'No extensions found in Open VSX.'}</EmptyState>}>
                                {(item) => <MarketplaceRow item={item} />}
                            </For>
                        </div>
                    </ViewSection>
                </Show>
                <ViewSection title="Installed" badge={installed().length} grow={!query().trim()}>
                    <div class="extensions-list">
                        <For each={installed()} fallback={<EmptyState>No installed extensions. Search Open VSX above, install a .vsix or import from VS Code.</EmptyState>}>
                            {(extension) => <ExtensionRow extension={extension} />}
                        </For>
                    </div>
                </ViewSection>
                <ViewSection title="Built-in" badge={builtin().length}>
                    <div class="extensions-list">
                        <For each={builtin()}>{(extension) => <ExtensionRow extension={extension} />}</For>
                    </div>
                </ViewSection>
            </div>
        </div>
    );
}
