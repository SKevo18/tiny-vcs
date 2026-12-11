import { createEffect, createRoot, on } from 'solid-js';
import { bus } from '@/lib/bus';
import { registerSettings } from '@/lib/settings-schema';
import { registerStatusItem } from '@/workbench/statusbar';
import { registerPanelView } from '@/workbench/views';
import { workspaceRoot } from '@/workspace';
import { breakpointsChanged, exceptionsChanged, loadBreakpoints, otherBreakpointsChanged } from './breakpoints';
import { registerDebugCommands } from './commands';
import { launchJsonPath } from './config';
import { clearConsole } from './console';
import { DebugConsoleView } from './DebugConsole';
import { registerDebugEditor } from './editor';
import { connectExtensionApi } from './extensionApi';
import { loadWorkspaceDebugState, reloadLaunchFile } from './launch';
import { focusedSession, sessions, stopAllSessions } from './manager';
import { registerRunView } from './RunView';
import { DebugToolbar } from './Toolbar';
import './debug.css';

function resendBreakpoints(paths: string[]) {
    for (const session of sessions()) {
        for (const path of paths) {
            session.sendBreakpoints(path).catch((err: unknown) => {
                // A session that is shutting down rejects requests, and its breakpoints no longer matter.
                console.warn('cannot update breakpoints', err);
            });
        }
    }
}

function registerViews() {
    registerRunView();
    registerPanelView({
        id: 'debug-console',
        title: 'Debug Console',
        icon: 'debug-console',
        order: 2,
        component: DebugConsoleView,
        actions: () => [{ icon: 'clear-all', title: 'Clear Console', run: clearConsole }],
    });
    registerStatusItem({
        id: 'debug.session',
        alignment: 'left',
        priority: 40,
        text: () => {
            const session = focusedSession();
            return session ? `$(debug-alt) ${session.name}` : '';
        },
        tooltip: () => 'Select and Start Debug Configuration',
        command: 'workbench.action.debug.selectandstart',
    });
}

export function activate(): void {
    registerSettings({
        'debug.adapters': {
            type: 'object',
            default: {},
            description: 'Debug adapter commands by debug type, like {"go": {"command": "/path/to/dlv"}, "debugpy": {"command": "python3", "args": ["-m", "debugpy.adapter"]}}. ${port} in args becomes a free TCP port.',
        },
    });
    registerViews();
    registerDebugCommands();
    registerDebugEditor();
    connectExtensionApi();
    breakpointsChanged.on(resendBreakpoints);
    otherBreakpointsChanged.on(() => {
        for (const session of sessions()) {
            Promise.all([session.sendFunctionBreakpoints(), session.sendDataBreakpoints()]).catch((err: unknown) => {
                // A session that is shutting down rejects requests, and its breakpoints no longer matter.
                console.warn('cannot update function or data breakpoints', err);
            });
        }
    });
    exceptionsChanged.on(() => {
        for (const session of sessions()) {
            session.sendExceptionBreakpoints().catch((err: unknown) => {
                // A session that is shutting down rejects requests, and its filters no longer matter.
                console.warn('cannot update exception breakpoints', err);
            });
        }
    });
    // Reloading the window drops the session state, so the adapters and their programs should go with it.
    window.addEventListener('pagehide', () => void stopAllSessions());
    bus.fileSaved.on(({ path }) => {
        const root = workspaceRoot();
        if (root && path === launchJsonPath(root)) void reloadLaunchFile();
    });
    createRoot(() => {
        createEffect(
            on(workspaceRoot, (root) => {
                void loadBreakpoints(root);
                void loadWorkspaceDebugState(root);
            }),
        );
        DebugToolbar();
    });
}
