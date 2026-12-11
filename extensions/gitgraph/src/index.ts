import { openEditor, pageInput } from '@/editor/editors';
import { registerPage } from '@/editor/pages';
import { activeRepository, repositories } from '@ext/git/src/repository';
import { registerCommands } from '@/lib/commands';
import { registerDefaultKeybindings } from '@/lib/keybindings';
import { basename } from '@/lib/paths';
import { registerSettings } from '@/lib/settings-schema';
import { notify } from '@/workbench/notifications';
import type { GitGraphApi } from './api';
import { gitGraphApi, installProtectionSource } from './decorations';
import { registerGitflowCommands } from './gitflow';
import { registerGitView } from './GitView';
import { GraphPage, requestCommit } from './GraphPage';
import './gitgraph.css';

async function showGraph(repo?: string): Promise<string | undefined> {
    const root = repo ?? activeRepository()?.root;
    if (!root) {
        notify.info('Open a folder with a Git repository to see its commit graph.');
        return undefined;
    }
    const title = repositories().length > 1 ? `Git Graph (${basename(root)})` : 'Git Graph';
    await openEditor(pageInput('git-graph', title, { repo: root }, 'git-branch', root));
    return root;
}

export function activate(): GitGraphApi {
    registerSettings({
        'gitflow.branch.main': { type: 'string', default: 'main', description: 'Production branch of GitFlow. `master` is found too when this is `main`. Git config gitflow.branch.master wins.' },
        'gitflow.branch.develop': { type: 'string', default: 'develop', description: 'Development branch of GitFlow. Git config gitflow.branch.develop wins.' },
    });
    registerPage('git-graph', GraphPage);
    registerCommands([
        { id: 'git.showGraph', title: 'Show Commit Graph', category: 'Git', icon: 'git-branch', run: (repo?: string) => showGraph(repo) },
        {
            id: 'git.showCommit',
            title: 'Show Commit in Graph',
            category: 'Git',
            palette: false,
            run: async (repo: string, hash: string) => {
                const root = await showGraph(repo);
                if (root && hash) requestCommit(root, hash);
            },
        },
    ]);
    registerGitflowCommands();
    registerDefaultKeybindings([{ key: 'mod+alt+g', command: 'git.showGraph' }]);
    installProtectionSource();
    registerGitView();
    return gitGraphApi;
}
