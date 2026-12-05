import * as monaco from 'monaco-editor';
import { registerCommandFallback } from '../lib/commands';
import { settingsJsonSchema } from '../lib/settings-schema';
import { activeCodeEditor } from './editors';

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
    registerCommandFallback((id, args) => {
        const editor = activeCodeEditor();
        if (!editor) {
            if (id === 'undo' || id === 'redo') return document.execCommand(id);
            return false;
        }
        const action = editor.getAction(id);
        if (action) void action.run(args[0]);
        else editor.trigger('keybinding', id, args[0] ?? null);
        editor.focus();
        return true;
    });
}
