import type * as monaco from 'monaco-editor';
import { registerEditorContribution } from '../../../editor/contributions';
import { registerEditorCopyAs } from '../../../editor/editorMenus';
import { getCommand, registerCommand } from '../../../lib/commands';
import { type Disposer, DisposerBag } from '../../../lib/emitter';
import { registerMenuItems, registerSubmenu, type MenuEntry } from '../../../lib/menus';
import { showPanelView, showSidebarView, showView } from '../../../workbench/layout';
import { registerPanelView, registerSidebarView, registerView } from '../../../workbench/views';
import { type ExtensionDescription, registerContributionPoint } from '../../registry';
import { runContributedCommand } from './commands';
import { ExtensionTreeView } from './tree-view';
import { ExtensionWebviewView } from './webview-views';

type Localized = string | { value: string; original?: string } | undefined;

function text(value: Localized): string {
    return typeof value === 'string' ? value : (value?.value ?? '');
}

function list<T>(value: unknown): T[] {
    return Array.isArray(value) ? (value as T[]) : [];
}

function codicon(icon: unknown): string | undefined {
    return typeof icon === 'string' ? /^\$\((.+)\)$/.exec(icon)?.[1] : undefined;
}

interface CommandContribution {
    command: string;
    title: Localized;
    category?: Localized;
    icon?: unknown;
    enablement?: string;
}

/** `commandPalette` entries of all extensions, which hide commands or add `when` clauses. */
function paletteRules(extension: ExtensionDescription): Map<string, string> {
    const menus = extension.manifest.contributes?.menus as Record<string, MenuEntry[]> | undefined;
    return new Map(list<MenuEntry>(menus?.commandPalette).flatMap((entry) => (entry.command ? [[entry.command, entry.when ?? '']] : [])));
}

function applyCommands(extension: ExtensionDescription, value: unknown): Disposer {
    const rules = paletteRules(extension);
    const bag = new DisposerBag();
    for (const contribution of list<CommandContribution>(value)) {
        if (!contribution.command || getCommand(contribution.command)) continue;
        const rule = rules.get(contribution.command);
        const clauses = [rule, contribution.enablement].filter((c): c is string => Boolean(c));
        bag.add(
            registerCommand({
                id: contribution.command,
                title: text(contribution.title),
                category: text(contribution.category) || undefined,
                icon: codicon(contribution.icon),
                when: clauses.length ? clauses.map((c) => `(${c})`).join(' && ') : undefined,
                palette: rule !== 'false',
                run: (...args: unknown[]) => runContributedCommand(contribution.command, args),
            }),
        );
    }
    return bag.dispose;
}

/** Monaco evaluates context menu `when` clauses with its own keys, which name the language `editorLangId`. */
function monacoWhen(when: string | undefined): string | undefined {
    return when?.replaceAll('resourceLangId', 'editorLangId');
}

function editorContextMenu(entries: MenuEntry[]): Disposer {
    return registerEditorContribution((codeEditor) => {
        if (!('addAction' in codeEditor)) return () => undefined;
        const editor = codeEditor as monaco.editor.IStandaloneCodeEditor;
        const actions = entries.flatMap((entry, index) => {
            const command = entry.command;
            if (!command) return [];
            const [group, order] = (entry.group ?? 'extensions').split('@');
            return [
                editor.addAction({
                    id: `ext.menu.${command}.${index}`,
                    label: getCommand(command)?.title ?? command,
                    contextMenuGroupId: group === 'navigation' ? 'navigation' : `9_${group}`,
                    contextMenuOrder: Number(order ?? 0) || 0,
                    precondition: monacoWhen(entry.when),
                    run: (ed) => void runContributedCommand(command, [ed.getModel()?.uri.toJSON()]),
                }),
            ];
        });
        return () => actions.forEach((a) => a.dispose());
    });
}

/** `editor/context/copy` entries go to the Copy As submenu of Monaco's context menu. */
function editorCopyAsMenu(entries: MenuEntry[]): Disposer {
    const bag = new DisposerBag();
    for (const entry of entries) {
        if (!entry.command) continue;
        const [group, order] = (entry.group ?? 'extensions').split('@');
        bag.add(registerEditorCopyAs({ command: entry.command, title: getCommand(entry.command)?.title ?? entry.command, group: `9_${group}`, order: Number(order ?? 0) || 0, when: monacoWhen(entry.when) }));
    }
    return bag.dispose;
}

function applyMenus(_extension: ExtensionDescription, value: unknown): Disposer | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const bag = new DisposerBag();
    for (const [menuId, entries] of Object.entries(value as Record<string, MenuEntry[]>)) {
        if (menuId === 'commandPalette') continue;
        if (menuId === 'editor/context') bag.add(editorContextMenu(list<MenuEntry>(entries)));
        if (menuId === 'editor/context/copy') bag.add(editorCopyAsMenu(list<MenuEntry>(entries)));
        bag.add(registerMenuItems(menuId, list<MenuEntry>(entries)));
    }
    return bag.dispose;
}

function applySubmenus(_extension: ExtensionDescription, value: unknown): Disposer {
    const bag = new DisposerBag();
    for (const submenu of list<{ id: string; label: Localized; icon?: unknown }>(value)) bag.add(registerSubmenu({ id: submenu.id, label: text(submenu.label), icon: codicon(submenu.icon) }));
    return bag.dispose;
}

interface ContainerContribution {
    id: string;
    title: Localized;
    icon?: string;
}

const extensionContainers = new Set<string>();

function addContainer(bag: DisposerBag, id: string) {
    extensionContainers.add(id);
    bag.add(() => extensionContainers.delete(id));
}

function applyContainers(_extension: ExtensionDescription, value: unknown): Disposer {
    const groups = (value ?? {}) as Record<string, ContainerContribution[]>;
    const bag = new DisposerBag();
    for (const [index, container] of list<ContainerContribution>(groups.activitybar).entries()) {
        const id = `workbench.view.extension.${container.id}`;
        addContainer(bag, container.id);
        bag.add(registerSidebarView({ id, title: text(container.title), icon: codicon(container.icon) ?? 'extensions', order: 200 + index, command: id, hasViews: true }));
        if (!getCommand(id)) bag.add(registerCommand({ id, title: `Show ${text(container.title)}`, category: 'View', run: () => showSidebarView(id) }));
    }
    for (const [index, container] of list<ContainerContribution>(groups.secondarySidebar).entries()) {
        const id = `workbench.view.extension.${container.id}`;
        addContainer(bag, container.id);
        bag.add(registerSidebarView({ id, title: text(container.title), icon: codicon(container.icon) ?? 'extensions', order: 200 + index, command: id, hasViews: true, location: 'auxiliarybar' }));
        if (!getCommand(id)) bag.add(registerCommand({ id, title: `Show ${text(container.title)}`, category: 'View', run: () => showView(id) }));
    }
    for (const [index, container] of list<ContainerContribution>(groups.panel).entries()) {
        const id = `workbench.view.extension.${container.id}`;
        addContainer(bag, container.id);
        bag.add(registerPanelView({ id, title: text(container.title), icon: codicon(container.icon), order: 200 + index, hasViews: true }));
        if (!getCommand(id)) bag.add(registerCommand({ id, title: `Show ${text(container.title)}`, category: 'View', run: () => showPanelView(id) }));
    }
    return bag.dispose;
}

interface ViewContribution {
    id: string;
    name: Localized;
    when?: string;
    type?: string;
    icon?: string;
}

/** Where a contributed view goes. Built-in containers other than the Explorer show no contained views, so those views join the Explorer. */
function containerFor(group: string): string {
    if (extensionContainers.has(group)) return `workbench.view.extension.${group}`;
    return 'explorer';
}

function applyViews(extension: ExtensionDescription, value: unknown): Disposer {
    const welcome = list<{ view: string; contents: string; when?: string }>(extension.manifest.contributes?.viewsWelcome);
    const bag = new DisposerBag();
    for (const [group, views] of Object.entries((value ?? {}) as Record<string, ViewContribution[]>)) {
        for (const [index, view] of list<ViewContribution>(views).entries()) {
            const title = text(view.name) || view.id;
            const component =
                view.type === 'webview'
                    ? () => <ExtensionWebviewView viewId={view.id} title={title} when={view.when} />
                    : () => <ExtensionTreeView viewId={view.id} title={title} when={view.when} welcome={welcome.filter((w) => w.view === view.id)} />;
            bag.add(registerView({ id: `ext.${view.id}`, title, order: 100 + index, container: containerFor(group), icon: codicon(view.icon), component }));
            const focus = `${view.id}.focus`;
            if (!getCommand(focus)) bag.add(registerCommand({ id: focus, title: `Focus on ${title} View`, palette: false, run: () => (containerFor(group) === 'explorer' ? showSidebarView('explorer') : showSidebarView(containerFor(group))) }));
        }
    }
    return bag.dispose;
}

/** Registers the contribution points this module handles. Containers come first so views find them. */
export function registerHostContributionPoints(): void {
    registerContributionPoint('commands', applyCommands);
    registerContributionPoint('submenus', applySubmenus);
    registerContributionPoint('menus', applyMenus);
    registerContributionPoint('viewsContainers', applyContainers);
    registerContributionPoint('views', applyViews);
}
