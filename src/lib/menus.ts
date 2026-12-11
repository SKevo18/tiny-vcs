import * as monaco from 'monaco-editor';
import { createSignal } from 'solid-js';
import { languageForPath } from '../editor/languages';
import type { MenuItem } from '../workbench/contextmenu';
import type { ToolbarAction } from '../workbench/ui';
import { executeCommand, getCommand } from './commands';
import { evaluateWhen } from './context';
import type { Disposer } from './emitter';
import { basename, dirname, extname } from './paths';

/** One entry of a menu like `view/item/context`, in the shape of VS Code's `contributes.menus`. */
export interface MenuEntry {
    command?: string;
    /** Id of a submenu whose own menu id holds its entries. */
    submenu?: string;
    when?: string;
    /** `navigation` and `inline` entries are icon buttons, other groups become separated sections. */
    group?: string;
    alt?: string;
}

export interface Submenu {
    id: string;
    label: string;
    icon?: string;
}

const [menus, setMenus] = createSignal<ReadonlyMap<string, readonly MenuEntry[]>>(new Map());
const submenus = new Map<string, Submenu>();

export function registerMenuItems(menuId: string, entries: readonly MenuEntry[]): Disposer {
    setMenus((current) => new Map(current).set(menuId, [...(current.get(menuId) ?? []), ...entries]));
    return () => setMenus((current) => new Map(current).set(menuId, (current.get(menuId) ?? []).filter((e) => !entries.includes(e))));
}

export function registerSubmenu(submenu: Submenu): Disposer {
    submenus.set(submenu.id, submenu);
    return () => {
        if (submenus.get(submenu.id) === submenu) submenus.delete(submenu.id);
    };
}

function groupName(entry: MenuEntry): string {
    return (entry.group ?? '').split('@')[0];
}

function groupOrder(entry: MenuEntry): number {
    return Number((entry.group ?? '').split('@')[1] ?? 0) || 0;
}

/** The entries of a menu whose `when` holds, sorted by group and order. Reactive. */
export function menuEntries(menuId: string, context?: Readonly<Record<string, unknown>>): MenuEntry[] {
    const entries = menus().get(menuId) ?? [];
    const visible = entries.filter((entry) => evaluateWhen(entry.when, context) && (entry.submenu ? true : entry.command !== undefined));
    return visible.toSorted((a, b) => {
        const ga = groupName(a);
        const gb = groupName(b);
        if (ga !== gb) return ga === 'navigation' ? -1 : gb === 'navigation' ? 1 : ga.localeCompare(gb);
        return groupOrder(a) - groupOrder(b);
    });
}

function iconName(icon: string | undefined): string | undefined {
    return icon?.replace(/^\$\((.+)\)$/, '$1');
}

function label(entry: MenuEntry): string {
    if (entry.submenu) return submenus.get(entry.submenu)?.label ?? entry.submenu;
    return getCommand(entry.command ?? '')?.title ?? entry.command ?? '';
}

/** Context menu items for a menu, with separators between groups. `args` go to every command. */
export function menuItems(menuId: string, context: Readonly<Record<string, unknown>>, args: unknown[] = [], skipNavigation = false): MenuItem[] {
    const items: MenuItem[] = [];
    let previous: string | undefined;
    for (const entry of menuEntries(menuId, context)) {
        if (groupName(entry) === 'inline' || (skipNavigation && groupName(entry) === 'navigation')) continue;
        if (previous !== undefined && groupName(entry) !== previous) items.push({ separator: true });
        previous = groupName(entry);
        if (entry.submenu) {
            items.push({ label: label(entry), submenu: menuItems(entry.submenu, context, args) });
        } else {
            const command = entry.command as string;
            items.push({ label: label(entry), icon: iconName(getCommand(command)?.icon), run: () => executeCommand(command, ...args) });
        }
    }
    return items;
}

/** Icon buttons for the entries of `group` (`navigation` for title bars, `inline` for rows). */
export function menuActions(menuId: string, context: Readonly<Record<string, unknown>>, group: 'navigation' | 'inline', args: unknown[] = []): ToolbarAction[] {
    return menuEntries(menuId, context)
        .filter((entry) => groupName(entry) === group && entry.command)
        .map((entry) => {
            const command = entry.command as string;
            return { icon: iconName(getCommand(command)?.icon) ?? 'circle-large-outline', title: label(entry), run: () => void executeCommand(command, ...args) };
        });
}

/** True when the menu has entries outside `navigation` and `inline`, which go behind a More Actions button. */
export function hasSecondaryEntries(menuId: string, context: Readonly<Record<string, unknown>>): boolean {
    return menuEntries(menuId, context).some((entry) => groupName(entry) !== 'navigation' && groupName(entry) !== 'inline');
}

type ResourceContextProvider = (path: string, isFolder: boolean) => Readonly<Record<string, unknown>>;
const resourceProviders = new Set<ResourceContextProvider>();

/** Adds keys to {@link resourceContext}, like whether a file is in a Git repository. The disposer removes the provider. */
export function registerResourceContext(provider: ResourceContextProvider): Disposer {
    resourceProviders.add(provider);
    return () => resourceProviders.delete(provider);
}

/** The context keys VS Code sets for a file or folder in menus like `explorer/context` and `editor/title`, plus those of providers. */
export function resourceContext(path: string, isFolder: boolean): Record<string, unknown> {
    const extension = extname(path);
    const context: Record<string, unknown> = {
        resource: monaco.Uri.file(path).toString(),
        resourcePath: path,
        resourceFilename: basename(path),
        resourceDirname: dirname(path),
        resourceExtname: extension ? `.${extension}` : '',
        resourceScheme: 'file',
        resourceLangId: isFolder ? '' : languageForPath(path),
        explorerResourceIsFolder: isFolder,
    };
    for (const provider of resourceProviders) Object.assign(context, provider(path, isFolder));
    return context;
}
