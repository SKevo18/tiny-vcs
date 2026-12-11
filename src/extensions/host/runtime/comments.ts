import { EventEmitter } from './events';
import { reportIgnored } from './host';
import type { MarkdownString, Range } from './types';
import type { Uri } from './uri';

export enum CommentMode {
    Editing = 0,
    Preview = 1,
}

export enum CommentThreadCollapsibleState {
    Collapsed = 0,
    Expanded = 1,
}

export enum CommentThreadState {
    Unresolved = 0,
    Resolved = 1,
}

export enum CommentState {
    Published = 0,
    Draft = 1,
}

export enum CommentThreadApplicability {
    Current = 0,
    Outdated = 1,
}

export const commentTypes = { CommentMode, CommentThreadCollapsibleState, CommentThreadState, CommentState, CommentThreadApplicability };

interface Comment {
    body: string | MarkdownString;
    mode: CommentMode;
    author: { name: string };
}

/** A comment thread kept in memory. Tiny VSC has no comment UI, so threads never show. */
class CommentThread {
    readonly uri: Uri;
    range: Range | undefined;
    comments: readonly Comment[];
    collapsibleState = CommentThreadCollapsibleState.Collapsed;
    canReply = true;
    contextValue: string | undefined;
    label: string | undefined;
    state: CommentThreadState | undefined;
    readonly #threads: Set<CommentThread>;

    constructor(uri: Uri, range: Range | undefined, comments: readonly Comment[], threads: Set<CommentThread>) {
        this.uri = uri;
        this.range = range;
        this.comments = comments;
        this.#threads = threads;
        threads.add(this);
    }

    dispose(): void {
        this.#threads.delete(this);
    }
}

/** The `vscode.comments` namespace. Controllers and threads keep their state and are reported as ignored. */
export function createCommentsNamespace(extensionId: string) {
    return {
        createCommentController: (id: string, label: string) => {
            reportIgnored(extensionId, 'comments.createCommentController');
            const threads = new Set<CommentThread>();
            return {
                id,
                label,
                options: undefined as unknown,
                commentingRangeProvider: undefined as unknown,
                reactionHandler: undefined as unknown,
                onDidChangeCommentingRanges: new EventEmitter<void>().event,
                createCommentThread: (uri: Uri, range: Range | undefined, comments: readonly Comment[]) => new CommentThread(uri, range, comments, threads),
                dispose: () => threads.clear(),
            };
        },
    };
}
