import * as monaco from 'monaco-editor';
import { openFile } from '@/editor/editors';
import { registerCommands } from '@/lib/commands';
import { registerDefaultKeybindings } from '@/lib/keybindings';
import { registerSettings } from '@/lib/settings-schema';
import { showSidebarView } from '@/workbench/layout';
import { showQuickPick } from '@/workbench/quickinput';
import { registerExplorerSection } from '@/views/explorer/Explorer';
import { channels } from '@/contrib/output/channels';
import { showOutput } from '@/contrib/output';
import { installLifecycle } from './lifecycle';
import { clientList, restartClient, stopAll } from './manager';
import { expandOutline, OutlineSection } from './outline/Outline';
import { registerProblems } from './problems';
import { installProviders } from './providers';
import { installPullDiagnostics } from './pull';
import { registerLanguageStatus } from './status';
import { registerWorkspaceSymbols } from './symbols';
import './lsp.css';

async function pickClient(placeholder: string) {
    const picked = await showQuickPick({
        placeholder,
        items: clientList().map((client) => ({ label: client.name, description: client.root, detail: client.state(), icon: 'server-process' })),
    });
    return picked ? clientList().find((c) => c.name === picked.label && c.root === picked.description) : undefined;
}

/** Monaco asks this to open a definition or reference in another file. */
function registerOpener() {
    monaco.editor.registerEditorOpener({
        openCodeEditor(source, resource, selectionOrPosition) {
            if (resource.scheme !== 'file' || source.getModel()?.uri.toString() === resource.toString()) return false;
            const range = selectionOrPosition && 'startLineNumber' in selectionOrPosition ? selectionOrPosition : undefined;
            const position = selectionOrPosition && 'lineNumber' in selectionOrPosition ? selectionOrPosition : undefined;
            const selection = range
                ? { line: range.startLineNumber, column: range.startColumn, endLine: range.endLineNumber, endColumn: range.endColumn }
                : position
                  ? { line: position.lineNumber, column: position.column }
                  : undefined;
            void openFile(resource.fsPath, { selection });
            return true;
        },
    });
}

function registerLspCommands() {
    registerCommands([
        {
            id: 'lsp.restart',
            title: 'Restart Language Server...',
            category: 'Language Server',
            run: async () => {
                const client = await pickClient('Select a language server to restart');
                if (client) await restartClient(client);
            },
        },
        {
            id: 'lsp.showLog',
            title: 'Show Language Server Log...',
            category: 'Language Server',
            run: async () => {
                const names = channels().filter((c) => clientList().some((client) => c === client.name || c === `${client.name} (trace)`));
                const picked = await showQuickPick({ placeholder: 'Select a language server log', items: names.map((label) => ({ label, icon: 'output' })) });
                if (picked) showOutput(picked.label);
            },
        },
        { id: 'lsp.stopAll', title: 'Stop All Language Servers', category: 'Language Server', run: () => stopAll() },
        {
            id: 'outline.focus',
            title: 'Focus on Outline View',
            category: 'Explorer',
            run: () => {
                showSidebarView('explorer');
                expandOutline();
            },
        },
    ]);
}

export function activate(): void {
    registerDefaultKeybindings([
        { key: 'mod+shift+m', command: 'workbench.actions.view.problems' },
        { key: 'f8', command: 'editor.action.marker.nextInFiles', when: 'editorFocus' },
        { key: 'shift+f8', command: 'editor.action.marker.prevInFiles', when: 'editorFocus' },
    ]);
    registerSettings({
        'lsp.trace.server': { type: 'string', default: 'off', description: 'Log the messages between Tiny VSC and language servers to an Output channel.', enum: ['off', 'messages', 'verbose'] },
    });
    registerExplorerSection({ id: 'outline', title: 'OUTLINE', order: 10, icon: 'list-tree', component: OutlineSection });
    registerProblems();
    registerLanguageStatus();
    registerWorkspaceSymbols();
    registerLspCommands();
    registerOpener();
    installProviders();
    installPullDiagnostics();
    installLifecycle();
}
