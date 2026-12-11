import type * as monaco from 'monaco-editor';
import { createEffect, createRoot } from 'solid-js';
import { registerEditorContribution } from '../../editor/contributions';
import { registerCommands } from '../../lib/commands';
import type { Disposer } from '../../lib/emitter';
import { registerDefaultKeybindings } from '../../lib/keybindings';
import { showSidebarView } from '../../workbench/layout';
import { registerSidebarView } from '../../workbench/views';
import { HierarchyView } from './HierarchyView';
import { clearHierarchy, currentHierarchy, setHierarchyDirection, showHierarchy } from './model';
import { addHierarchyProvider, type HierarchyDirection, type HierarchyKind, type HierarchyProvider, hierarchyProviders, providersVersion } from './registry';
import './hierarchy.css';

export type { HierarchyChild, HierarchyDirection, HierarchyItem, HierarchyKind, HierarchyNode, HierarchyProvider, HierarchyRoots } from './registry';

const VIEW_ID = 'workbench.view.references';
let viewRegistered = false;
const lastDirection: Record<HierarchyKind, HierarchyDirection> = { call: 'incoming', type: 'subtypes' };
const OTHER: Record<HierarchyDirection, HierarchyDirection> = { incoming: 'outgoing', outgoing: 'incoming', supertypes: 'subtypes', subtypes: 'supertypes' };
const TOGGLE_TITLES: Record<HierarchyDirection, string> = { incoming: 'Show Outgoing Calls', outgoing: 'Show Incoming Calls', supertypes: 'Show Subtypes', subtypes: 'Show Supertypes' };
const TOGGLE_ICONS: Record<HierarchyDirection, string> = { incoming: 'call-outgoing', outgoing: 'call-incoming', supertypes: 'type-hierarchy-sub', subtypes: 'type-hierarchy-super' };

function toggleDirection() {
    const shown = currentHierarchy();
    if (!shown) return;
    const next = OTHER[shown.direction];
    lastDirection[shown.kind] = next;
    setHierarchyDirection(next);
}

/** The References side bar view appears the first time a hierarchy shows, like VS Code's. */
function ensureView() {
    if (viewRegistered) return;
    viewRegistered = true;
    registerSidebarView({
        id: VIEW_ID,
        title: 'References',
        icon: 'references',
        order: 8,
        component: HierarchyView,
        actions: () => {
            const shown = currentHierarchy();
            return [
                ...(shown ? [{ icon: TOGGLE_ICONS[shown.direction], title: TOGGLE_TITLES[shown.direction], run: toggleDirection }] : []),
                { icon: 'clear-all', title: 'Clear', run: clearHierarchy },
            ];
        },
    });
}

async function show(kind: HierarchyKind, direction = lastDirection[kind]) {
    lastDirection[kind] = direction;
    ensureView();
    showSidebarView(VIEW_ID);
    await showHierarchy(kind, direction);
}

const CONTEXT_KEYS: Record<HierarchyKind, string> = { call: 'editorHasCallHierarchyProvider', type: 'editorHasTypeHierarchyProvider' };

const MENU: { id: string; label: string; kind: HierarchyKind; order: number }[] = [
    { id: 'references-view.showCallHierarchy', label: 'Show Call Hierarchy', kind: 'call', order: 1.5 },
    { id: 'references-view.showTypeHierarchy', label: 'Show Type Hierarchy', kind: 'type', order: 1.6 },
];

/** Editor context menu entries, shown while a provider serves the editor's document, like VS Code's context keys. */
function attachEditor(codeEditor: monaco.editor.ICodeEditor): Disposer {
    if (!('addAction' in codeEditor)) return () => undefined;
    const editor = codeEditor as monaco.editor.IStandaloneCodeEditor;
    const keys = { call: editor.createContextKey<boolean>(CONTEXT_KEYS.call, false), type: editor.createContextKey<boolean>(CONTEXT_KEYS.type, false) };
    const actions = MENU.map((entry) =>
        editor.addAction({ id: `tiny-vsc.${entry.id}`, label: entry.label, contextMenuGroupId: 'navigation', contextMenuOrder: entry.order, precondition: CONTEXT_KEYS[entry.kind], run: () => void show(entry.kind) }),
    );
    return createRoot((dispose) => {
        const update = () => {
            const model = editor.getModel();
            keys.call.set(model ? hierarchyProviders('call', model).length > 0 : false);
            keys.type.set(model ? hierarchyProviders('type', model).length > 0 : false);
        };
        createEffect(() => {
            providersVersion();
            update();
        });
        const subscriptions = [editor.onDidChangeModel(update), editor.onDidChangeModelLanguage(update)];
        return () => {
            for (const action of actions) action.dispose();
            for (const subscription of subscriptions) subscription.dispose();
            dispose();
        };
    });
}

let installed = false;

/** Commands, the Shift+Alt+H keybinding and editor menu entries, added once the first provider registers. */
function install() {
    if (installed) return;
    installed = true;
    registerCommands([
        { id: 'references-view.showCallHierarchy', title: 'Show Call Hierarchy', category: 'Calls', run: () => show('call') },
        { id: 'editor.showIncomingCalls', title: 'Show Incoming Calls', category: 'Calls', run: () => show('call', 'incoming') },
        { id: 'editor.showOutgoingCalls', title: 'Show Outgoing Calls', category: 'Calls', run: () => show('call', 'outgoing') },
        { id: 'references-view.showTypeHierarchy', title: 'Show Type Hierarchy', category: 'Types', run: () => show('type') },
        { id: 'editor.showSupertypes', title: 'Show Supertypes', category: 'Types', run: () => show('type', 'supertypes') },
        { id: 'editor.showSubtypes', title: 'Show Subtypes', category: 'Types', run: () => show('type', 'subtypes') },
    ]);
    registerDefaultKeybindings([{ key: 'shift+alt+h', command: 'references-view.showCallHierarchy', when: 'editorTextFocus' }]);
    registerEditorContribution(attachEditor);
}

/** Adds a call or type hierarchy provider for the References view, from an extension or a language server. */
export function registerHierarchyProvider(kind: HierarchyKind, selector: monaco.languages.LanguageSelector, provider: HierarchyProvider): Disposer {
    install();
    return addHierarchyProvider(kind, selector, provider);
}
