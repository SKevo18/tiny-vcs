import { openEditor, pageInput } from '@/editor/editors';
import { registerPage } from '@/editor/pages';
import { activeRepository } from '@ext/git/src/repository';
import { registerCommand } from '@/lib/commands';
import { notify } from '@/workbench/notifications';
import { InsightsPage } from './InsightsPage';
import './insights.css';

export function activate(): void {
    registerPage('git-insights', InsightsPage);
    registerCommand({
        id: 'git.showInsights',
        title: 'Show Repository Insights',
        category: 'Git',
        icon: 'graph',
        run: async (repo?: string) => {
            const root = repo ?? activeRepository()?.root;
            if (!root) {
                notify.info('Open a folder with a Git repository to see its insights.');
                return;
            }
            await openEditor(pageInput('git-insights', 'Insights', { repo: root }, 'graph', root));
        },
    });
}
