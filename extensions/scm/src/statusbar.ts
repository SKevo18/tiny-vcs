import { isBranchProtected } from '@ext/git/src/protection';
import { activeRepository, repositories } from '@ext/git/src/repository';
import { registerStatusItem } from '@/workbench/statusbar';
import { STATE_LABELS } from './commit';
import { branchLabel, isDirty } from './model';

const SYNC_OPERATIONS = /^(Pushing|Force Pushing|Pulling|Syncing|Fetching|Publishing)/;

function branchIcon(): string {
    const repo = activeRepository();
    const status = repo?.status();
    if (!repo || !status) return '';
    const operation = repo.operation();
    if (operation && !SYNC_OPERATIONS.test(operation)) return '$(sync~spin)';
    if (status.branch.detached) return '$(git-commit)';
    return isBranchProtected(repo.root, status.branch.head) ? '$(lock)' : '$(git-branch)';
}

function branchText(): string {
    const repo = activeRepository();
    const status = repo?.status();
    if (!repo || !status) return '';
    const state = status.state ? ` (${STATE_LABELS[status.state]})` : '';
    const prefix = repositories().length > 1 ? `${repo.name} ` : '';
    return `${branchIcon()} ${prefix}${branchLabel(repo)}${isDirty(repo) ? '*' : ''}${state}`;
}

function syncText(): string {
    const repo = activeRepository();
    const branch = repo?.status()?.branch;
    if (!repo || !branch || branch.detached || !branch.head) return '';
    const spinning = SYNC_OPERATIONS.test(repo.operation() ?? '');
    if (!branch.upstream) return spinning ? '$(sync~spin)' : '$(cloud-upload)';
    const counts = `${branch.behind ? ` ${branch.behind}$(arrow-down)` : ''}${branch.ahead ? ` ${branch.ahead}$(arrow-up)` : ''}`;
    return `${spinning ? '$(sync~spin)' : '$(sync)'}${counts}`;
}

function syncTooltip(): string | undefined {
    const repo = activeRepository();
    const branch = repo?.status()?.branch;
    if (!repo || !branch) return undefined;
    if (repo.operation()) return `${repo.operation()}...`;
    if (!branch.upstream) return `${repo.name} (Git) - Publish Branch '${branch.head ?? ''}'`;
    return `${repo.name} (Git) - Synchronize Changes. ${branch.behind} incoming, ${branch.ahead} outgoing commits with '${branch.upstream}'`;
}

export function registerScmStatusItems(): void {
    registerStatusItem({
        id: 'scm.branch',
        alignment: 'left',
        priority: 100,
        text: branchText,
        tooltip: () => {
            const repo = activeRepository();
            if (!repo) return undefined;
            const locked = isBranchProtected(repo.root, repo.status()?.branch.head) ? ' (protected)' : '';
            return `${repo.name} (Git) - ${branchLabel(repo)}${locked}, Checkout Branch/Tag...`;
        },
        command: 'git.checkout',
    });
    registerStatusItem({
        id: 'scm.sync',
        alignment: 'left',
        priority: 99,
        text: syncText,
        tooltip: syncTooltip,
        command: 'git.sync',
    });
}
