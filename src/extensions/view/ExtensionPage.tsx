import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { createEffect, createMemo, createResource, createSignal, For, type JSX, Show } from 'solid-js';
import type { PageProps } from '../../editor/pages';
import { call } from '../../lib/rpc';
import { Button, Codicon, EmptyState } from '../../workbench/ui';
import { isRecord } from '../contributions/parse';
import { readExtensionText } from '../contributions/resources';
import type { ExtensionManifest } from '../manifest';
import { type OpenVsxLatest, openVsxDetails, openVsxLatest } from '../management';
import { type DependencyInfo, type DependencyStatus, dependencyStatus, type ExtensionDescription, extensionError, extensionState, getExtension, setExtensionEnabled } from '../registry';
import {
    deprecationText,
    ExtensionActions,
    ExtensionBadges,
    ExtensionIcon,
    type ExtensionPageTab,
    MALICIOUS_TEXT,
    openExtensionPage,
    openMarketplacePage,
    openReplacement,
    STATE_LABELS,
    takeTabRequest,
} from './ExtensionsView';
import { installing, installOpenVsx } from './model';
import { extensionHealth } from './updates';

type Tab = ExtensionPageTab;

interface PageData {
    manifest: Partial<ExtensionManifest>;
    readme?: string;
    changelog?: string;
    iconUrl?: string;
}

function Markdown(props: { text: string | undefined; empty: string }) {
    const html = createMemo(() => (props.text ? DOMPurify.sanitize(marked.parse(props.text, { async: false })) : ''));
    return (
        <Show when={html()} fallback={<EmptyState>{props.empty}</EmptyState>}>
            <div class="extension-markdown" innerHTML={html()} />
        </Show>
    );
}

/** Reads the first file of `names` in an extension folder, matching names without case like VS Code does for READMEs. */
async function readDocument(extension: ExtensionDescription, names: string[]): Promise<string | undefined> {
    if (extension.kind === 'builtin') {
        for (const name of names) {
            const text = await readExtensionText(extension, name).catch(() => undefined);
            if (text !== undefined) return text;
        }
        return undefined;
    }
    const entries = await call<{ name: string }[]>('fs.readDir', { path: extension.path }).catch(() => []);
    const match = entries.find((entry) => names.includes(entry.name.toLowerCase()) || names.includes(entry.name));
    return match ? readExtensionText(extension, match.name) : undefined;
}

async function loadLocal(extension: ExtensionDescription): Promise<PageData> {
    const [readme, changelog] = await Promise.all([readDocument(extension, ['readme.md', 'README.md']), readDocument(extension, ['changelog.md', 'CHANGELOG.md'])]);
    return { manifest: extension.manifest, readme, changelog };
}

async function loadOpenVsx(namespace: string, name: string): Promise<PageData> {
    const details = await openVsxDetails(namespace, name);
    const meta = details.metadata;
    return {
        manifest: { name: meta.name, publisher: meta.namespace, version: meta.version, displayName: meta.displayName, description: meta.description },
        readme: details.readme ?? undefined,
        changelog: details.changelog ?? undefined,
        iconUrl: meta.files?.icon,
    };
}

function itemLabel(key: string, item: unknown): string {
    if (!isRecord(item)) return String(item);
    const pick = (...fields: string[]) => fields.map((f) => item[f]).find((v) => typeof v === 'string') as string | undefined;
    if (key === 'keybindings') return `${pick('mac', 'key') ?? ''}  ${pick('command') ?? ''}`;
    if (key === 'languages') return [pick('id'), Array.isArray(item.extensions) ? item.extensions.join(' ') : undefined].filter(Boolean).join('  ');
    if (key === 'grammars') return [pick('language'), pick('scopeName')].filter(Boolean).join('  ');
    if (key === 'snippets') return pick('language') ?? pick('path') ?? '';
    return pick('label', 'title', 'id', 'command', 'name', 'scopeName', 'path') ?? JSON.stringify(item).slice(0, 80);
}

function contributionItems(key: string, value: unknown): string[] {
    if (key === 'configuration') {
        const sections = Array.isArray(value) ? value : [value];
        return sections.flatMap((section) => (isRecord(section) && isRecord(section.properties) ? Object.keys(section.properties) : []));
    }
    if (Array.isArray(value)) return value.map((item) => itemLabel(key, item));
    if (isRecord(value)) return Object.entries(value).map(([name, entry]) => (Array.isArray(entry) ? `${name} (${entry.length})` : name));
    return [];
}

function Contributions(props: { manifest: Partial<ExtensionManifest>; installed: boolean }) {
    const entries = () => Object.entries(props.manifest.contributes ?? {});
    return (
        <Show when={entries().length} fallback={<EmptyState>{props.installed ? 'This extension declares no contributions.' : 'Features are listed once the extension is installed.'}</EmptyState>}>
            <div class="extension-contributions">
                <For each={entries()}>
                    {([key, value]) => {
                        const items = contributionItems(key, value);
                        return (
                            <section>
                                <h3>
                                    {key} <span class="extension-count">{items.length}</span>
                                </h3>
                                <ul>
                                    <For each={items}>{(item) => <li>{item}</li>}</For>
                                </ul>
                            </section>
                        );
                    }}
                </For>
            </div>
        </Show>
    );
}

function Notices(props: { extension: ExtensionDescription; onShowDependencies: () => void }) {
    const health = () => extensionHealth(props.extension);
    const state = () => extensionState(props.extension.id);
    return (
        <>
            <Show when={health().malicious}>
                <div class="extension-notice error">
                    <Codicon name="error" />
                    <span>{MALICIOUS_TEXT} Tiny VSC does not remove it on its own.</span>
                </div>
            </Show>
            <Show when={health().deprecation}>
                {(deprecation) => (
                    <div class="extension-notice warning">
                        <Codicon name="warning" />
                        <div class="extension-notice-text">
                            <span>{deprecationText(deprecation())}</span>
                            <Show when={deprecation().additionalInfo}>{(info) => <Markdown text={info()} empty="" />}</Show>
                        </div>
                        <Show when={deprecation().replacement}>
                            {(replacement) => (
                                <Button secondary onClick={() => openReplacement(deprecation())}>
                                    Show {replacement().displayName ?? replacement().id ?? 'Replacement'}
                                </Button>
                            )}
                        </Show>
                    </div>
                )}
            </Show>
            <Show when={state() === 'failed'}>
                <div class="extension-notice error">
                    <Codicon name="error" />
                    <span>Activation failed: {extensionError(props.extension.id)}</span>
                </div>
            </Show>
            <Show when={state() === 'missingDependency' || state() === 'dependencyDisabled'}>
                <div class="extension-notice warning">
                    <Codicon name="warning" />
                    <span>{state() === 'missingDependency' ? 'An extension this one depends on is not installed.' : 'An extension this one depends on is disabled or cannot run.'}</span>
                    <Button secondary onClick={() => props.onShowDependencies()}>
                        Show Dependencies
                    </Button>
                </div>
            </Show>
        </>
    );
}

function Header(props: { data: PageData; extension?: ExtensionDescription; namespace?: string; name?: string; onShowDependencies: () => void }) {
    const manifest = () => props.data.manifest;
    const marketplaceId = () => `${props.namespace}.${props.name}`.toLowerCase();
    return (
        <header class="extension-page-header">
            <ExtensionIcon extension={props.extension} url={props.data.iconUrl} size="large" />
            <div class="extension-page-summary">
                <h1>
                    {manifest().displayName ?? manifest().name} <span class="extension-version">{manifest().version}</span>
                </h1>
                <div class="extension-page-meta">
                    <span>{manifest().publisher}</span>
                    <span class="extension-page-id">{props.extension?.id ?? marketplaceId()}</span>
                </div>
                <p>{manifest().description}</p>
                <div class="extension-page-actions">
                    <Show when={props.extension}>
                        {(extension) => (
                            <>
                                <ExtensionBadges extension={extension()} />
                                <ExtensionActions extension={extension()} />
                            </>
                        )}
                    </Show>
                    <Show when={!props.extension && props.namespace && props.name}>
                        <Button disabled={installing().has(marketplaceId())} onClick={() => void installOpenVsx(props.namespace ?? '', props.name ?? '')}>
                            {installing().has(marketplaceId()) ? 'Installing' : 'Install'}
                        </Button>
                    </Show>
                </div>
                <Show when={props.extension}>{(extension) => <Notices extension={extension()} onShowDependencies={props.onShowDependencies} />}</Show>
            </div>
        </header>
    );
}

const DEPENDENCY_ICONS: Record<DependencyStatus, string> = { enabled: 'pass', disabled: 'circle-slash', blocked: 'warning', missing: 'error', vscodeBuiltin: 'error' };

/** VS Code built-in extensions whose job Tiny VSC does its own way, without their API. */
const TINY_VSC_COUNTERPARTS: Readonly<Record<string, string>> = {
    'vscode.git': 'Git',
    'vscode.git-base': 'Git',
    'vscode.github': 'GitHub',
    'vscode.github-authentication': 'GitHub',
    'vscode.markdown-language-features': 'Markdown',
};

interface OpenVsxLookup {
    found?: ReadonlyMap<string, OpenVsxLatest>;
    loading: boolean;
    failed: boolean;
}

function missingText(id: string, lookup: OpenVsxLookup): string {
    if (lookup.loading) return 'Not installed. Looking it up on Open VSX';
    if (lookup.failed) return 'Not installed. Cannot reach Open VSX';
    return lookup.found?.has(id) ? 'Not installed' : 'Not installed. Not available on Open VSX';
}

function dependencyText(dependency: DependencyInfo, lookup: OpenVsxLookup): string {
    const provider = dependency.provider;
    if (dependency.status === 'vscodeBuiltin') {
        const counterpart = TINY_VSC_COUNTERPARTS[dependency.id];
        const own = counterpart ? ` Tiny VSC has its own ${counterpart} support, but not this extension's API.` : '';
        return `Built into VS Code, not available in Tiny VSC.${own}`;
    }
    if (!provider) return missingText(dependency.id, lookup);
    if (dependency.status === 'disabled') return 'Disabled';
    if (dependency.status === 'blocked') return `Installed, but ${STATE_LABELS[extensionState(provider.id)].toLowerCase()}`;
    return 'Installed and enabled';
}

function DependencyAction(props: { dependency: DependencyInfo; lookup: OpenVsxLookup }) {
    const offer = () => props.lookup.found?.get(props.dependency.id);
    const busy = () => installing().has(props.dependency.id);
    return (
        <Show
            when={props.dependency.provider}
            fallback={
                <Show when={offer()}>
                    {(release) => (
                        <Button disabled={busy()} onClick={() => void installOpenVsx(release().namespace, release().name)}>
                            {busy() ? 'Installing' : `Install ${release().version} from Open VSX`}
                        </Button>
                    )}
                </Show>
            }
        >
            {(provider) => (
                <>
                    <Show when={props.dependency.status === 'disabled'}>
                        <Button onClick={() => void setExtensionEnabled(provider().id, true)}>Enable</Button>
                    </Show>
                    <Show when={props.dependency.status === 'blocked'}>
                        <Button secondary onClick={() => openExtensionPage(provider(), 'dependencies')}>
                            Show Its Dependencies
                        </Button>
                    </Show>
                </>
            )}
        </Show>
    );
}

function DependencyRow(props: { dependency: DependencyInfo; lookup: OpenVsxLookup }) {
    const provider = () => props.dependency.provider;
    const offer = () => props.lookup.found?.get(props.dependency.id);
    const open = () => {
        const target = provider();
        const release = offer();
        if (target) openExtensionPage(target);
        else if (release) openMarketplacePage(release.namespace, release.name);
    };
    return (
        <li class={`extension-dependency ${props.dependency.status}`}>
            <Codicon name={DEPENDENCY_ICONS[props.dependency.status]} />
            <div class="extension-dependency-text">
                <Show when={provider() || offer()} fallback={<span class="extension-dependency-name">{props.dependency.id}</span>}>
                    <button type="button" class="extension-dependency-name link" onClick={open}>
                        {provider()?.manifest.displayName ?? props.dependency.id}
                    </button>
                </Show>
                <Show when={provider()?.manifest.displayName}>
                    <span class="extension-page-id">{props.dependency.id}</span>
                </Show>
                <span class="extension-dependency-status">{dependencyText(props.dependency, props.lookup)}</span>
            </div>
            <DependencyAction dependency={props.dependency} lookup={props.lookup} />
        </li>
    );
}

/** Every `extensionDependencies` entry with its status and the action that resolves it. */
function Dependencies(props: { extension: ExtensionDescription }) {
    const list = () => dependencyStatus(props.extension.id);
    const missing = createMemo(() =>
        list()
            .filter((d) => d.status === 'missing')
            .map((d) => d.id)
            .join(' '),
    );
    const [found] = createResource(missing, (ids) => openVsxLatest(ids.split(' ')));
    const lookup = (): OpenVsxLookup => ({ found: found.error ? undefined : found(), loading: found.loading, failed: Boolean(found.error) });
    return (
        <Show when={list().length} fallback={<EmptyState>This extension depends on no other extensions.</EmptyState>}>
            <p class="extension-dependencies-intro">{props.extension.manifest.displayName ?? props.extension.id} runs once all of these extensions are installed and enabled.</p>
            <ul class="extension-dependencies">
                <For each={list()}>{(dependency) => <DependencyRow dependency={dependency} lookup={lookup()} />}</For>
            </ul>
        </Show>
    );
}

/** Editor page for one extension, installed or found on Open VSX. */
export function ExtensionPage(props: PageProps) {
    const id = () => (typeof props.props.id === 'string' ? props.props.id : undefined);
    const namespace = () => (typeof props.props.namespace === 'string' ? props.props.namespace : undefined);
    const name = () => (typeof props.props.name === 'string' ? props.props.name : undefined);
    const extension = () => getExtension(id() ?? `${namespace()}.${name()}`);
    const [tab, setTab] = createSignal<Tab>('details');
    createEffect(() => {
        const requested = takeTabRequest(id() ?? `${namespace()}.${name()}`.toLowerCase());
        if (requested) setTab(requested);
    });
    const dependencyCount = () => extension()?.manifest.extensionDependencies?.length ?? 0;
    const [data] = createResource(
        () => extension() ?? (namespace() && name() ? `${namespace()}.${name()}` : undefined),
        (source): Promise<PageData> => (typeof source === 'string' ? loadOpenVsx(namespace() ?? '', name() ?? '') : loadLocal(source)),
    );
    const tabButton = (value: Tab, label: string): JSX.Element => (
        <button type="button" classList={{ active: tab() === value }} onClick={() => setTab(value)}>
            {label}
        </button>
    );
    return (
        <div class="extension-page">
            <Show when={data()} fallback={<EmptyState>{data.error ? `Cannot load the extension: ${String(data.error)}` : 'Loading'}</EmptyState>}>
                {(loaded) => (
                    <>
                        <Header data={loaded()} extension={extension()} namespace={namespace()} name={name()} onShowDependencies={() => setTab('dependencies')} />
                        <nav class="extension-page-tabs">
                            {tabButton('details', 'Details')}
                            {tabButton('contributions', 'Features')}
                            {tabButton('changelog', 'Changelog')}
                            <Show when={dependencyCount()}>{(count) => tabButton('dependencies', `Dependencies (${count()})`)}</Show>
                        </nav>
                        <div class="extension-page-body">
                            <Show when={tab() === 'details'}>
                                <Markdown text={loaded().readme} empty="No README." />
                            </Show>
                            <Show when={tab() === 'contributions'}>
                                <Contributions manifest={extension()?.manifest ?? loaded().manifest} installed={Boolean(extension())} />
                            </Show>
                            <Show when={tab() === 'changelog'}>
                                <Markdown text={loaded().changelog} empty="No changelog." />
                            </Show>
                            <Show when={tab() === 'dependencies' && extension()}>{(installed) => <Dependencies extension={installed()} />}</Show>
                        </div>
                    </>
                )}
            </Show>
        </div>
    );
}
