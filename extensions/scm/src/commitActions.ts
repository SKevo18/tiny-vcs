import { createSignal } from 'solid-js';
import type { CommitAction } from './api';

const [commitActions, setCommitActions] = createSignal<readonly CommitAction[]>([]);
export { commitActions };

/** Adds an entry to the Commit button dropdown. Returns the function that removes it again. */
export function registerCommitAction(action: CommitAction): () => void {
    setCommitActions((list) => [...list.filter((a) => a.id !== action.id), action]);
    return () => setCommitActions((list) => list.filter((a) => a !== action));
}
