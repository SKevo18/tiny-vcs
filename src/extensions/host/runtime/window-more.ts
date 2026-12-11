import { editors, type TextEditor } from './editors';
import { EventEmitter } from './events';
import { reportIgnored } from './host';
import { TabInputText, ViewColumn } from './ui-types';
import type { Uri } from './uri';

interface Tab {
    readonly label: string;
    readonly group: TabGroup;
    readonly input: TabInputText;
    readonly isActive: boolean;
    readonly isDirty: boolean;
    readonly isPinned: boolean;
    readonly isPreview: boolean;
}

interface TabGroup {
    readonly isActive: boolean;
    readonly viewColumn: ViewColumn;
    readonly activeTab: Tab | undefined;
    readonly tabs: readonly Tab[];
}

function buildGroups(): TabGroup[] {
    const active = editors.active;
    const byColumn = Map.groupBy(editors.visible, (editor) => editor.viewColumn || ViewColumn.One);
    return [...byColumn.entries()]
        .toSorted(([a], [b]) => a - b)
        .map(([viewColumn, list]) => {
            const tabs: Tab[] = [];
            const group: TabGroup = {
                isActive: list.some((editor) => editor === active) || (!active && viewColumn === ViewColumn.One),
                viewColumn,
                get activeTab() {
                    return tabs.find((tab) => tab.isActive) ?? tabs[0];
                },
                tabs,
            };
            for (const editor of list) tabs.push(tabOf(editor, group, editor === active));
            return group;
        });
}

function tabOf(editor: TextEditor, group: TabGroup, isActive: boolean): Tab {
    const uri: Uri = editor.document.uri;
    return { label: uri.path.slice(uri.path.lastIndexOf('/') + 1), group, input: new TabInputText(uri), isActive, isDirty: editor.document.isDirty, isPinned: false, isPreview: false };
}

/**
 * VS Code's `window.tabGroups`, built from the visible text editors, one group per view column. Tabs that are
 * open but not visible are not listed, and `close` is accepted without closing anything.
 */
export function createTabGroups(extensionId: string) {
    const groupsChanged = new EventEmitter<{ opened: readonly TabGroup[]; closed: readonly TabGroup[]; changed: readonly TabGroup[] }>();
    const tabsChanged = new EventEmitter<{ opened: readonly Tab[]; closed: readonly Tab[]; changed: readonly Tab[] }>();
    const fire = () => {
        const all = buildGroups();
        groupsChanged.fire({ opened: [], closed: [], changed: all });
        tabsChanged.fire({ opened: [], closed: [], changed: all.flatMap((group) => group.tabs) });
    };
    editors.onDidChangeVisible.event(fire);
    editors.onDidChangeActive.event(fire);
    return {
        get all() {
            return buildGroups();
        },
        get activeTabGroup() {
            const all = buildGroups();
            return all.find((group) => group.isActive) ?? all[0] ?? { isActive: true, viewColumn: ViewColumn.One, activeTab: undefined, tabs: [] };
        },
        onDidChangeTabGroups: groupsChanged.event,
        onDidChangeTabs: tabsChanged.event,
        close: async () => {
            reportIgnored(extensionId, 'window.tabGroups.close');
            return false;
        },
    };
}
