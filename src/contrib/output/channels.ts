import * as monaco from 'monaco-editor';
import { createSignal } from 'solid-js';

const MAX_LINES = 20_000;

const models = new Map<string, monaco.editor.ITextModel>();
const [channels, setChannels] = createSignal<string[]>([]);
const [activeChannel, setActiveChannel] = createSignal<string | undefined>();
const [scrollLock, setScrollLock] = createSignal(false);
export { activeChannel, channels, scrollLock, setActiveChannel, setScrollLock };

/** The model holding a channel's text. Creates the channel on first use. */
export function channelModel(channel: string): monaco.editor.ITextModel {
    let model = models.get(channel);
    if (!model) {
        model = monaco.editor.createModel('', 'log', monaco.Uri.from({ scheme: 'output', path: `/${channel}` }));
        models.set(channel, model);
        setChannels((list) => [...list, channel].toSorted((a, b) => a.localeCompare(b)));
        if (!activeChannel()) setActiveChannel(channel);
    }
    return model;
}

/** Appends text to an Output channel. A trailing newline is added when missing. */
export function appendOutput(channel: string, text: string): void {
    const model = channelModel(channel);
    const line = model.getLineCount();
    const column = model.getLineMaxColumn(line);
    const value = text.endsWith('\n') ? text : `${text}\n`;
    model.applyEdits([{ range: new monaco.Range(line, column, line, column), text: value }]);
    const excess = model.getLineCount() - MAX_LINES;
    if (excess > 0) model.applyEdits([{ range: new monaco.Range(1, 1, excess + 1, 1), text: '' }]);
}

export function clearOutput(channel = activeChannel()): void {
    if (channel) models.get(channel)?.setValue('');
}
