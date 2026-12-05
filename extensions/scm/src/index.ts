import './scm.css';
import { closedRepositories, repositories } from '@ext/git/src/repository';
import { executeCommand } from '@/lib/commands';
import { registerDefaultKeybindings } from '@/lib/keybindings';
import { menuActions, menuItems } from '@/lib/menus';
import { registerSettings } from '@/lib/settings-schema';
import { notify } from '@/workbench/notifications';
import { type MenuItem, showContextMenu } from '@/workbench/contextmenu';
import { registerSidebarView } from '@/workbench/views';
import type { ScmApi } from './api';
import { registerScmCommands } from './commands';
import { commitRepository } from './commit';
import { registerCommitAction } from './commitActions';
import { installDecorations } from './decorations';
import { externalCount, registerSourceControl } from './external';
import { moreActionsMenu } from './menus';
import { changeCount, commitMessage, loadViewMode, setCommitMessage, setViewMode, viewMode } from './model';
import { ScmView } from './ScmView';
import { registerScmStatusItems } from './statusbar';

function registerScmSettings() {
    registerSettings({
        'git.smartCommitChanges': { type: 'string', default: 'all', description: 'Changes a smart commit includes. `tracked` leaves untracked files out.', enum: ['all', 'tracked'] },
        'git.untrackedChanges': { type: 'string', default: 'mixed', description: 'Where untracked changes appear in the Source Control view.', enum: ['mixed', 'separate', 'hidden'] },
        'git.countBadge': { type: 'string', default: 'all', description: 'Which changes the Source Control badge counts.', enum: ['all', 'tracked', 'off'] },
        'git.alwaysSignOff': { type: 'boolean', default: false, description: 'Add a Signed-off-by trailer to every commit.' },
        'scm.defaultViewMode': { type: 'string', default: 'list', description: 'How the Source Control view shows changes until toggled.', enum: ['list', 'tree'] },
    });
}

const scmApi: ScmApi = {
    registerCommitAction,
    commit: async (root, message) => {
        const repo = repositories().find((r) => r.root === root);
        if (repo) return commitRepository(repo, 'default', undefined, message);
        notify.warn(`Cannot commit because '${root}' is not an open repository.`);
        return false;
    },
    commitMessage: (root) => {
        const repo = repositories().find((r) => r.root === root);
        return repo ? commitMessage(repo) : '';
    },
    setCommitMessage: (root, value) => {
        const repo = repositories().find((r) => r.root === root);
        if (repo) setCommitMessage(repo, value);
    },
    registerSourceControl,
};

/** Context for `scm/title` entries extensions contribute, which test `scmProvider`. */
const SCM_TITLE_CONTEXT = { scmProvider: 'git' };

function moreActions(): MenuItem[] {
    const contributed = menuItems('scm/title', SCM_TITLE_CONTEXT, [], true);
    return [...moreActionsMenu(), ...(contributed.length > 0 ? [{ separator: true }, ...contributed] : [])];
}

export function activate(): ScmApi {
    registerScmSettings();
    registerScmCommands();
    registerDefaultKeybindings([
        { key: 'ctrl+shift+g', command: 'workbench.view.scm' },
        { key: 'mod+enter', command: 'git.commit', when: 'scmInputFocus' },
    ]);
    registerScmStatusItems();
    installDecorations();
    void loadViewMode();
    registerSidebarView({
        id: 'scm',
        title: 'Source Control',
        icon: 'source-control',
        order: 2,
        command: 'workbench.view.scm',
        component: ScmView,
        badge: () => repositories().reduce((sum, repo) => sum + changeCount(repo), 0) + externalCount() || undefined,
        actions: () => [
            ...menuActions('scm/title', SCM_TITLE_CONTEXT, 'navigation'),
            { icon: 'list-tree', title: 'View as Tree', hidden: () => viewMode() === 'tree', run: () => setViewMode('tree') },
            { icon: 'list-flat', title: 'View as List', hidden: () => viewMode() === 'list', run: () => setViewMode('list') },
            { icon: 'search', title: 'Scan for Repositories', hidden: () => repositories().length > 1 && closedRepositories().length === 0, run: () => void executeCommand('git.scanRepositories') },
            { icon: 'check', title: 'Commit', run: () => void executeCommand('git.commit') },
            { icon: 'refresh', title: 'Refresh', run: () => void executeCommand('git.refresh') },
            { icon: 'ellipsis', title: 'More Actions...', run: (event) => showContextMenu(event, moreActions()) },
        ],
    });
    return scmApi;
}
