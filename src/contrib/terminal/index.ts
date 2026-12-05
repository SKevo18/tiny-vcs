import { executeCommand } from '../../lib/commands';
import { createEffect, createRoot, untrack } from 'solid-js';
import { currentTheme } from '../../theme/theme';
import { registerPanelView } from '../../workbench/views';
import { registerTerminalCommands } from './commands';
import { terminalOptions } from './config';
import { installPtyRouting } from './instance';
import { activeTerminal, allTerminals, loadShellName } from './state';
import './terminal.css';
import { TerminalView } from './TerminalView';

/** Re-applies fonts, colors and cursor settings to open terminals when settings or the theme change. */
function watchOptions() {
    createRoot(() => {
        createEffect(() => {
            currentTheme();
            const options = terminalOptions();
            untrack(() => {
                for (const terminal of allTerminals()) terminal.applyOptions(options);
            });
        });
    });
}

export function register(): void {
    installPtyRouting();
    loadShellName().catch((err: unknown) => {
        // Without the login shell name new terminals are just titled "terminal", which is fine.
        console.warn('cannot read the login shell', err);
    });
    registerTerminalCommands();
    registerPanelView({
        id: 'terminal',
        title: 'Terminal',
        icon: 'terminal',
        order: 3,
        component: TerminalView,
        actions: () => [
            { icon: 'add', title: 'New Terminal', run: () => void executeCommand('workbench.action.terminal.new') },
            { icon: 'split-horizontal', title: 'Split Terminal', run: () => void executeCommand('workbench.action.terminal.split') },
            { icon: 'trash', title: 'Kill Terminal', run: () => void executeCommand('workbench.action.terminal.kill'), hidden: () => !activeTerminal() },
        ],
    });
    watchOptions();
}
