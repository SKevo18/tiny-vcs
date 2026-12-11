import { activeCodeEditor, activeInput } from '@/editor/editors';
import { registerCommands } from '@/lib/commands';
import { registerDefaultKeybindings } from '@/lib/keybindings';
import { showPanelView, showSidebarView } from '@/workbench/layout';
import { notify } from '@/workbench/notifications';
import { editBreakpoint, editFunctionBreakpointName } from './breakpointInput';
import { breakpointsActive, removeAllBreakpoints, setBreakpointsActive, toggleBreakpoint } from './breakpoints';
import { addConfiguration, openLaunchJson } from './config';
import { clearConsole } from './console';
import { evaluateInRepl } from './DebugConsole';
import { addWatch, pickConfig, reloadLaunchFile, selectedConfig } from './launch';
import { disconnectSession, focusedSession, pause, restartSession, resume, runToLine, startDebugging, stopSession } from './manager';

const CATEGORY = 'Debug';

function cursorLocation(): { path: string; line: number } | undefined {
    const input = activeInput();
    const line = activeCodeEditor()?.getPosition()?.lineNumber;
    if (input?.kind !== 'file' || !line || input.path.startsWith('untitled:')) return undefined;
    return { path: input.path, line };
}

/** The selected text, or the word under the cursor when nothing is selected. */
function selectionOrWord(): string | undefined {
    const editor = activeCodeEditor();
    const model = editor?.getModel();
    const selection = editor?.getSelection();
    if (!model || !selection) return undefined;
    if (!selection.isEmpty()) return model.getValueInRange(selection);
    return model.getWordAtPosition(selection.getPosition())?.word;
}

async function start(noDebug: boolean) {
    if (!noDebug && focusedSession()?.state() === 'stopped') return resume('continue');
    await reloadLaunchFile();
    const config = selectedConfig() ?? (await pickConfig());
    if (config) await startDebugging(config, noDebug);
}

function withLocation(run: (path: string, line: number) => unknown) {
    return () => {
        const location = cursorLocation();
        if (location) return run(location.path, location.line);
        notify.info('Open a file to place a breakpoint.');
        return undefined;
    };
}

export function registerDebugCommands(): void {
    registerCommands([
        { id: 'workbench.view.debug', title: 'Show Run and Debug', category: 'View', run: () => showSidebarView('debug') },
        { id: 'workbench.debug.action.toggleRepl', title: 'Debug Console', category: 'View', run: () => showPanelView('debug-console', true) },
        { id: 'workbench.action.debug.start', title: 'Start Debugging', category: CATEGORY, icon: 'debug-start', run: () => start(false) },
        { id: 'workbench.action.debug.run', title: 'Run Without Debugging', category: CATEGORY, run: () => start(true) },
        { id: 'workbench.action.debug.selectandstart', title: 'Select and Start Debugging', category: CATEGORY, run: async () => {
            const config = await pickConfig('Select a configuration to start debugging');
            if (config) await startDebugging(config);
        } },
        { id: 'workbench.action.debug.stop', title: 'Stop', category: CATEGORY, icon: 'debug-stop', when: 'inDebugMode', run: () => stopSession() },
        { id: 'workbench.action.debug.disconnect', title: 'Disconnect', category: CATEGORY, icon: 'debug-disconnect', when: 'inDebugMode', run: () => disconnectSession() },
        { id: 'workbench.action.debug.restart', title: 'Restart', category: CATEGORY, icon: 'debug-restart', when: 'inDebugMode', run: () => restartSession() },
        { id: 'workbench.action.debug.continue', title: 'Continue', category: CATEGORY, icon: 'debug-continue', when: 'inDebugMode', run: () => resume('continue') },
        { id: 'workbench.action.debug.pause', title: 'Pause', category: CATEGORY, icon: 'debug-pause', when: 'inDebugMode', run: pause },
        { id: 'workbench.action.debug.stepOver', title: 'Step Over', category: CATEGORY, icon: 'debug-step-over', when: 'inDebugMode', run: () => resume('next') },
        { id: 'workbench.action.debug.stepInto', title: 'Step Into', category: CATEGORY, icon: 'debug-step-into', when: 'inDebugMode', run: () => resume('stepIn') },
        { id: 'workbench.action.debug.stepOut', title: 'Step Out', category: CATEGORY, icon: 'debug-step-out', when: 'inDebugMode', run: () => resume('stepOut') },
        { id: 'workbench.action.debug.configure', title: "Open 'launch.json'", category: CATEGORY, icon: 'gear', run: openLaunchJson },
        { id: 'debug.addConfiguration', title: 'Add Configuration...', category: CATEGORY, run: async () => {
            await addConfiguration();
            await reloadLaunchFile();
        } },
        { id: 'editor.debug.action.toggleBreakpoint', title: 'Toggle Breakpoint', category: CATEGORY, run: withLocation(toggleBreakpoint) },
        { id: 'editor.debug.action.conditionalBreakpoint', title: 'Add Conditional Breakpoint...', category: CATEGORY, run: withLocation((path, line) => editBreakpoint(path, line, 'condition')) },
        { id: 'editor.debug.action.addLogPoint', title: 'Add Logpoint...', category: CATEGORY, run: withLocation((path, line) => editBreakpoint(path, line, 'logMessage')) },
        { id: 'editor.debug.action.runToCursor', title: 'Run to Cursor', category: CATEGORY, when: "debugState == 'stopped'", run: withLocation(runToLine) },
        { id: 'workbench.debug.viewlet.action.addFunctionBreakpointAction', title: 'Add Function Breakpoint', category: CATEGORY, run: () => editFunctionBreakpointName() },
        { id: 'workbench.debug.viewlet.action.removeAllBreakpoints', title: 'Remove All Breakpoints', category: CATEGORY, run: removeAllBreakpoints },
        { id: 'workbench.debug.viewlet.action.toggleBreakpointsActivatedAction', title: 'Toggle Activate Breakpoints', category: CATEGORY, run: () => setBreakpointsActive(!breakpointsActive()) },
        { id: 'debug.addToWatchExpressions', title: 'Add to Watch', category: CATEGORY, run: () => {
            const text = selectionOrWord();
            if (text) addWatch(text);
        } },
        { id: 'editor.debug.action.selectionToRepl', title: 'Evaluate in Debug Console', category: CATEGORY, when: 'inDebugMode', run: async () => {
            const text = selectionOrWord();
            if (!text) return;
            showPanelView('debug-console');
            await evaluateInRepl(text);
        } },
        { id: 'workbench.debug.panel.action.clearReplAction', title: 'Clear Console', category: CATEGORY, run: clearConsole },
    ]);
    registerDefaultKeybindings([
        { key: 'f5', command: 'workbench.action.debug.start', when: '!inDebugMode' },
        { key: 'f5', command: 'workbench.action.debug.continue', when: "inDebugMode && debugState == 'stopped'" },
        { key: 'ctrl+f5', command: 'workbench.action.debug.run', when: '!inDebugMode' },
        { key: 'f6', command: 'workbench.action.debug.pause', when: "inDebugMode && debugState == 'running'" },
        { key: 'f10', command: 'workbench.action.debug.stepOver', when: "debugState == 'stopped'" },
        { key: 'f11', command: 'workbench.action.debug.stepInto', when: "debugState == 'stopped'" },
        { key: 'shift+f11', command: 'workbench.action.debug.stepOut', when: "debugState == 'stopped'" },
        { key: 'shift+f5', command: 'workbench.action.debug.stop', when: 'inDebugMode' },
        { key: 'mod+shift+f5', command: 'workbench.action.debug.restart', when: 'inDebugMode' },
        { key: 'f9', command: 'editor.debug.action.toggleBreakpoint', when: 'editorTextFocus' },
        { key: 'mod+shift+d', command: 'workbench.view.debug' },
        { key: 'mod+shift+y', command: 'workbench.debug.action.toggleRepl' },
    ]);
}
