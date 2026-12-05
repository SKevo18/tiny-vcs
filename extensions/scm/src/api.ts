export interface CommitAction {
    id: string;
    label: string;
    icon?: string;
    when?: (repo: string) => boolean;
    run: (repo: string, message: string) => Promise<void>;
}

export interface ScmApi {
    /** Adds an entry to the Commit button dropdown in the Source Control view. */
    registerCommitAction(action: CommitAction): () => void;
    /** Commits with the given message the way the Commit button does (smart commit rules included). Resolves false when nothing was committed. */
    commit(repo: string, message: string): Promise<boolean>;
}
