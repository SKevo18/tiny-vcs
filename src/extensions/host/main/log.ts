import * as monaco from 'monaco-editor';
import { appendOutput, channelModel } from '../../../contrib/output/channels';

export const HOST_LOG = 'Extension Host';

export function appendHostLog(text: string): void {
    appendOutput(HOST_LOG, text);
}

/** Appends text as is, for `OutputChannel.append` that may write half a line. */
export function appendRaw(channel: string, text: string): void {
    const model = channelModel(channel);
    const line = model.getLineCount();
    const column = model.getLineMaxColumn(line);
    model.applyEdits([{ range: new monaco.Range(line, column, line, column), text }]);
}
