import { Emitter } from './emitter';

/** App-wide events shared between modules that must not import each other. */
export const bus = {
    /** A file was written to disk by the editor. */
    fileSaved: new Emitter<{ path: string; content: string }>(),
    /** Settings or keybindings changed. */
    configChanged: new Emitter<void>(),
    /** The text of an untitled document changed, so hot exit must store it again. */
    untitledChanged: new Emitter<void>(),
};
