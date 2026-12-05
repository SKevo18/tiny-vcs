import * as jsonc from 'jsonc-parser';
import { createMemo, createSignal, For, type JSX, Match, onCleanup, Show, Switch } from 'solid-js';
import { openEditor, openFile, pageInput } from '@/editor/editors';
import { type PageProps, registerPage } from '@/editor/pages';
import { bus } from '@/lib/bus';
import { registerCommands } from '@/lib/commands';
import { join } from '@/lib/paths';
import { call, RpcError } from '@/lib/rpc';
import { updateSetting, userSettingsFile } from '@/lib/settings';
import { SETTINGS, type SettingSchema } from '@/lib/settings-schema';
import { notify } from '@/workbench/notifications';
import { Codicon, EmptyState } from '@/workbench/ui';
import { workspaceRoot } from '@/workspace';

type Target = 'user' | 'workspace';
type SettingsObject = Record<string, unknown>;

interface Entry {
    key: string;
    schema: SettingSchema;
    category: string;
    title: string;
    search: string;
}

const CATEGORY_NAMES: Record<string, string> = {
    editor: 'Text Editor',
    diffEditor: 'Diff Editor',
    files: 'Files',
    search: 'Search',
    explorer: 'Explorer',
    workbench: 'Workbench',
    window: 'Window',
    terminal: 'Terminal',
    git: 'Git',
    gitflow: 'Git Flow',
    github: 'GitHub',
    githubPullRequests: 'GitHub Pull Requests',
    lsp: 'Language Servers',
    gopls: 'Go',
    python: 'Python',
    prettier: 'Prettier',
    html: 'HTML',
    comments: 'Better Comments',
    localHistory: 'Local History',
    breadcrumbs: 'Breadcrumbs',
    problems: 'Problems',
};

const [layers, setLayers] = createSignal<Record<Target, SettingsObject>>({ user: {}, workspace: {} });

function humanize(segment: string): string {
    const spaced = segment.replaceAll(/([a-z\d])([A-Z])/g, '$1 $2').replaceAll(/[_-]/g, ' ');
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function categoryOf(key: string): string {
    const head = key.split('.')[0];
    return CATEGORY_NAMES[head] ?? humanize(head);
}

function titleOf(key: string): string {
    const parts = key.split('.');
    const name = humanize(parts.at(-1) ?? key);
    const middle = parts.slice(1, -1).map(humanize);
    return middle.length > 0 ? `${middle.join(' ')}: ${name}` : name;
}

function entries(): Entry[] {
    return Object.entries(SETTINGS).map(([key, schema]) => {
        const category = categoryOf(key);
        const title = titleOf(key);
        return { key, schema, category, title, search: `${key} ${category} ${title} ${schema.description}`.toLowerCase() };
    });
}

function lookup(source: SettingsObject, key: string): unknown {
    if (Object.hasOwn(source, key)) return source[key];
    let current: unknown = source;
    for (const part of key.split('.')) {
        if (typeof current !== 'object' || current === null || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined;
        current = (current as SettingsObject)[part];
    }
    return current;
}

function workspaceSettingsFile(): string | undefined {
    const root = workspaceRoot();
    return root ? join(root, '.vscode', 'settings.json') : undefined;
}

async function readObject(path: string | undefined): Promise<SettingsObject> {
    if (!path) return {};
    try {
        const { content } = await call<{ content: string }>('fs.readFile', { path });
        const value: unknown = jsonc.parse(content, [], { allowTrailingComma: true });
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as SettingsObject) : {};
    } catch (err) {
        if (err instanceof RpcError && err.code === 'notFound') return {};
        throw err;
    }
}

async function reloadLayers() {
    const [user, workspace] = await Promise.all([readObject(userSettingsFile()), readObject(workspaceSettingsFile())]);
    setLayers({ user, workspace });
}

/** Value shown for a target. Workspace falls back to the user value, both fall back to the default. */
function valueFor(key: string, target: Target): unknown {
    const own = lookup(layers()[target], key);
    if (own !== undefined) return own;
    const user = target === 'workspace' ? lookup(layers().user, key) : undefined;
    return user ?? SETTINGS[key]?.default;
}

async function write(key: string, value: unknown, target: Target) {
    try {
        await updateSetting(key, value, target);
    } catch (err) {
        notify.error(err, { source: 'Settings' });
    }
}

async function openJsonAt(target: Target, key?: string) {
    const path = target === 'workspace' ? workspaceSettingsFile() : userSettingsFile();
    if (!path) return;
    let content = '{\n}\n';
    try {
        content = (await call<{ content: string }>('fs.readFile', { path })).content;
    } catch (err) {
        if (!(err instanceof RpcError && err.code === 'notFound')) throw err;
        await call('fs.writeFile', { path, content });
    }
    const index = key ? content.indexOf(`"${key}"`) : -1;
    const line = index === -1 ? undefined : content.slice(0, index).split('\n').length;
    await openFile(path, line ? { selection: { line, column: 1 } } : {});
}

function SettingControl(props: { entry: Entry; target: Target }) {
    const value = () => valueFor(props.entry.key, props.target);
    const set = (next: unknown) => void write(props.entry.key, next, props.target);
    const schema = props.entry.schema;
    return (
        <Switch fallback={<button type="button" class="settings-json-link" onClick={() => void openJsonAt(props.target, props.entry.key)}>Edit in settings.json</button>}>
            <Match when={schema.type === 'boolean'}>
                <label class="settings-checkbox">
                    <input type="checkbox" checked={value() === true} onChange={(e) => set(e.currentTarget.checked)} />
                    <span>{schema.description}</span>
                </label>
            </Match>
            <Match when={schema.enum}>
                {(options) => (
                    <select class="settings-select" value={String(value())} onChange={(e) => set(e.currentTarget.value)}>
                        <For each={options()}>{(option) => <option value={option}>{option === '\n' ? 'LF (\\n)' : option === '\r\n' ? 'CRLF (\\r\\n)' : option}</option>}</For>
                    </select>
                )}
            </Match>
            <Match when={schema.type === 'number'}>
                <input
                    class="input settings-input settings-number"
                    type="number"
                    value={String(value())}
                    onChange={(e) => {
                        const next = Number(e.currentTarget.value);
                        if (e.currentTarget.value.trim() !== '' && Number.isFinite(next)) set(next);
                    }}
                />
            </Match>
            <Match when={schema.type === 'string'}>
                <input class="input settings-input" type="text" spellcheck={false} value={String(value() ?? '')} onChange={(e) => set(e.currentTarget.value)} />
            </Match>
        </Switch>
    );
}

function SettingItem(props: { entry: Entry; target: Target }) {
    const other = (): Target => (props.target === 'user' ? 'workspace' : 'user');
    const modified = () => lookup(layers()[props.target], props.entry.key) !== undefined;
    const modifiedElsewhere = () => workspaceRoot() !== undefined && lookup(layers()[other()], props.entry.key) !== undefined;
    return (
        <div class="setting-item" classList={{ modified: modified() }} data-key={props.entry.key}>
            <div class="setting-title">
                <span class="setting-category">{props.entry.category}: </span>
                <span class="setting-name">{props.entry.title}</span>
                <Show when={modifiedElsewhere()}>
                    <span class="setting-elsewhere">(Modified in {other() === 'user' ? 'User' : 'Workspace'})</span>
                </Show>
                <Show when={modified()}>
                    <button type="button" class="action-button setting-reset" title="Reset Setting" onClick={() => void write(props.entry.key, undefined, props.target)}>
                        <Codicon name="discard" />
                    </button>
                </Show>
            </div>
            <div class="setting-key">{props.entry.key}</div>
            <Show when={props.entry.schema.type !== 'boolean'}>
                <div class="setting-description">{props.entry.schema.description}</div>
            </Show>
            <div class="setting-control">
                <SettingControl entry={props.entry} target={props.target} />
            </div>
        </div>
    );
}

function filterEntries(all: Entry[], query: string, target: Target): Entry[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const modifiedOnly = words.includes('@modified');
    const terms = words.filter((w) => w !== '@modified');
    return all.filter((entry) => terms.every((t) => entry.search.includes(t)) && (!modifiedOnly || lookup(layers()[target], entry.key) !== undefined));
}

function SettingsHeader(props: { query: string; setQuery: (q: string) => void; target: Target; setTarget: (t: Target) => void; count: number }): JSX.Element {
    return (
        <div class="settings-header">
            <div class="settings-search-row">
                <input class="input settings-search" type="search" placeholder="Search settings" value={props.query} onInput={(e) => props.setQuery(e.currentTarget.value)} autofocus />
                <span class="settings-count">{props.count} Settings Found</span>
            </div>
            <div class="settings-tabs-row">
                <button type="button" class="settings-tab" classList={{ active: props.target === 'user' }} onClick={() => props.setTarget('user')}>
                    User
                </button>
                <button type="button" class="settings-tab" classList={{ active: props.target === 'workspace' }} disabled={!workspaceRoot()} onClick={() => props.setTarget('workspace')}>
                    Workspace
                </button>
                <span class="settings-spacer" />
                <button type="button" class="action-button" title="Show Modified Settings" onClick={() => props.setQuery(props.query.includes('@modified') ? props.query.replace('@modified', '').trim() : `@modified ${props.query}`.trim())}>
                    <Codicon name="filter" />
                </button>
                <button type="button" class="action-button" title="Open Settings (JSON)" onClick={() => void openJsonAt(props.target)}>
                    <Codicon name="json" />
                </button>
            </div>
        </div>
    );
}

function SettingsPage(props: PageProps) {
    const [query, setQuery] = createSignal(typeof props.props.query === 'string' ? props.props.query : '');
    const [target, setTarget] = createSignal<Target>('user');
    const all = entries();
    void reloadLayers();
    onCleanup(bus.configChanged.on(() => void reloadLayers()));
    const filtered = createMemo(() => filterEntries(all, query(), target()));
    const groups = createMemo(() => Object.entries(Object.groupBy(filtered(), (e) => e.category)));
    let list!: HTMLDivElement;
    const scrollTo = (category: string) => list.querySelector(`[data-category="${CSS.escape(category)}"]`)?.scrollIntoView({ block: 'start' });
    return (
        <div class="settings-page">
            <SettingsHeader query={query()} setQuery={setQuery} target={target()} setTarget={setTarget} count={filtered().length} />
            <div class="settings-body">
                <nav class="settings-toc">
                    <For each={groups()}>
                        {([category]) => (
                            <button type="button" class="settings-toc-item" onClick={() => scrollTo(category)}>
                                {category}
                            </button>
                        )}
                    </For>
                </nav>
                <div class="settings-list" ref={list}>
                    <Show when={filtered().length > 0} fallback={<EmptyState>No settings found.</EmptyState>}>
                        <For each={groups()}>
                            {([category, members = []]) => (
                                <section class="settings-group" data-category={category}>
                                    <h2 class="settings-group-title">{category}</h2>
                                    <For each={members}>{(entry) => <SettingItem entry={entry} target={target()} />}</For>
                                </section>
                            )}
                        </For>
                    </Show>
                </div>
            </div>
        </div>
    );
}

/** Settings editor page that writes through `updateSetting`, replacing the JSON-only command. */
export function registerSettingsEditor(): void {
    registerPage('settings', SettingsPage);
    registerCommands([
        {
            id: 'workbench.action.openSettings',
            title: 'Open Settings (UI)',
            category: 'Preferences',
            icon: 'settings-gear',
            run: (query?: string) => openEditor(pageInput('settings', 'Settings', { query: typeof query === 'string' ? query : '' }, 'settings-gear')),
        },
        { id: 'workbench.action.openSettings2', title: 'Open Settings (UI)', palette: false, run: () => openEditor(pageInput('settings', 'Settings', {}, 'settings-gear')) },
        { id: 'workbench.action.openSettingsJson', title: 'Open User Settings (JSON)', category: 'Preferences', run: () => openJsonAt('user') },
    ]);
}
