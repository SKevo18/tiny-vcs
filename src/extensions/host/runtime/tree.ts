import type { TreeItemDto } from '../dto';
import { fromCommand } from './commands';
import { setTreeElementResolver } from './convert';
import { CancellationTokenSource, Disposable, type Event, EventEmitter } from './events';
import { initData, reportIgnored, rpc } from './host';
import { MarkdownString, ThemeIcon } from './types';
import { type IconPath, TreeItem, TreeItemCheckboxState, TreeItemCollapsibleState } from './ui-types';
import { Uri } from './uri';
import { asRelativePath } from './workspace';

export interface TreeDataProvider<T> {
    onDidChangeTreeData?: Event<T | T[] | undefined | null | void>;
    getTreeItem(element: T): TreeItem | Promise<TreeItem>;
    getChildren(element?: T): T[] | undefined | null | Promise<T[] | undefined | null>;
    getParent?(element: T): T | undefined | null | Promise<T | undefined | null>;
    resolveTreeItem?(item: TreeItem, element: T, token: unknown): TreeItem | Promise<TreeItem>;
}

export interface TreeViewOptions<T> {
    treeDataProvider: TreeDataProvider<T>;
    showCollapseAll?: boolean;
    canSelectMany?: boolean;
    manageCheckboxStateManually?: boolean;
    dragAndDropController?: unknown;
}

type Markdown = { value: string };
type Label = string | Markdown;

/** A TreeItem as extensions build it. Proposed APIs widen the label and checkbox, and plain objects stand in for the classes. */
interface ExtensionTreeItem {
    label?: Label | { label: Label; highlights?: [number, number][] };
    id?: string;
    iconPath?: IconPath;
    description?: string | boolean;
    resourceUri?: Uri;
    tooltip?: string | Markdown;
    command?: TreeItem['command'];
    collapsibleState?: TreeItemCollapsibleState;
    contextValue?: string;
    accessibilityInformation?: { label: string; role?: string };
    checkboxState?: TreeItemCheckboxState | { state: TreeItemCheckboxState; tooltip?: string; accessibilityInformation?: { label: string } };
}

function isMarkdown(value: unknown): value is Markdown {
    return value instanceof MarkdownString || (typeof value === 'object' && value !== null && typeof (value as Markdown).value === 'string');
}

function tooltipDto(tooltip: ExtensionTreeItem['tooltip']): TreeItemDto['tooltip'] {
    return isMarkdown(tooltip) ? { markdown: tooltip.value } : tooltip;
}

/** A Uri icon. Files go to the window as paths it reads, web and data URLs as they are, so GitHub avatars show. */
function iconSource(value: string | Uri, extensionPath: string): string {
    if (typeof value === 'string') return value.startsWith('/') || /^[a-zA-Z]:/.test(value) || /^(https?|data):/.test(value) ? value : `${extensionPath}/${value}`;
    return value.scheme === 'file' ? value.fsPath : value.toString(true);
}

const views = new Map<string, TreeViewHost<unknown>>();

function iconDto(icon: IconPath | undefined, extensionPath: string): TreeItemDto['icon'] {
    if (!icon) return undefined;
    if (icon instanceof ThemeIcon) return { codicon: icon.id, color: icon.color?.id };
    if (typeof icon === 'string' || icon instanceof Uri) return { light: iconSource(icon, extensionPath), dark: iconSource(icon, extensionPath) };
    if ('light' in icon) return { light: iconSource(icon.light, extensionPath), dark: iconSource(icon.dark, extensionPath) };
    return undefined;
}

function checkbox(state: ExtensionTreeItem['checkboxState']): { state?: TreeItemCheckboxState; tooltip?: string } {
    return typeof state === 'object' ? { state: state.state, tooltip: state.tooltip } : { state };
}

function folderOf(uri: Uri | undefined): string | undefined {
    if (!uri) return undefined;
    const parent = uri.with({ path: uri.path.slice(0, uri.path.lastIndexOf('/')) || '/' });
    return uri.scheme === 'file' ? asRelativePath(parent) : parent.path;
}

/** The extension that owns a tree view, found by its folder, for recording ignored options. */
function extensionIdOf(extensionPath: string): string | undefined {
    return initData().extensions.find((e) => e.path === extensionPath)?.id;
}

function basename(path: string): string {
    return path.slice(path.replace(/[\\/]+$/, '').lastIndexOf('/') + 1);
}

class TreeViewHost<T> {
    readonly #viewId: string;
    readonly #extensionPath: string;
    readonly #options: TreeViewOptions<T>;
    readonly #elements = new Map<string, T>();
    readonly #handles = new Map<T, string>();
    readonly #parents = new Map<string, string | undefined>();
    readonly #items = new Map<string, TreeItem>();
    readonly selectionChanged = new EventEmitter<{ selection: readonly T[] }>();
    readonly visibilityChanged = new EventEmitter<{ visible: boolean }>();
    readonly expanded = new EventEmitter<{ element: T }>();
    readonly collapsed = new EventEmitter<{ element: T }>();
    readonly checkboxChanged = new EventEmitter<{ items: readonly [T, TreeItemCheckboxState][] }>();
    selection: T[] = [];
    visible = false;
    readonly #subscription: Disposable | undefined;

    constructor(viewId: string, extensionPath: string, options: TreeViewOptions<T>) {
        this.#viewId = viewId;
        this.#extensionPath = extensionPath;
        this.#options = options;
        this.#subscription = options.treeDataProvider.onDidChangeTreeData?.((changed) => this.#refresh(changed));
        const extensionId = options.dragAndDropController ? extensionIdOf(extensionPath) : undefined;
        if (extensionId) reportIgnored(extensionId, 'window.createTreeView (dragAndDropController)');
    }

    get viewId(): string {
        return this.#viewId;
    }

    #refresh(changed: T | T[] | undefined | null | void) {
        const list = changed === undefined || changed === null ? undefined : Array.isArray(changed) ? changed : [changed];
        const handles = list?.map((element) => this.#handles.get(element)).filter((h): h is string => h !== undefined);
        rpc().notify('$treeRefresh', this.#viewId, list === undefined || handles?.length !== list.length ? null : handles);
    }

    async children(parentHandle: string | undefined): Promise<TreeItemDto[]> {
        const parent = parentHandle === undefined ? undefined : this.#elements.get(parentHandle);
        if (parentHandle !== undefined && parent === undefined) return [];
        const elements = (await this.#options.treeDataProvider.getChildren(parent)) ?? [];
        return Promise.all(elements.map((element, index) => this.#item(element, index, parentHandle)));
    }

    async #item(element: T, index: number, parentHandle: string | undefined): Promise<TreeItemDto> {
        const original = await this.#options.treeDataProvider.getTreeItem(element);
        // TreeItem's declared label and checkbox are narrower than what extensions pass through proposed APIs.
        const item = original as unknown as ExtensionTreeItem;
        const labelPart = typeof item.label === 'object' && !isMarkdown(item.label) ? item.label : { label: item.label };
        const rawLabel = labelPart.label;
        const label = (isMarkdown(rawLabel) ? rawLabel.value : rawLabel) ?? (item.resourceUri ? basename(item.resourceUri.path) : '');
        const handle = item.id !== undefined ? `id:${item.id}` : `${parentHandle ?? ''}/${index}:${label}`;
        const previous = this.#elements.get(handle);
        if (previous !== undefined && previous !== element) this.#handles.delete(previous);
        this.#elements.set(handle, element);
        this.#handles.set(element, handle);
        this.#parents.set(handle, parentHandle);
        this.#items.set(handle, original);
        const useFileIcon = item.resourceUri?.scheme === 'file' && (item.iconPath === undefined || item.iconPath === ThemeIcon.File || item.iconPath === ThemeIcon.Folder);
        const box = checkbox(item.checkboxState);
        return {
            handle,
            label,
            labelMarkdown: isMarkdown(rawLabel) || undefined,
            highlights: 'highlights' in labelPart ? labelPart.highlights : undefined,
            description: item.description === true ? folderOf(item.resourceUri) : item.description || undefined,
            tooltip: tooltipDto(item.tooltip),
            resolveTooltip: item.tooltip === undefined && this.#options.treeDataProvider.resolveTreeItem !== undefined,
            icon: useFileIcon ? undefined : iconDto(item.iconPath, this.#extensionPath),
            resourcePath: item.resourceUri?.scheme === 'file' ? item.resourceUri.fsPath : undefined,
            collapsibleState: (item.collapsibleState ?? TreeItemCollapsibleState.None) as 0 | 1 | 2,
            contextValue: item.contextValue,
            command: fromCommand(item.command),
            checked: box.state === undefined ? undefined : box.state === TreeItemCheckboxState.Checked,
            checkboxTooltip: box.tooltip,
            accessibilityLabel: item.accessibilityInformation?.label,
            accessibilityRole: item.accessibilityInformation?.role,
        };
    }

    /** Asks `resolveTreeItem` for the tooltip of a row the user hovers, like VS Code's lazy tooltips. */
    async resolveTooltip(handle: string): Promise<TreeItemDto['tooltip']> {
        const element = this.#elements.get(handle);
        const item = this.#items.get(handle);
        const resolve = this.#options.treeDataProvider.resolveTreeItem;
        if (element === undefined || !item || !resolve) return undefined;
        const resolved = await resolve.call(this.#options.treeDataProvider, item, element, new CancellationTokenSource().token);
        // The resolved item may carry a MarkdownString tooltip from another copy of the API classes.
        return tooltipDto((resolved ?? item).tooltip as ExtensionTreeItem['tooltip']);
    }

    element(handle: string): T | undefined {
        return this.#elements.get(handle);
    }

    acceptSelection(handles: string[]) {
        this.selection = handles.map((h) => this.#elements.get(h)).filter((e): e is T => e !== undefined);
        this.selectionChanged.fire({ selection: this.selection });
    }

    acceptExpansion(handle: string, expanded: boolean) {
        const element = this.#elements.get(handle);
        if (element !== undefined) (expanded ? this.expanded : this.collapsed).fire({ element });
    }

    async reveal(element: T, options: { select?: boolean; focus?: boolean; expand?: boolean | number } = {}) {
        const getParent = this.#options.treeDataProvider.getParent?.bind(this.#options.treeDataProvider);
        if (!getParent) throw new Error('TreeDataProvider must implement getParent to reveal elements');
        const chain: T[] = [element];
        for (let parent = await getParent(element); parent; parent = await getParent(parent)) chain.unshift(parent);
        let parentHandle: string | undefined;
        const path: string[] = [];
        for (const node of chain) {
            if (!this.#handles.has(node)) await this.children(parentHandle);
            const handle = this.#handles.get(node);
            if (!handle) return;
            path.push(handle);
            parentHandle = handle;
        }
        rpc().notify('$treeReveal', this.#viewId, path, { select: options.select !== false, focus: options.focus === true, expand: options.expand ?? false });
    }

    dispose() {
        this.#subscription?.dispose();
        views.delete(this.#viewId);
        rpc().notify('$treeDispose', this.#viewId);
    }
}

/** VS Code's `TreeView`, the object `createTreeView` returns. */
export interface TreeView<T> {
    readonly onDidChangeSelection: Event<{ selection: readonly T[] }>;
    readonly onDidChangeVisibility: Event<{ visible: boolean }>;
    readonly onDidExpandElement: Event<{ element: T }>;
    readonly onDidCollapseElement: Event<{ element: T }>;
    readonly onDidChangeCheckboxState: Event<{ items: readonly [T, TreeItemCheckboxState][] }>;
    readonly selection: readonly T[];
    readonly visible: boolean;
    readonly activeItem: T | undefined;
    message: string | undefined;
    title: string | undefined;
    description: string | undefined;
    badge: { value: number; tooltip: string } | undefined;
    reveal(element: T, options?: { select?: boolean; focus?: boolean; expand?: boolean | number }): Promise<void>;
    dispose(): void;
}

function treeViewApi<T>(host: TreeViewHost<T>): TreeView<T> {
    let message: string | undefined;
    let title: string | undefined;
    let description: string | undefined;
    let badge: { value: number; tooltip: string } | undefined;
    const update = () => rpc().notify('$treeSetInfo', host.viewId, { message, title, description, badge: badge?.value });
    return {
        onDidChangeSelection: host.selectionChanged.event,
        onDidChangeVisibility: host.visibilityChanged.event,
        onDidExpandElement: host.expanded.event,
        onDidCollapseElement: host.collapsed.event,
        onDidChangeCheckboxState: host.checkboxChanged.event,
        get selection() {
            return host.selection;
        },
        get visible() {
            return host.visible;
        },
        get activeItem() {
            return host.selection[0];
        },
        get message() {
            return message;
        },
        set message(value: string | undefined) {
            message = value;
            update();
        },
        get title() {
            return title;
        },
        set title(value: string | undefined) {
            title = value;
            update();
        },
        get description() {
            return description;
        },
        set description(value: string | undefined) {
            description = value;
            update();
        },
        get badge() {
            return badge;
        },
        set badge(value: { value: number; tooltip: string } | undefined) {
            badge = value;
            update();
        },
        reveal: (element: T, options?: { select?: boolean; focus?: boolean; expand?: boolean | number }) => host.reveal(element, options),
        dispose: () => host.dispose(),
    };
}

export function createTreeView<T>(extensionPath: string, viewId: string, options: TreeViewOptions<T>): TreeView<T> {
    if (!options?.treeDataProvider) throw new Error('Options with treeDataProvider are mandatory');
    views.get(viewId)?.dispose();
    const host = new TreeViewHost<T>(viewId, extensionPath, options);
    views.set(viewId, host as TreeViewHost<unknown>);
    rpc().notify('$registerTreeView', viewId, { showCollapseAll: options.showCollapseAll === true, canSelectMany: options.canSelectMany === true });
    return treeViewApi(host);
}

export function registerTreeDataProvider<T>(extensionPath: string, viewId: string, provider: TreeDataProvider<T>): Disposable {
    const view = createTreeView(extensionPath, viewId, { treeDataProvider: provider });
    return new Disposable(() => view.dispose());
}

/** The element behind a tree row, for commands the window runs from the row's menus. */
export function treeElement(viewId: string, handle: string): unknown {
    return views.get(viewId)?.element(handle);
}

export function installTreeHandlers(): void {
    setTreeElementResolver(treeElement);
    rpc().handle('$treeChildren', (viewId: string, parent?: string) => views.get(viewId)?.children(parent ?? undefined) ?? []);
    rpc().handle('$treeResolveTooltip', (viewId: string, handle: string) => views.get(viewId)?.resolveTooltip(handle) ?? null);
    rpc().handle('$treeSelection', (viewId: string, handles: string[]) => views.get(viewId)?.acceptSelection(handles));
    rpc().handle('$treeExpansion', (viewId: string, handle: string, expanded: boolean) => views.get(viewId)?.acceptExpansion(handle, expanded));
    rpc().handle('$treeVisibility', (viewId: string, visible: boolean) => {
        const view = views.get(viewId);
        if (!view || view.visible === visible) return;
        view.visible = visible;
        view.visibilityChanged.fire({ visible });
    });
    rpc().handle('$treeCheckbox', (viewId: string, handle: string, checked: boolean) => {
        const view = views.get(viewId);
        const element = view?.element(handle);
        if (view && element !== undefined) view.checkboxChanged.fire({ items: [[element, checked ? TreeItemCheckboxState.Checked : TreeItemCheckboxState.Unchecked]] });
    });
}

export { TreeItem };
