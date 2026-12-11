import * as monaco from 'monaco-editor';
import { executeCommand, registerCommandFallback } from '../lib/commands';
import { evaluateWhen } from '../lib/context';
import { settingsJsonSchema } from '../lib/settings-schema';
import { nativeTextField } from '../lib/textfield';
import { activeCodeEditor } from './editors';
import { installUndoHistoryLimit } from './undoHistory';

const KEYBINDINGS_SCHEMA = {
    type: 'array',
    items: {
        type: 'object',
        required: ['key', 'command'],
        properties: {
            key: { type: 'string', description: 'Key or chord, like cmd+shift+p or cmd+k cmd+s.' },
            command: { type: 'string', description: 'Command id. Prefix with - to remove a default binding.' },
            when: { type: 'string', description: 'Condition, like editorTextFocus && !editorReadonly.' },
            args: { description: 'Arguments passed to the command.' },
        },
    },
};

/** Configures Monaco's built-in JSON and TypeScript services. */
export function configureMonaco(): void {
    monaco.json.jsonDefaults.setDiagnosticsOptions({
        validate: true,
        allowComments: true,
        trailingCommas: 'ignore',
        enableSchemaRequest: false,
        schemas: [
            { uri: 'tiny-vsc://schemas/settings.json', fileMatch: ['**/User/settings.json', '**/.vscode/settings.json', '**/.tiny-vsc/settings.json'], schema: settingsJsonSchema() },
            { uri: 'tiny-vsc://schemas/keybindings.json', fileMatch: ['**/User/keybindings.json'], schema: KEYBINDINGS_SCHEMA },
        ],
    });
    const compilerOptions: monaco.typescript.CompilerOptions = {
        target: monaco.typescript.ScriptTarget.ESNext,
        module: monaco.typescript.ModuleKind.ESNext,
        moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
        jsx: monaco.typescript.JsxEmit.Preserve,
        allowJs: true,
        allowNonTsExtensions: true,
        esModuleInterop: true,
        strict: true,
        skipLibCheck: true,
    };
    for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
        defaults.setCompilerOptions(compilerOptions);
        // Without the project's node_modules the built-in service reports missing modules everywhere.
        // Syntax errors stay on, and a language server adds real type checking when installed.
        defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
    }
    installUndoHistoryLimit();
    registerCommandFallback((id, args) => {
        const edit = NATIVE_EDITS[id];
        if (edit && nativeTextField(document.activeElement)) return document.execCommand(edit);
        if (id === 'editor.action.selectAll' && evaluateWhen('terminalFocus')) {
            void executeCommand('workbench.action.terminal.selectAll');
            return true;
        }
        const editor = monaco.editor.getEditors().find((candidate) => candidate.hasTextFocus()) ?? activeCodeEditor();
        if (!editor) return false;
        const action = editor.getAction(id);
        if (action) void action.run(args[0]);
        else editor.trigger('keybinding', id, args[0] ?? null);
        editor.focus();
        return true;
    });
}

/** Menu commands that a focused text field runs itself, like the Edit menu's Undo and Select All. */
const NATIVE_EDITS: Readonly<Record<string, string>> = { undo: 'undo', redo: 'redo', 'editor.action.selectAll': 'selectAll' };
