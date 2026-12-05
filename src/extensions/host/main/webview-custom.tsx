import type * as monaco from 'monaco-editor';
import { createSignal } from 'solid-js';
import { activateInput, activeInput, editorState, inputPath, type OpenOptions, openEditor, fileInput, closeEditor } from '../../../editor/editors';
import { registerDefaultEditorResolver } from '../../../editor/webviewEditors';
import { registerCommand } from '../../../lib/commands';
import type { Disposer } from '../../../lib/emitter';
import { globToRegExp } from '../../../lib/glob';
import { registerMenuItems } from '../../../lib/menus';
import { basename, fileUri, pathFromUri } from '../../../lib/paths';
import { notify } from '../../../workbench/notifications';
import { showQuickPick } from '../../../workbench/quickinput';
import { type ExtensionDescription, registerContributionPoint } from '../../registry';
import { fireActivationEvent } from './activation';
import type { HostConnection } from './connection';

interface CustomEditor {
    viewType: string;
    displayName: string;
    patterns: RegExp[];
    priority: 'default' | 'option';
    extensionId: string;
}

const [contributed, setContributed] = createSignal<readonly CustomEditor[]>([]);
const providers = new Map<string, HostConnection>();

function applyCustomEditors(extension: ExtensionDescription, value: unknown): Disposer {
    const entries = (Array.isArray(value) ? value : []) as { viewType?: string; displayName?: string; selector?: { filenamePattern?: string }[]; priority?: string }[];
    const editors = entries.flatMap((entry): CustomEditor[] => {
        if (!entry.viewType) return [];
        const patterns = (entry.selector ?? []).flatMap((s) => (s.filenamePattern ? [globToRegExp(s.filenamePattern, true)] : []));
        return [{ viewType: entry.viewType, displayName: entry.displayName ?? entry.viewType, patterns, priority: entry.priority === 'option' ? 'option' : 'default', extensionId: extension.id }];
    });
    setContributed((list) => [...list, ...editors]);
    return () => setContributed((list) => list.filter((editor) => !editors.includes(editor)));
}

function editorsFor(path: string): readonly CustomEditor[] {
    const normalized = path.replaceAll('\\', '/');
    return contributed().filter((editor) => editor.patterns.some((pattern) => pattern.test(normalized)));
}

/** Opens `path` in a custom editor, or shows its tab when one is open. Resolves false when the extension provides no editor. */
async function openCustomEditor(viewType: string, path: string, options: OpenOptions): Promise<boolean> {
    const resource = fileUri(path);
    for (const group of editorState.groups) {
        const open = group.inputs.find((i) => i.kind === 'webview' && i.viewType === viewType && i.resource === resource);
        if (open) {
            activateInput(group.id, open.id);
            return true;
        }
    }
    await fireActivationEvent(`onCustomEditor:${viewType}`);
    const connection = providers.get(viewType);
    if (!connection) return false;
    const groupId = options.groupId ?? editorState.activeGroupId;
    const column = editorState.groups.findIndex((g) => g.id === groupId) + 1;
    try {
        return await connection.rpc.request<boolean>('$resolveCustomEditor', crypto.randomUUID(), viewType, resource, basename(path), column);
    } catch (err) {
        notify.error(err);
        return false;
    }
}

/** Opens a file with the editor the user picks, the text editor or a custom editor that matches it. */
async function openWith(path: string) {
    const editors = editorsFor(path);
    const items = [{ label: 'Text Editor', description: 'Built-in', viewType: '' }, ...editors.map((editor) => ({ label: editor.displayName, description: editor.extensionId, viewType: editor.viewType }))];
    const picked = await showQuickPick({ placeholder: `Select editor for '${basename(path)}'`, items });
    if (!picked) return;
    const current = activeInput();
    const replacing = current && (inputPath(current) === path || (current.kind === 'webview' && current.resource === fileUri(path))) ? current : undefined;
    if (picked.viewType) {
        if (!(await openCustomEditor(picked.viewType, path, {}))) notify.info(`No editor for '${picked.label}' is available.`);
    } else {
        await openEditor(fileInput(path));
    }
    if (replacing && replacing.id !== activeInput()?.id) await closeEditor(editorState.activeGroupId, replacing.id);
}

/** The file of the active tab, a text file or the resource of a custom editor. */
function activeFile(): string | undefined {
    const input = activeInput();
    if (input?.kind === 'webview') return input.resource ? pathFromUri(input.resource) : undefined;
    return input ? inputPath(input) : undefined;
}

function resolveDefault(path: string, options: OpenOptions): Promise<boolean> | undefined {
    if (path.startsWith('untitled:')) return undefined;
    const editor = editorsFor(path).find((candidate) => candidate.priority === 'default');
    return editor ? openCustomEditor(editor.viewType, path, options) : undefined;
}

export function registerCustomEditors(): void {
    registerContributionPoint('customEditors', applyCustomEditors);
    registerDefaultEditorResolver(resolveDefault);
    registerCommand({
        id: 'workbench.action.reopenWithEditor',
        title: 'Reopen Editor With...',
        category: 'View',
        run: () => {
            const path = activeFile();
            if (path) void openWith(path);
        },
    });
    registerCommand({ id: 'explorer.openWith', title: 'Open With...', palette: false, run: (uri?: monaco.Uri) => uri && void openWith(uri.fsPath) });
    registerMenuItems('explorer/context', [{ command: 'explorer.openWith', group: 'navigation@20', when: '!explorerResourceIsFolder' }]);
}

export function installCustomEditors(connection: HostConnection): void {
    connection.rpc.handle('$registerCustomEditorProvider', (viewType: string) => providers.set(viewType, connection));
    connection.rpc.handle('$unregisterCustomEditorProvider', (viewType: string) => providers.get(viewType) === connection && providers.delete(viewType));
    connection.onDispose(() => {
        for (const [viewType, owner] of providers) if (owner === connection) providers.delete(viewType);
    });
}
