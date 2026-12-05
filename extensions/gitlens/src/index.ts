import * as monaco from 'monaco-editor';
import { createEffect, createRoot, on as onChange } from 'solid-js';
import { registerEditorContribution } from '@/editor/contributions';
import { registerPage } from '@/editor/pages';
import { repositories } from '@ext/git/src/repository';
import { bus } from '@/lib/bus';
import { type Command, executeCommand, registerCommands } from '@/lib/commands';
import { debounce } from '@/lib/emitter';
import { registerDefaultKeybindings } from '@/lib/keybindings';
import { on } from '@/lib/rpc';
import { registerSettings } from '@/lib/settings-schema';
import { registerExplorerSection } from '@/views/explorer/Explorer';
import { blameGutterContribution, inlineBlameContribution, invalidateBlame, toggleBlameGutter } from './blame';
import { registerCopyAs } from './copyAs';
import { registerDiffActions } from './diffactions';
import { activeDirtyDiff, dirtyDiffContribution, selectedHunks } from './dirtydiff';
import { compareWithBranch, compareWithHead, openFileAtRevision, showFileHistory, showLineHistory } from './history';
import { compareConflict, conflictAt, gotoConflict, mergeContribution, mergeTarget, parseConflicts, registerMergeCodeLens, type Resolution, resolveConflicts } from './merge';
import { RevisionPage } from './RevisionPage';
import { forgetUserEmails, gitStateChanged, openCommitFileDiff } from './shared';
import { TimelineSection } from './Timeline';
import './gitlens.css';

function acceptConflict(resolution: Resolution, uri?: unknown, line?: unknown): void {
    const target = mergeTarget(uri, line);
    const conflict = target && conflictAt(target.model, target.line);
    if (target && conflict) resolveConflicts(target.model, [conflict], resolution);
}

function acceptAll(resolution: Resolution): void {
    const target = mergeTarget();
    if (target) resolveConflicts(target.model, parseConflicts(target.model), resolution);
}

function compareAt(uri?: unknown, line?: unknown): void {
    const target = mergeTarget(uri, line);
    const conflict = target && conflictAt(target.model, target.line);
    if (target && conflict) void compareConflict(target.model, conflict);
}

function mergeCommands(): Command[] {
    const category = 'Merge Conflict';
    return [
        { id: 'merge-conflict.accept.current', title: 'Accept Current', category, run: (uri?: unknown, line?: unknown) => acceptConflict('current', uri, line) },
        { id: 'merge-conflict.accept.incoming', title: 'Accept Incoming', category, run: (uri?: unknown, line?: unknown) => acceptConflict('incoming', uri, line) },
        { id: 'merge-conflict.accept.both', title: 'Accept Both', category, run: (uri?: unknown, line?: unknown) => acceptConflict('both', uri, line) },
        { id: 'merge-conflict.accept.all-current', title: 'Accept All Current', category, run: () => acceptAll('current') },
        { id: 'merge-conflict.accept.all-incoming', title: 'Accept All Incoming', category, run: () => acceptAll('incoming') },
        { id: 'merge-conflict.accept.all-both', title: 'Accept All Both', category, run: () => acceptAll('both') },
        { id: 'merge-conflict.compare', title: 'Compare Current Conflict', category, run: (uri?: unknown, line?: unknown) => compareAt(uri, line) },
        { id: 'merge-conflict.next', title: 'Next Conflict', category, run: () => gotoConflict(1) },
        { id: 'merge-conflict.previous', title: 'Previous Conflict', category, run: () => gotoConflict(-1) },
    ];
}

function changeCommands(): Command[] {
    return [
        { id: 'workbench.action.editor.nextChange', title: 'Go to Next Change', category: 'Source Control', run: () => activeDirtyDiff()?.navigate(1, false) },
        { id: 'workbench.action.editor.previousChange', title: 'Go to Previous Change', category: 'Source Control', run: () => activeDirtyDiff()?.navigate(-1, false) },
        { id: 'editor.action.dirtydiff.next', title: 'Show Next Change', category: 'Source Control', run: () => activeDirtyDiff()?.navigate(1, true) },
        { id: 'editor.action.dirtydiff.previous', title: 'Show Previous Change', category: 'Source Control', run: () => activeDirtyDiff()?.navigate(-1, true) },
        { id: 'git.closeDirtyDiffPeek', title: 'Close Change Peek', palette: false, run: () => activeDirtyDiff()?.closePeek() },
        {
            id: 'git.stageChange',
            title: 'Stage Change',
            category: 'Git',
            run: () => {
                const controller = activeDirtyDiff();
                if (controller) void controller.stage(selectedHunks(controller));
            },
        },
        {
            id: 'git.revertChange',
            title: 'Revert Change',
            category: 'Git',
            run: () => {
                const controller = activeDirtyDiff();
                if (controller) controller.revert(selectedHunks(controller));
            },
        },
    ];
}

function historyCommands(): Command[] {
    const category = 'Git';
    return [
        { id: 'git.toggleBlame', title: 'Toggle File Blame', category: 'GitLens', icon: 'person', run: toggleBlameGutter },
        { id: 'git.fileHistory', title: 'Open File History', category, icon: 'history', run: (path?: string) => showFileHistory(path) },
        { id: 'git.lineHistory', title: 'Open Line History', category, icon: 'history', run: showLineHistory },
        { id: 'git.openFileAtRevision', title: 'Open File at Revision...', category, run: (path?: string) => openFileAtRevision(path) },
        { id: 'git.compareWithHead', title: 'Compare File with HEAD', category, run: (path?: string) => compareWithHead(path) },
        { id: 'git.compareWithBranch', title: 'Compare File with Branch...', category, run: (path?: string) => compareWithBranch(path) },
    ];
}

/** Monaco commands for code lenses and hover links, which run through Monaco's own command service. */
function registerMonacoCommands(): void {
    for (const id of ['merge-conflict.accept.current', 'merge-conflict.accept.incoming', 'merge-conflict.accept.both', 'merge-conflict.compare']) {
        monaco.editor.registerCommand(id, (_accessor, uri: unknown, line: unknown) => void executeCommand(id, uri, line));
    }
    monaco.editor.registerCommand('tiny-vsc.gitlens.openCommit', (_accessor, repo: string, hash: string) => void executeCommand('git.showCommit', repo, hash));
    monaco.editor.registerCommand('tiny-vsc.gitlens.openChanges', (_accessor, repo: string, hash: string, rel: string, path: string) => void openCommitFileDiff(repo, hash, rel, rel, path));
    monaco.editor.registerCommand('tiny-vsc.gitlens.fileHistory', (_accessor, path: string) => void executeCommand('git.fileHistory', path));
}

function watchGitState(): void {
    const changed = debounce(() => gitStateChanged.fire(), 300);
    on<{ root: string }>('git.changed', () => {
        invalidateBlame();
        forgetUserEmails();
        changed();
    });
    bus.fileSaved.on(() => changed());
    bus.configChanged.on(() => changed());
    // Editors restored at startup open before the repositories are found, so they need another look once the list changes.
    createRoot(() => createEffect(onChange(repositories, () => changed(), { defer: true })));
}

export function activate(): void {
    registerSettings({
        'scm.diffDecorations': { type: 'string', default: 'all', description: 'Where to show change markers of the working tree against the index.', enum: ['all', 'gutter', 'overview', 'none'] },
        'merge-conflict.codeLens.enabled': { type: 'boolean', default: true, description: 'Show Accept Current, Accept Incoming and Compare actions above merge conflicts.' },
        'merge-conflict.decorators.enabled': { type: 'boolean', default: true, description: 'Color current and incoming blocks of merge conflicts.' },
    });
    registerCommands([...historyCommands(), ...changeCommands(), ...mergeCommands()]);
    registerDefaultKeybindings([
        { key: 'alt+f5', command: 'workbench.action.editor.nextChange', when: 'editorTextFocus' },
        { key: 'shift+alt+f5', command: 'workbench.action.editor.previousChange', when: 'editorTextFocus' },
        { key: 'alt+f3', command: 'editor.action.dirtydiff.next', when: 'editorTextFocus' },
        { key: 'shift+alt+f3', command: 'editor.action.dirtydiff.previous', when: 'editorTextFocus' },
        { key: 'escape', command: 'git.closeDirtyDiffPeek', when: 'dirtyDiffVisible && editorTextFocus' },
        { key: 'mod+alt+b', command: 'git.toggleBlame', when: 'editorFocus' },
    ]);
    registerMonacoCommands();
    registerMergeCodeLens();
    registerEditorContribution(inlineBlameContribution);
    registerEditorContribution(blameGutterContribution);
    registerEditorContribution(dirtyDiffContribution);
    registerEditorContribution(mergeContribution);
    registerDiffActions();
    registerCopyAs();
    registerPage('gitlens-revision', RevisionPage);
    registerExplorerSection({ id: 'timeline', title: 'TIMELINE', order: 100, open: false, icon: 'history', component: TimelineSection });
    watchGitState();
}
