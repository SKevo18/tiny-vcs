import * as monaco from 'monaco-editor';
import { dirtyDocuments, saveAllDocuments } from '@/editor/documents';
import { activeCodeEditor } from '@/editor/editors';
import { bus } from '@/lib/bus';
import { executeCommand, getCommand, registerCommands } from '@/lib/commands';
import { registerDefaultKeybindings } from '@/lib/keybindings';
import { basename, dirname, join, relative } from '@/lib/paths';
import { setting } from '@/lib/settings';
import { registerSettings } from '@/lib/settings-schema';
import { notify } from '@/workbench/notifications';
import { workspaceRoot } from '@/workspace';
import { exists, findUp, readText } from './fsutil';
import { activePythonInterpreter } from './python';
import { cargoPackageName, debugConfig, findTests, jsRunnerFor, type RunContext, rustLocation, type TestItem, type TestLanguage, testAtLine, testLanguage, type TestRun, testRun } from './testDetect';

const LANGUAGES = ['go', 'python', 'rust', 'php', 'javascript', 'typescript', 'javascriptreact', 'typescriptreact'];
const RUN_AT = 'testing.runTestAt';
const DEBUG_AT = 'testing.debugTestAt';
const RUN_FILE = 'testing.runFileTests';

let lastRun: TestRun | undefined;

interface TestFile {
    model: monaco.editor.ITextModel;
    path: string;
    language: TestLanguage;
    items: TestItem[];
}

function testFile(model: monaco.editor.ITextModel): TestFile | undefined {
    if (model.uri.scheme !== 'file') return undefined;
    const path = model.uri.fsPath;
    const language = testLanguage(model.getLanguageId(), basename(path));
    if (!language) return undefined;
    return { model, path, language, items: findTests(language, model.getValue()) };
}

/** Relative path with `/` separators, or the absolute path when the file lies outside `cwd`. */
function relativeTo(cwd: string, path: string): string {
    return relative(cwd, path) ?? path;
}

async function goContext(dir: string, path: string, root: string | undefined): Promise<RunContext> {
    const mod = await findUp(dir, ['go.mod'], root);
    const cwd = mod?.dir ?? dir;
    const pkg = relative(cwd, dir);
    return { cwd, file: relativeTo(cwd, path), goPackage: pkg ? `./${pkg}` : '.' };
}

async function rustContext(dir: string, path: string, root: string | undefined): Promise<RunContext> {
    let start = dir;
    for (;;) {
        const manifest = await findUp(start, ['Cargo.toml'], root);
        if (!manifest) return { cwd: root ?? dir, file: relativeTo(root ?? dir, path) };
        const crate = cargoPackageName((await readText(join(manifest.dir, 'Cargo.toml'))) ?? '');
        if (crate) {
            const location = rustLocation(relativeTo(manifest.dir, path));
            return { cwd: manifest.dir, file: relativeTo(manifest.dir, path), rustCrate: crate, rustModule: location.module, rustTarget: location.target };
        }
        const parent = dirname(manifest.dir);
        if (parent === manifest.dir) return { cwd: manifest.dir, file: relativeTo(manifest.dir, path) };
        start = parent;
    }
}

async function jsContext(dir: string, path: string, root: string | undefined): Promise<RunContext> {
    const pkg = await findUp(dir, ['package.json'], root);
    const cwd = pkg?.dir ?? root ?? dir;
    const [packageJson, bunLock] = await Promise.all([readText(join(cwd, 'package.json')), findUp(cwd, ['bun.lock', 'bun.lockb'], root)]);
    return { cwd, file: relativeTo(cwd, path), jsRunner: jsRunnerFor(packageJson, bunLock !== undefined), jsExec: bunLock ? 'bunx' : 'npx' };
}

async function phpContext(dir: string, path: string, root: string | undefined): Promise<RunContext> {
    const composer = await findUp(dir, ['composer.json'], root);
    const cwd = composer?.dir ?? root ?? dir;
    const local = await exists(join(cwd, 'vendor', 'bin', 'phpunit'));
    return { cwd, file: relativeTo(cwd, path), phpunit: local ? 'vendor/bin/phpunit' : 'phpunit' };
}

/** Finds the project folder, interpreter and runner a test file needs. */
async function runContext(language: TestLanguage, path: string): Promise<RunContext> {
    const root = workspaceRoot();
    const dir = dirname(path);
    switch (language) {
        case 'go':
            return goContext(dir, path, root);
        case 'python': {
            const cwd = root && relative(root, path) !== undefined ? root : dir;
            return { cwd, file: relativeTo(cwd, path), python: activePythonInterpreter() ?? 'python3' };
        }
        case 'rust':
            return rustContext(dir, path, root);
        case 'js':
            return jsContext(dir, path, root);
        case 'php':
            return phpContext(dir, path, root);
    }
}

async function startRun(run: TestRun): Promise<void> {
    lastRun = run;
    if (dirtyDocuments().length > 0) await saveAllDocuments();
    await executeCommand('workbench.action.terminal.new', { cwd: run.cwd, command: run.command, name: run.name });
}

async function runTests(file: TestFile, item: TestItem | undefined): Promise<void> {
    const ctx = await runContext(file.language, file.path);
    await startRun(testRun(file.language, ctx, file.items, item));
}

async function debugTest(file: TestFile, item: TestItem): Promise<void> {
    const ctx = await runContext(file.language, file.path);
    const config = debugConfig(file.language, ctx, item, dirname(file.path));
    if (!config) {
        notify.info(`Debugging ${file.language} tests is not supported. Run the test instead.`);
        return;
    }
    if (!getCommand('workbench.action.debug.start')) {
        notify.warn('The debugger is not available, so the test cannot be debugged.', { actions: [{ label: 'Run Test', run: () => void runTests(file, item) }] });
        return;
    }
    await executeCommand('workbench.action.debug.start', config);
}

/** The test file and item a lens points at, parsed again so edits since the lens was drawn count. */
function lensTarget(uri: unknown, line: unknown): { file: TestFile; item: TestItem | undefined } | undefined {
    if (typeof uri !== 'string') return undefined;
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    const file = model ? testFile(model) : undefined;
    if (!file) return undefined;
    return { file, item: typeof line === 'number' ? file.items.find((i) => i.line === line) : undefined };
}

function activeTestFile(): { file: TestFile; line: number } | undefined {
    const editor = activeCodeEditor();
    const model = editor?.getModel();
    const file = model ? testFile(model) : undefined;
    if (!file) return undefined;
    return { file, line: editor?.getPosition()?.lineNumber ?? 1 };
}

function lens(id: string, title: string, model: monaco.editor.ITextModel, line: number, item?: TestItem): monaco.languages.CodeLens {
    return { range: new monaco.Range(line, 1, line, 1), command: { id, title, arguments: item ? [model.uri.toString(), item.line] : [model.uri.toString()] } };
}

function provideLenses(model: monaco.editor.ITextModel): monaco.languages.CodeLensList {
    const file = setting<boolean>('testing.codeLens.enabled') ? testFile(model) : undefined;
    if (!file || file.items.length === 0) return { lenses: [], dispose() {} };
    const debuggable = file.language === 'go' || file.language === 'python';
    const firstLine = file.language === 'go' ? Math.max(1, model.findMatches('^package\\s', false, true, true, null, false, 1)[0]?.range.startLineNumber ?? 1) : 1;
    const lenses = [lens(RUN_FILE, '$(play) Run File Tests', model, firstLine)];
    for (const item of file.items) {
        const suite = item.kind === 'suite';
        lenses.push(lens(RUN_AT, suite ? '$(play) Run Tests' : item.kind === 'benchmark' ? '$(play) Run Benchmark' : '$(play) Run Test', model, item.line, item));
        if (debuggable && !suite) lenses.push(lens(DEBUG_AT, '$(debug-alt) Debug Test', model, item.line, item));
    }
    return { lenses, dispose() {} };
}

async function runAtCursor(): Promise<void> {
    const active = activeTestFile();
    if (!active) {
        notify.info('The active file has no tests.');
        return;
    }
    await runTests(active.file, testAtLine(active.file.items, active.line));
}

async function runCurrentFile(): Promise<void> {
    const active = activeTestFile();
    if (!active || active.file.items.length === 0) {
        notify.info('The active file has no tests.');
        return;
    }
    await runTests(active.file, undefined);
}

async function debugAtCursor(): Promise<void> {
    const active = activeTestFile();
    const item = active ? testAtLine(active.file.items, active.line) : undefined;
    if (!active || !item) {
        notify.info('There is no test at the cursor.');
        return;
    }
    await debugTest(active.file, item);
}

function registerLensCommands() {
    monaco.editor.registerCommand(RUN_AT, (_accessor, uri: unknown, line: unknown) => {
        const target = lensTarget(uri, line);
        if (target?.item) void runTests(target.file, target.item);
    });
    monaco.editor.registerCommand(DEBUG_AT, (_accessor, uri: unknown, line: unknown) => {
        const target = lensTarget(uri, line);
        if (target?.item) void debugTest(target.file, target.item);
    });
    monaco.editor.registerCommand(RUN_FILE, (_accessor, uri: unknown) => {
        const target = lensTarget(uri, undefined);
        if (target) void runTests(target.file, undefined);
    });
}

export function registerTesting(): void {
    registerSettings({
        'testing.codeLens.enabled': { type: 'boolean', default: true, description: 'Show Run Test and Debug Test above tests in Go, Python, Rust, JavaScript, TypeScript and PHP files.' },
    });
    registerCommands([
        { id: 'testing.runAtCursor', title: 'Run Test at Cursor', category: 'Test', run: () => runAtCursor() },
        { id: 'testing.debugAtCursor', title: 'Debug Test at Cursor', category: 'Test', run: () => debugAtCursor() },
        { id: 'testing.runCurrentFile', title: 'Run Tests in Current File', category: 'Test', run: () => runCurrentFile() },
        {
            id: 'testing.reRunLastRun',
            title: 'Rerun Last Run',
            category: 'Test',
            run: () => (lastRun ? startRun(lastRun) : notify.info('No test has run yet.')),
        },
    ]);
    registerDefaultKeybindings([
        { key: 'mod+; c', command: 'testing.runAtCursor', when: 'editorTextFocus' },
        { key: 'mod+; mod+c', command: 'testing.debugAtCursor', when: 'editorTextFocus' },
        { key: 'mod+; f', command: 'testing.runCurrentFile', when: 'editorTextFocus' },
        { key: 'mod+; l', command: 'testing.reRunLastRun' },
    ]);
    registerLensCommands();
    const changed = new monaco.Emitter<monaco.languages.CodeLensProvider>();
    const provider: monaco.languages.CodeLensProvider = { onDidChange: changed.event, provideCodeLenses: provideLenses };
    monaco.languages.registerCodeLensProvider(LANGUAGES, provider);
    bus.configChanged.on(() => changed.fire(provider));
}
