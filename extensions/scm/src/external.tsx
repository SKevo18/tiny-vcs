import { createEffect, createSignal, For, on, onCleanup, Show } from 'solid-js';
import { getCommand } from '@/lib/commands';
import { type MenuEntry, menuEntries } from '@/lib/menus';
import { type MenuItem, showContextMenu } from '@/workbench/contextmenu';
import { Button, Codicon, FileIcon, IconLabel, Toolbar, type ToolbarAction } from '@/workbench/ui';
import type { ExternalGroup, ExternalResource, ExternalSourceControl } from './api';
import { fitTextarea, refitOnResize } from './autosize';
import { isCollapsed, toggleCollapsed } from './rows';

const [sourceControls, setSourceControls] = createSignal<readonly ExternalSourceControl[]>([]);
export { sourceControls as externalSourceControls };

export function registerSourceControl(sourceControl: ExternalSourceControl): () => void {
    setSourceControls((list) => [...list, sourceControl]);
    return () => setSourceControls((list) => list.filter((s) => s !== sourceControl));
}

/** Changes the source controls of extensions add to the activity badge. */
export function externalCount(): number {
    return sourceControls().reduce((sum, s) => sum + (s.count() ?? s.groups().reduce((n, g) => n + g.resources.length, 0)), 0);
}

type Context = Readonly<Record<string, unknown>>;

function providerContext(sc: ExternalSourceControl): Context {
    return { scmProvider: sc.id, scmProviderLabel: sc.label, scmProviderRootUri: sc.rootUri };
}

function groupContext(sc: ExternalSourceControl, group: ExternalGroup): Context {
    return { ...providerContext(sc), scmResourceGroup: group.id, scmResourceGroupState: group.contextValue };
}

function groupOf(entry: MenuEntry): string {
    return (entry.group ?? '').split('@')[0];
}

/** Context menu items of a contributed menu. The commands run in the extension host with VS Code's arguments. */
function contributedItems(menuId: string, context: Context, run: (command: string) => void): MenuItem[] {
    const items: MenuItem[] = [];
    let previous: string | undefined;
    for (const entry of menuEntries(menuId, context)) {
        const command = entry.command;
        if (!command || groupOf(entry) === 'inline' || groupOf(entry) === 'navigation') continue;
        if (previous !== undefined && groupOf(entry) !== previous) items.push({ separator: true });
        previous = groupOf(entry);
        items.push({ label: getCommand(command)?.title ?? command, run: () => run(command) });
    }
    return items;
}

function contributedActions(menuId: string, context: Context, group: 'inline' | 'navigation', run: (command: string) => void): ToolbarAction[] {
    return menuEntries(menuId, context)
        .filter((entry) => groupOf(entry) === group && entry.command)
        .map((entry) => {
            const command = entry.command as string;
            const info = getCommand(command);
            return { icon: info?.icon?.replace(/^\$\((.+)\)$/, '$1') ?? 'circle-large-outline', title: info?.title ?? command, run: () => run(command) };
        });
}

function Header(props: { sc: ExternalSourceControl; collapsed: boolean }) {
    const sc = props.sc;
    const run = (command: string) => sc.runMenuCommand(command, {});
    const more = () => contributedItems('scm/title', providerContext(sc), run);
    return (
        <div class="scm-repo-header list-row" onClick={() => toggleCollapsed(`${sc.key}\0provider`)} onContextMenu={(e) => more().length && showContextMenu(e, more())}>
            <span class="twistie">
                <Codicon name={props.collapsed ? 'chevron-right' : 'chevron-down'} />
            </span>
            <Codicon name="repo" class="scm-repo-icon" />
            <span class="scm-repo-name">{sc.label}</span>
            <span class="scm-description">
                <For each={sc.statusBarCommands()}>
                    {(command, index) => (
                        <button
                            type="button"
                            class="scm-status-command"
                            title={command.tooltip ?? command.title}
                            onClick={(e) => {
                                e.stopPropagation();
                                sc.runStatusBarCommand(index());
                            }}
                        >
                            <IconLabel text={command.title} />
                        </button>
                    )}
                </For>
            </span>
            <span class="scm-spacer" />
            <Toolbar
                class="scm-row-actions"
                actions={[...contributedActions('scm/title', providerContext(sc), 'navigation', run), ...(more().length ? [{ icon: 'ellipsis', title: 'More Actions...', run: (event: MouseEvent) => showContextMenu(event, more()) }] : [])]}
            />
            <Show when={sc.count()}>{(count) => <span class="badge scm-count">{count()}</span>}</Show>
        </div>
    );
}

function Input(props: { sc: ExternalSourceControl }) {
    const sc = props.sc;
    let textarea: HTMLTextAreaElement | undefined;
    createEffect(
        on([() => sc.inputValue(), () => sc.inputPlaceholder()], () =>
            queueMicrotask(() => {
                if (textarea?.isConnected) fitTextarea(textarea);
            }),
        ),
    );
    return (
        <Show when={sc.inputVisible()}>
            <div class="scm-input" data-context="scmInputFocus">
                <textarea
                    ref={(element) => {
                        textarea = element;
                        onCleanup(refitOnResize(element));
                    }}
                    class="textarea scm-textarea"
                    rows={1}
                    spellcheck={false}
                    disabled={!sc.inputEnabled()}
                    placeholder={sc.inputPlaceholder()}
                    value={sc.inputValue()}
                    onInput={(e) => {
                        sc.setInputValue(e.currentTarget.value);
                        fitTextarea(e.currentTarget);
                    }}
                    onKeyDown={(e) => {
                        if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
                        e.preventDefault();
                        sc.acceptInput();
                    }}
                />
            </div>
            <Show when={sc.acceptInputCommand()}>
                {(command) => (
                    <Button class="scm-action-button" title={command().tooltip ?? command().title} onClick={() => sc.acceptInput()}>
                        <IconLabel text={command().title} />
                    </Button>
                )}
            </Show>
        </Show>
    );
}

function ResourceRow(props: { sc: ExternalSourceControl; group: ExternalGroup; resource: ExternalResource }) {
    const { sc, group, resource } = props;
    const context = () => ({ ...groupContext(sc, group), scmResourceState: resource.contextValue });
    const run = (command: string) => sc.runMenuCommand(command, { group: group.handle, resources: [resource.index] });
    return (
        <div
            class="scm-row list-row scm-external-row"
            title={resource.tooltip ?? resource.path}
            onClick={() => resource.hasCommand && sc.openResource(group.handle, resource.index)}
            onContextMenu={(e) => {
                const items = contributedItems('scm/resourceState/context', context(), run);
                if (items.length) showContextMenu(e, items);
            }}
        >
            <span class="twistie" />
            <Show when={resource.icon} fallback={<FileIcon name={resource.label} />}>
                {(icon) => <Codicon name={icon()} />}
            </Show>
            <span class="scm-label" classList={{ deleted: resource.strikeThrough }} style={{ opacity: resource.faded ? 0.7 : undefined }}>
                {resource.label}
            </span>
            <Show when={resource.description}>
                <span class="scm-description">{resource.description}</span>
            </Show>
            <span class="scm-spacer" />
            <Toolbar class="scm-row-actions" actions={contributedActions('scm/resourceState/context', context(), 'inline', run)} />
        </div>
    );
}

function Group(props: { sc: ExternalSourceControl; group: ExternalGroup }) {
    const { sc, group } = props;
    const key = `${sc.key}\0${group.id}`;
    const run = (command: string) => sc.runMenuCommand(command, { group: group.handle });
    return (
        <Show when={group.resources.length || !group.hideWhenEmpty}>
            <div
                class="scm-row list-row scm-group scm-external-row"
                onClick={() => toggleCollapsed(key)}
                onContextMenu={(e) => {
                    const items = contributedItems('scm/resourceGroup/context', groupContext(sc, group), run);
                    if (items.length) showContextMenu(e, items);
                }}
            >
                <span class="twistie">
                    <Codicon name={isCollapsed(key) ? 'chevron-right' : 'chevron-down'} />
                </span>
                <span class="scm-group-label">{group.label}</span>
                <Toolbar class="scm-row-actions" actions={contributedActions('scm/resourceGroup/context', groupContext(sc, group), 'inline', run)} />
                <Show when={group.resources.length}>
                    <span class="badge scm-count">{group.resources.length}</span>
                </Show>
            </div>
            <Show when={!isCollapsed(key)}>
                <For each={group.resources}>{(resource) => <ResourceRow sc={sc} group={group} resource={resource} />}</For>
            </Show>
        </Show>
    );
}

/** The source controls extensions created, each under its own header like a repository. */
export function ExternalSourceControls() {
    return (
        <For each={sourceControls()}>
            {(sc) => (
                <div class="scm-repository scm-external">
                    <Header sc={sc} collapsed={isCollapsed(`${sc.key}\0provider`)} />
                    <Show when={!isCollapsed(`${sc.key}\0provider`)}>
                        <div class="scm-editor nested">
                            <Input sc={sc} />
                        </div>
                        <div class="scm-external-list list" role="tree">
                            <For each={sc.groups()}>{(group) => <Group sc={sc} group={group} />}</For>
                        </div>
                    </Show>
                </div>
            )}
        </For>
    );
}
