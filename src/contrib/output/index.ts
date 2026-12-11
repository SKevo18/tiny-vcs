import { registerCommands } from '../../lib/commands';
import { showPanelView } from '../../workbench/layout';
import { showQuickPick } from '../../workbench/quickinput';
import { registerPanelView } from '../../workbench/views';
import { activeChannel, appendOutput, channelModel, channels, clearOutput, scrollLock, setActiveChannel, setScrollLock } from './channels';
import { OutputView } from './Output';
import './output.css';

export { appendOutput, clearOutput };

/** Shows the Output panel with the given channel selected. */
export function showOutput(channel?: string): void {
    if (channel) {
        channelModel(channel);
        setActiveChannel(channel);
    }
    showPanelView('output');
}

async function pickChannel() {
    const picked = await showQuickPick({
        placeholder: 'Select an output channel',
        items: channels().map((label) => ({ label, icon: label === activeChannel() ? 'check' : 'blank' })),
    });
    if (picked) setActiveChannel(picked.label);
    return picked !== undefined;
}

export function register(): void {
    registerPanelView({
        id: 'output',
        title: 'Output',
        icon: 'output',
        order: 1,
        component: OutputView,
        actions: () => [
            { icon: 'list-selection', title: `Output Channel: ${activeChannel() ?? 'none'}`, run: () => void pickChannel() },
            { icon: 'clear-all', title: 'Clear Output', run: () => clearOutput() },
            { icon: scrollLock() ? 'lock' : 'unlock', title: 'Turn Auto Scrolling Off/On', checked: scrollLock, run: () => setScrollLock(!scrollLock()) },
        ],
    });
    registerCommands([
        {
            id: 'workbench.action.output.show',
            title: 'Show Output Channel...',
            category: 'Output',
            run: async (channel?: string) => {
                if (channel || (await pickChannel())) showOutput(channel);
            },
        },
        { id: 'workbench.output.action.clearOutput', title: 'Clear Output', category: 'Output', run: () => clearOutput() },
    ]);
}
