import { createSignal } from 'solid-js';
import type { Branch, RefName } from '@ext/git/src/api';
import { isBranchProtected, registerBranchProtectionSource } from '@ext/git/src/protection';
import type { BranchDecoration, BranchesAction, BranchMenuItem, BranchRef, GitGraphApi } from './api';

type DecorationProvider = (branch: BranchRef) => BranchDecoration | undefined;

const [providers, setProviders] = createSignal<readonly DecorationProvider[]>([]);
const [branchesContributions, setBranchesActions] = createSignal<readonly BranchesAction[]>([]);
const [branchMenuContributions, setBranchMenuItems] = createSignal<readonly BranchMenuItem[]>([]);
export { branchesContributions, branchMenuContributions };

/** Adds `item` to a registry list, replacing an entry with the same id, and returns its remover. */
function register<T extends { id: string }>(set: (fn: (list: readonly T[]) => readonly T[]) => void, item: T): () => void {
    set((list) => [...list.filter((i) => i.id !== item.id), item]);
    return () => set((list) => list.filter((i) => i !== item));
}

/** The branch a Git view row shows, in the shape extensions see. */
export function refOfBranch(repo: string, branch: Branch): BranchRef {
    return { repo, name: branch.name, remote: branch.remote ? branch.ref.split('/')[2] : undefined, upstream: branch.upstream, current: branch.current };
}

/** The branch a graph ref badge shows. Tags, stashes and a detached HEAD are not branches. */
export function refOfBadge(repo: string, ref: RefName): BranchRef | undefined {
    if (ref.kind === 'branch') return { repo, name: ref.name, current: ref.current ?? false };
    if (ref.kind === 'remote') return { repo, name: ref.name, remote: ref.name.split('/')[0], current: false };
    return undefined;
}

/** Every registered decoration of a branch. Reactive. */
export function branchDecorations(branch: BranchRef): BranchDecoration[] {
    return providers()
        .map((provide) => provide(branch))
        .filter((d) => d !== undefined);
}

/** Protected by `git.branchProtection` or by an extension's decoration. Remote branches never are. Reactive. */
export function isProtectedRef(branch: BranchRef): boolean {
    if (branch.remote) return false;
    return isBranchProtected(branch.repo, branch.name);
}

/** Feeds `isProtected` decorations into the git extension, so commits on those branches prompt too. */
export function installProtectionSource(): void {
    registerBranchProtectionSource((repo, name) => providers().some((provide) => provide({ repo, name, current: false })?.isProtected === true));
}

export const gitGraphApi: GitGraphApi = {
    registerBranchDecorationProvider: (provide) => {
        setProviders((list) => [...list, provide]);
        return () => setProviders((list) => list.filter((p) => p !== provide));
    },
    registerBranchesAction: (action) => register(setBranchesActions, action),
    registerBranchMenuItem: (item) => register(setBranchMenuItems, item),
};
