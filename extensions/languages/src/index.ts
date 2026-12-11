import type * as monaco from 'monaco-editor';
import { lintMarkdownText, registerMarkdownlint } from './markdownlint';
import { activePythonInterpreter, registerPython } from './python';
import { registerTesting } from './testing';
import { registerYara } from './yara';

/** The API other extensions get from `getExtensionExports('tiny-vsc.languages')`. */
export interface LanguagesApi {
    activePythonInterpreter(): string | undefined;
    /** markdownlint markers for a Markdown file's text, with the settings and config files that apply to `path`. */
    lintMarkdown(path: string, text: string): Promise<monaco.editor.IMarkerData[]>;
}

/** Built-in YARA highlighting, markdownlint, Python interpreter selection and test CodeLens. */
export function activate(): LanguagesApi {
    registerYara();
    registerMarkdownlint();
    registerPython();
    registerTesting();
    return { activePythonInterpreter, lintMarkdown: lintMarkdownText };
}
