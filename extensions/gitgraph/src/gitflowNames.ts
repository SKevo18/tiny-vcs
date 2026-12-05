export type FlowKind = 'feature' | 'bugfix' | 'release' | 'hotfix' | 'support';
export const FLOW_KINDS: FlowKind[] = ['feature', 'bugfix', 'release', 'hotfix', 'support'];

/** Branch names and prefixes of a GitFlow setup. */
export interface FlowNames {
    master: string;
    develop: string;
    prefixes: Record<FlowKind, string>;
    versionTag: string;
}

/** The `gitflow.*` keys of a repository's git config. Missing keys are undefined. */
export interface FlowGitConfig {
    master?: string;
    main?: string;
    develop?: string;
    versionTag?: string;
    prefixes: Partial<Record<FlowKind, string>>;
}

/** Git config wins over the settings, key by key. `gitflow.branch.master` is git-flow's name, `main` git-flow-next's. */
export function resolveFlowNames(config: FlowGitConfig, settings: FlowNames): FlowNames {
    return {
        master: config.master || config.main || settings.master,
        develop: config.develop || settings.develop,
        prefixes: Object.fromEntries(FLOW_KINDS.map((kind) => [kind, config.prefixes[kind] ?? settings.prefixes[kind]])) as Record<FlowKind, string>,
        versionTag: config.versionTag ?? settings.versionTag,
    };
}

export interface FlowDetection {
    /** True when the branches look like GitFlow, with a main branch next to the development branch. */
    detected: boolean;
    /** The main branch found, which may be `master` when the configured name is `main` or the reverse. */
    master: string;
    /** Branches per GitFlow prefix. */
    counts: Record<FlowKind, number>;
}

/**
 * Recognizes a GitFlow setup from branch names alone, for repositories that use the GitFlow branch
 * model without git-flow's config. The configured main branch counts, and `main` and `master` stand
 * in for each other.
 */
export function detectGitflow(localBranches: readonly string[], names: FlowNames): FlowDetection {
    const has = new Set(localBranches);
    const fallbacks = names.master === 'main' ? ['master'] : names.master === 'master' ? ['main'] : [];
    const master = [names.master, ...fallbacks].find((name) => has.has(name)) ?? names.master;
    const counts = Object.fromEntries(FLOW_KINDS.map((kind) => [kind, localBranches.filter((b) => names.prefixes[kind] && b.startsWith(names.prefixes[kind])).length])) as Record<FlowKind, number>;
    return { detected: has.has(master) && has.has(names.develop) && master !== names.develop, master, counts };
}
