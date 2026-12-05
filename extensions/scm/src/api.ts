import type { Accessor } from 'solid-js';

export interface CommitAction {
    id: string;
    label: string;
    icon?: string;
    when?: (repo: string) => boolean;
    run: (repo: string, message: string) => Promise<void>;
}

/** One resource state of a source control an extension created. */
export interface ExternalResource {
    /** Position in its group, handed back to run the resource's commands. */
    index: number;
    /** File system path, when the resource is a file. */
    path?: string;
    label: string;
    /** Folder of the resource relative to the source control's root. */
    description?: string;
    tooltip?: string;
    strikeThrough: boolean;
    faded: boolean;
    /** Codicon of a `ThemeIcon` decoration. */
    icon?: string;
    contextValue?: string;
    hasCommand: boolean;
}

export interface ExternalGroup {
    handle: number;
    id: string;
    label: string;
    hideWhenEmpty: boolean;
    contextValue?: string;
    resources: ExternalResource[];
}

export interface ExternalCommand {
    title: string;
    tooltip?: string;
}

/** A source control created through `vscode.scm.createSourceControl`, rendered next to Tiny VSC's git repositories. */
export interface ExternalSourceControl {
    /** Unique among all source controls. */
    key: string;
    /** The provider id extensions test as `scmProvider`. */
    id: string;
    label: string;
    rootUri?: string;
    rootPath?: string;
    groups: Accessor<ExternalGroup[]>;
    count: Accessor<number | undefined>;
    inputValue: Accessor<string>;
    inputPlaceholder: Accessor<string>;
    inputVisible: Accessor<boolean>;
    inputEnabled: Accessor<boolean>;
    setInputValue(value: string): void;
    acceptInputCommand: Accessor<ExternalCommand | undefined>;
    statusBarCommands: Accessor<ExternalCommand[]>;
    acceptInput(): void;
    openResource(group: number, index: number): void;
    runStatusBarCommand(index: number): void;
    /** Runs a contributed menu command with VS Code's arguments, which are the source control, a group, or the selected resource states. */
    runMenuCommand(command: string, target: { group?: number; resources?: number[] }): void;
}

export interface ScmApi {
    /** Adds an entry to the Commit button dropdown in the Source Control view. */
    registerCommitAction(action: CommitAction): () => void;
    /** Commits with the given message the way the Commit button does (smart commit rules included). Resolves false when nothing was committed. */
    commit(repo: string, message: string): Promise<boolean>;
    /** The commit message typed for a repository. Reactive. */
    commitMessage(repo: string): string;
    setCommitMessage(repo: string, value: string): void;
    /** Shows an extension's source control in the view. Returns the function that removes it. */
    registerSourceControl(sourceControl: ExternalSourceControl): () => void;
}
