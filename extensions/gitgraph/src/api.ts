export interface BranchRef {
    repo: string;
    name: string;
    remote?: string;
    upstream?: string;
    current: boolean;
}

export interface BranchDecoration {
    badge?: { text: string; icon?: string; tooltip?: string; command?: { id: string; args?: unknown[] } };
    description?: string;
    tooltip?: string;
    /** Marks the branch protected. It gets a padlock and commits on it prompt like `git.branchProtection` branches. */
    isProtected?: boolean;
}

export interface BranchesAction {
    id: string;
    title: string;
    icon: string;
    run: (repo: string) => void | Promise<void>;
}

export interface BranchMenuItem {
    id: string;
    label: string;
    when?: (branch: BranchRef) => boolean;
    run: (branch: BranchRef) => void | Promise<void>;
}

export interface GitGraphApi {
    /** Badges for branch rows in the Git view and ref badges in the graph. Providers may read Solid signals, rows re-render when they change. */
    registerBranchDecorationProvider(provide: (branch: BranchRef) => BranchDecoration | undefined): () => void;
    /** Adds an action to the BRANCHES section title bar. */
    registerBranchesAction(action: BranchesAction): () => void;
    /** Adds an entry to the branch row context menu. */
    registerBranchMenuItem(item: BranchMenuItem): () => void;
}
