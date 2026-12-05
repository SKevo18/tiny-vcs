import './search.css';
import { batch, createEffect, createRoot } from 'solid-js';
import { activeCodeEditor } from '../../editor/editors';
import { registerCommands } from '../../lib/commands';
import { setContext } from '../../lib/context';
import { registerDefaultKeybindings } from '../../lib/keybindings';
import { showSidebarView } from '../../workbench/layout';
import { registerSidebarView } from '../../workbench/views';
import { clearSearch, collapseAll, collapsed, expandAll, files, folderInclude, initSearchModel, matchCount, options, runSearch, searched, setFocusRequest, setOptions, stepMatch } from './model';
import { replaceAll } from './replace';
import { SearchView, updateOption } from './SearchView';

interface FindInFilesArgs {
    query?: string;
    folder?: string;
    replace?: boolean;
}

/** The active editor's selection when it is on one line, used to seed the query like VS Code. */
function selectedText(): string | undefined {
    const editor = activeCodeEditor();
    const selection = editor?.getSelection();
    const model = editor?.getModel();
    if (!selection || !model || selection.isEmpty() || selection.startLineNumber !== selection.endLineNumber) return undefined;
    return model.getValueInRange(selection);
}

function findInFiles(args: FindInFilesArgs = {}): void {
    const query = args.query ?? selectedText();
    const changed = (query !== undefined && query !== options.query) || args.folder !== undefined;
    batch(() => {
        if (query !== undefined) setOptions('query', query);
        if (args.folder !== undefined) setOptions({ includes: folderInclude(args.folder), showDetails: true });
        if (args.replace) setOptions('showReplace', true);
    });
    showSidebarView('search');
    setFocusRequest(args.replace && options.query ? 'replace' : 'query');
    if (changed || !searched()) runSearch();
}

const allCollapsed = () => files().length > 0 && files().every((f) => collapsed().has(f.path));

function registerSearchCommands(): void {
    registerCommands([
        { id: 'workbench.action.findInFiles', title: 'Find in Files', category: 'Search', icon: 'search', run: (args?: FindInFilesArgs) => findInFiles(args) },
        { id: 'workbench.action.replaceInFiles', title: 'Replace in Files', category: 'Search', icon: 'replace', run: (args?: FindInFilesArgs) => findInFiles({ ...args, replace: true }) },
        { id: 'search.action.clearSearchResults', title: 'Clear Search Results', category: 'Search', icon: 'clear-all', run: clearSearch },
        { id: 'search.action.collapseSearchResults', title: 'Collapse All', category: 'Search', icon: 'collapse-all', run: collapseAll },
        { id: 'search.action.expandSearchResults', title: 'Expand All', category: 'Search', icon: 'expand-all', run: expandAll },
        { id: 'search.action.refreshSearchResults', title: 'Refresh', category: 'Search', icon: 'refresh', run: runSearch },
        { id: 'search.action.focusNextSearchResult', title: 'Focus Next Search Result', category: 'Search', run: () => stepMatch(1) },
        { id: 'search.action.focusPreviousSearchResult', title: 'Focus Previous Search Result', category: 'Search', run: () => stepMatch(-1) },
        { id: 'search.action.replaceAll', title: 'Replace All', category: 'Search', icon: 'replace-all', when: 'hasSearchResult', run: replaceAll },
        { id: 'toggleSearchCaseSensitive', title: 'Toggle Match Case', category: 'Search', run: () => updateOption('caseSensitive', !options.caseSensitive) },
        { id: 'toggleSearchWholeWord', title: 'Toggle Match Whole Word', category: 'Search', run: () => updateOption('wholeWord', !options.wholeWord) },
        { id: 'toggleSearchRegex', title: 'Toggle Use Regular Expression', category: 'Search', run: () => updateOption('regex', !options.regex) },
    ]);
    registerDefaultKeybindings([
        { key: 'f4', command: 'search.action.focusNextSearchResult', when: 'hasSearchResult' },
        { key: 'shift+f4', command: 'search.action.focusPreviousSearchResult', when: 'hasSearchResult' },
        { key: 'mod+alt+c', command: 'toggleSearchCaseSensitive', when: 'searchViewletFocus' },
        { key: 'mod+alt+w', command: 'toggleSearchWholeWord', when: 'searchViewletFocus' },
        { key: 'mod+alt+r', command: 'toggleSearchRegex', when: 'searchViewletFocus' },
        { key: 'mod+alt+enter', command: 'search.action.replaceAll', when: 'searchViewletFocus' },
    ]);
}

export function register(): void {
    registerSidebarView({
        id: 'search',
        title: 'Search',
        icon: 'search',
        order: 1,
        command: 'workbench.view.search',
        component: SearchView,
        badge: () => matchCount() || undefined,
        actions: [
            { icon: 'refresh', title: 'Refresh', run: runSearch },
            { icon: 'clear-all', title: 'Clear Search Results', run: clearSearch },
            { icon: 'collapse-all', title: 'Collapse All', hidden: allCollapsed, run: collapseAll },
            { icon: 'expand-all', title: 'Expand All', hidden: () => !allCollapsed(), run: expandAll },
        ],
    });
    registerSearchCommands();
    createRoot(() => createEffect(() => setContext('hasSearchResult', matchCount() > 0)));
    initSearchModel().catch((err: unknown) => {
        // The view still works with default options when the saved state cannot be read, so the error is only logged.
        console.error('cannot restore search state', err);
    });
}
