# VS Code extensions

Tiny VSC runs extensions written for VS Code. It implements part of the `vscode` API, so extensions
that stick to that part work without changes.

## How extensions run

| Entry point in `package.json` | Host | Notes |
| --- | --- | --- |
| `browser` | A Web Worker, one per extension | Code is read through the core and runs from a `blob:` worker, which the production CSP allows. The bundle may only `require('vscode')`. |
| `main` only | One Node.js process for all such extensions | Tiny VSC uses the `node` on your login shell `PATH`. Install Node.js 20 or newer. `require('vscode')` is served by a `Module._load` hook. |
| neither | none | Declarative extensions (themes, grammars, snippets) need no host. |

An extension with both entries runs in the worker. Output of the hosts, including `console.log` of
extensions and activation errors, goes to the **Extension Host** Output channel.

Activation follows VS Code 1.74+. Supported events are `*`, `onStartupFinished`, `onLanguage:<id>`
(and bare `onLanguage`), `onCommand:<id>`, `onView:<id>` and `workspaceContains:<glob>`, which uses
the file index. Contributed commands and views activate their extension implicitly, and so do contributed languages.
`onUri`, `onWebviewPanel`, `onDebug*`, `onFileSystem`, `onTaskType` and other events never fire.

## Installing

Extensions live in `<data dir>/extensions/<publisher>.<name>-<version>/`, the folder that holds the
extension's `package.json`. On macOS that is `~/Library/Application Support/Tiny VSC/State/extensions`.
The Extensions view installs from Open VSX, a `.vsix` or a folder, and the new extension runs at once. To install by
hand, download a `.vsix` (a zip), for example
`https://open-vsx.org/api/<publisher>/<name>/<version>/file/<publisher>.<name>-<version>.vsix`,
unpack its `extension/` folder into that directory and reload the window, because the folder is read at startup.

## Enabling, disabling, updating and uninstalling

Changes to installed extensions apply without a window reload, the way VS Code restarts only its extension host.

| Extension | What happens |
| --- | --- |
| Declarative | Its languages, grammars, snippets, themes, settings and keybindings come and go at once. Open files switch language unless one was picked by hand, and a removed active theme falls back to Dark+ while the setting stays. |
| Web | Its worker stops and everything it registered in the window goes away, like commands, providers, tree data, status bar items and diagnostics. Enabling or updating starts a new worker. |
| Node | When it is the only extension in the Node host, the host stops. Otherwise its old code keeps running and the Extensions view offers **Restart Extensions**, which restarts the Node host without the change. Its contributions are gone at once either way. |

**Developer: Restart Extension Host** restarts every host. When a host exits on its own, its extensions show as
failed and a notification offers the same restart.

Built-in extensions run inside the window. Turning one on or off still needs **Reload Window**.

## Updates and extension health

The Extensions view badge counts only the extensions you should look at, and its tooltip says why:

- installed extensions with a newer release on Open VSX, which get an **Update to x.y.z** button
- extensions VS Code's marketplace flags as malicious, shown in red with an **Uninstall** button. Tiny VSC never removes or disables them on its own.
- deprecated extensions, flagged by Open VSX or VS Code, with a warning that opens the replacement's Open VSX page
- built-in or installed extensions that failed, miss a dependency, have a disabled dependency or wait for a restart

Tiny VSC checks Open VSX and VS Code's control list 30 seconds after startup once the window is idle, every 12 hours,
and when the Extensions view opens with a check older than an hour. `extensions.autoCheckUpdates` turns the background
checks off. **Check for Extension Updates** runs one at once, and **Update All Extensions** (also in the view title
while updates exist) installs every update live. Updates compare versions like semver, and a release Open VSX marks as
pre-release is never offered. Extensions Open VSX does not have, such as local or imported ones, get no update.

Clicking the Missing dependency or Dependency disabled state, or the row's Show Dependencies button, opens the
extension's Dependencies tab. It lists every `extensionDependencies` entry with an Enable button for a disabled one and
an Install button for a missing one that Open VSX has. The dependent extension starts as soon as its dependencies run.
A dependency on an extension built into VS Code, like `vscode.git`, stays missing. Tiny VSC cannot install it, and its
own Git support does not offer that extension's API.

## Runtime contribution points

| Point | Support |
| --- | --- |
| `commands` | Palette entries with title, category and `$(codicon)` icons. `enablement` hides the command from the palette when false. |
| `menus` | `commandPalette` (`when`, `"false"` hides), `view/title`, `view/item/context` (including `inline`), `editor/context` (Monaco context menu, `resourceLangId` maps to `editorLangId`), `editor/title` (icons and More Actions), `explorer/context` (with the uri and selected uris) and `scm/title`. |
| `submenus` | Nested context menu entries. |
| `viewsContainers` | `activitybar` and `panel`. Only `$(codicon)` icons show, SVG icons fall back to a generic icon. |
| `views` | Tree views rendered by Tiny VSC, `when` honored. Views for `explorer` and for built-in containers that do not exist in Tiny VSC (`scm`, `debug`, `test`) appear in the Explorer. Webview views show a placeholder. |
| `viewsWelcome` | Shown in empty tree views. Lines that are only a `[label](command:id)` link become buttons. |

`configuration`, `keybindings`, `languages`, `grammars`, `snippets` and `themes` are applied by the
extension platform, see `src/extensions/contributions`.

## API coverage

Unimplemented members of a namespace throw `Not supported in Tiny VSC yet: vscode.<namespace>.<member>`.
An error during `activate` marks the extension as failed in the Extensions view with that message.
Registration functions that Tiny VSC can safely ignore return a Disposable, do nothing, and are logged
to the Extension Host channel. `ignoredApis(id)` in `src/extensions/host/main` lists them per extension.

### commands

`registerCommand`, `registerTextEditorCommand`, `executeCommand` (extension commands, Tiny VSC commands,
Monaco actions, `setContext` and `vscode.open`), `getCommands`.

### window

Works: `showInformationMessage`/`Warning`/`Error` with items and `modal`, `showQuickPick` (strings or
items, `canPickMany`, separators), `showInputBox` (validation runs on accept and reopens the box),
`createQuickPick` (items may arrive while `busy`, accept, hide, value and active events),
`createInputBox`, `createOutputChannel` (also `{ log: true }`), `createStatusBarItem`,
`setStatusBarMessage`, `withProgress` (shown as a status bar spinner), `activeTextEditor`,
`visibleTextEditors` and their change events, selection events, visible range events, `showTextDocument`,
`createTextEditorDecorationType` with `setDecorations` (colors, borders, `before`/`after` text,
whole line, overview ruler, hover messages), `TextEditor.edit`, `insertSnippet`, `revealRange`,
`selections`, `createTreeView` and `registerTreeDataProvider` (TreeItem labels, descriptions, tooltips,
ThemeIcons, icon files, resource URIs with file icons, collapsible state, commands, context values,
checkboxes, refresh events, `reveal`, selection, expansion and visibility events, `message`, `title`,
`description`, `badge`), `createTerminal` (name and cwd, `sendText`, `show`, `dispose`),
`showOpenDialog`, `showSaveDialog`, `showWorkspaceFolderPick`, `activeColorTheme`, `state`.

Ignored: `registerUriHandler`, `registerWebviewViewProvider`, `registerWebviewPanelSerializer`,
`registerCustomEditorProvider`, `registerFileDecorationProvider`, `registerTerminalLinkProvider`,
`registerTerminalProfileProvider`.

Not supported: `createWebviewPanel`, `tabGroups`, extension pseudoterminals, `showNotebookDocument`.

### workspace

Works: `workspaceFolders`, `rootPath`, `name`, `getConfiguration` (`get`, `has`, `inspect`, `update`
to user or workspace settings, language sections, values readable as properties),
`onDidChangeConfiguration` with `affectsConfiguration`, `fs` (`readFile`, `writeFile`, `stat`,
`readDirectory`, `createDirectory`, `delete`, `rename`, `copy`, errors as `FileSystemError`),
`openTextDocument` (path, Uri, or `{ language, content }`), `textDocuments` and the open, change,
close and save events, `applyEdit` (text edits, also in closed files, and file operations),
`findFiles` (uses the file index), `createFileSystemWatcher` (from the core's file watcher),
`saveAll`, `getWorkspaceFolder`, `asRelativePath`, `isTrusted` (always true).

Ignored: `registerTextDocumentContentProvider`, `registerFileSystemProvider`, `registerTaskProvider`,
`registerNotebookSerializer`. `onWillSaveTextDocument` and the file operation events never fire.

### languages

Providers become Monaco providers: completion (with resolve), hover, definition, declaration, type
definition, implementation, references, document symbols, document highlights, code actions (edits
are applied through Tiny VSC so they can touch closed files), code lenses (with resolve), document
and range formatting, on-type formatting, rename (with prepare), signature help, folding ranges,
inlay hints, document links, colors and color presentations, selection ranges. Also
`createDiagnosticCollection` (Monaco markers, kept for files that open later), `getDiagnostics` (this
host's collections only), `getLanguages`, `setTextDocumentLanguage`, `match`,
`setLanguageConfiguration` and a basic `createLanguageStatusItem`.

Ignored: semantic tokens, inline completions, call and type hierarchy, linked editing, evaluatable
expressions, inline values, workspace symbols, drop and paste edits.

### env, extensions, l10n

`env`: `appName` (Tiny VSC), `appRoot`, `appHost`, `language`, `machineId`, `sessionId`,
`uriScheme` (`tiny-vsc`), `shell`, `uiKind`, `clipboard`, `openExternal`, `asExternalUri`,
`remoteName` (undefined), telemetry off.
`extensions`: `getExtension`, `all`. Exports are only visible between extensions in the same host,
so Node extensions see each other, and web extensions only themselves.
`l10n.t` fills `{0}` and `{name}` placeholders without translations.

### ExtensionContext

`subscriptions`, `globalState` and `workspaceState` (Mementos with `get`, `update`, `keys`,
`setKeysForSync`, persisted in Tiny VSC's state store), `secrets` (stored in the same store, not in
the OS keychain), `extensionUri`, `extensionPath`, `asAbsolutePath`, `storageUri`,
`globalStorageUri`, `logUri` (Tiny VSC does not create these folders, like VS Code),
`extensionMode` (Production), `extension`, a no-op `environmentVariableCollection`.

### Classes and enums

`Uri` (VS Code's parsing, formatting and `fsPath`), `Position`, `Range`, `Selection`, `Location`,
`Diagnostic`, `DiagnosticSeverity`, `DiagnosticRelatedInformation`, `DiagnosticTag`, `TextEdit`,
`SnippetTextEdit`, `WorkspaceEdit`, `SnippetString`, `MarkdownString`, `CompletionItem`,
`CompletionItemKind`, `CompletionList`, `Hover`, `SymbolInformation`, `DocumentSymbol`, `SymbolKind`,
`CodeLens`, `CodeAction`, `CodeActionKind`, `DocumentHighlight`, `DocumentLink`, `SignatureHelp`,
`SignatureInformation`, `ParameterInformation`, `InlayHint`, `InlayHintLabelPart`, `FoldingRange`,
`SelectionRange`, `Color`, `ColorInformation`, `ColorPresentation`, `ThemeColor`, `ThemeIcon`,
`TreeItem`, `TreeItemCollapsibleState`, `RelativePattern`, `EventEmitter`, `Disposable`,
`CancellationTokenSource`, `CancellationError`, `FileSystemError`, `SemanticTokensLegend`,
`SemanticTokensBuilder` and the enums `StatusBarAlignment`, `ViewColumn`, `ConfigurationTarget`,
`EndOfLine`, `FileType`, `ProgressLocation`, `ExtensionMode`, `UIKind`, `LogLevel`,
`TextEditorRevealType`, `DecorationRangeBehavior`, `OverviewRulerLane`, `QuickPickItemKind`.

`debug`, `tasks`, `scm`, `comments`, `authentication`, `notebooks`, `tests`, `chat` and `lm` exist
as namespaces whose members throw, except a few ignored registrations (`registerTaskProvider`,
`registerDebugConfigurationProvider`, `registerDebugAdapterDescriptorFactory`).

## Implementation

`src/extensions/host/` holds both sides. `runtime/` is the environment-neutral `vscode` API that runs
inside a host. `worker-main.ts` and `node-main.ts` are the entry points, and `protocol.ts` is the
JSON message RPC both share. `vite-plugin.ts` bundles each entry into a single script string, so the
window can put the worker runtime and the extension code into one blob and write the Node runtime to
`<data dir>/exthost/`. `main/` is the window side, it starts hosts, answers their calls and renders
contributions. The Rust core runs the Node process with `exthost.start` (`crates/tiny-vsc-core/src/exthost.rs`),
reusing the framed stdio transport of language servers.
