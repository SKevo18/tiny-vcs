import { pluralize } from '../../lib/format';
import type { ControlList, Deprecation, OpenVsxLatest } from '../management';
import type { ExtensionDescription, ExtensionState } from '../registry';

/** States in which an extension does not run as it should, for built-in and installed extensions alike. */
const PROBLEM_STATES: Readonly<Partial<Record<ExtensionState, true>>> = { failed: true, missingDependency: true, dependencyDisabled: true, restartRequired: true };

/** What the Extensions view reports about one extension. An extension with any of it needs attention. */
export interface ExtensionHealth {
    /** A newer stable release on Open VSX. */
    update?: OpenVsxLatest;
    malicious: boolean;
    deprecation?: Deprecation;
    problem?: ExtensionState;
}

interface ParsedVersion {
    core: number[];
    pre: string[];
}

function parseVersion(version: string): ParsedVersion {
    const [main = '', ...pre] = version.trim().replace(/^v/i, '').split('+')[0].split('-');
    const tag = pre.join('-');
    return { core: main.split('.').map((part) => Number.parseInt(part, 10) || 0), pre: tag ? tag.split('.') : [] };
}

function compareIdentifiers(a: string, b: string): number {
    const [numericA, numericB] = [/^\d+$/.test(a), /^\d+$/.test(b)];
    if (numericA && numericB) return Math.sign(Number(a) - Number(b));
    if (numericA !== numericB) return numericA ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Orders versions like semver. Numeric parts compare as numbers and a pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
    const [x, y] = [parseVersion(a), parseVersion(b)];
    for (let index = 0; index < Math.max(x.core.length, y.core.length); index++) {
        const difference = (x.core[index] ?? 0) - (y.core[index] ?? 0);
        if (difference) return Math.sign(difference);
    }
    if (x.pre.length === 0 || y.pre.length === 0) return Math.sign(y.pre.length - x.pre.length);
    for (let index = 0; index < Math.min(x.pre.length, y.pre.length); index++) {
        const difference = compareIdentifiers(x.pre[index], y.pre[index]);
        if (difference) return difference;
    }
    return Math.sign(x.pre.length - y.pre.length);
}

/** Merges VS Code's deprecation entry with the one Open VSX reports, preferring VS Code's replacement. */
function deprecationOf(listed: Deprecation | undefined, latest: OpenVsxLatest | undefined): Deprecation | undefined {
    if (!latest?.deprecated) return listed;
    return { ...listed, replacement: listed?.replacement ?? latest.replacement };
}

/**
 * Classifies an extension from its state, its latest Open VSX release and VS Code's control list. Pre-releases
 * are never offered as updates, like VS Code does for extensions installed as releases.
 */
export function classifyExtension(extension: ExtensionDescription, state: ExtensionState, latest: OpenVsxLatest | undefined, control: ControlList): ExtensionHealth {
    const installed = extension.kind === 'user';
    const newer = installed && latest && !latest.preRelease && compareVersions(latest.version, extension.manifest.version) > 0;
    return {
        update: newer ? latest : undefined,
        malicious: installed && control.malicious.includes(extension.id),
        deprecation: installed ? deprecationOf(control.deprecated.get(extension.id), latest) : undefined,
        problem: PROBLEM_STATES[state] ? state : undefined,
    };
}

export function needsAttention(health: ExtensionHealth): boolean {
    return Boolean(health.update || health.malicious || health.deprecation || health.problem);
}

/** Tooltip of the activity bar badge, saying what it counts. */
export function attentionSummary(list: readonly ExtensionHealth[]): string | undefined {
    const flagged = list.filter(needsAttention);
    if (flagged.length === 0) return undefined;
    const count = (test: (health: ExtensionHealth) => boolean) => flagged.filter(test).length;
    const parts = [
        [count((h) => Boolean(h.update)), 'update'],
        [count((h) => h.malicious), 'malicious'],
        [count((h) => Boolean(h.deprecation)), 'deprecated'],
        [count((h) => Boolean(h.problem)), 'problem'],
    ] as const;
    const details = parts.filter(([n]) => n > 0).map(([n, word]) => (word === 'update' || word === 'problem' ? pluralize(n, word) : `${n} ${word}`));
    return `${pluralize(flagged.length, 'extension')} ${flagged.length === 1 ? 'needs' : 'need'} attention (${details.join(', ')})`;
}
