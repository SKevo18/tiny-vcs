import { type FuzzyMatch, fuzzyMatch } from './fuzzy';

/** `$(name)` or `$(name~spin)`, and the escaped form `\$(name)` that stays text. Same syntax as VS Code's icon labels. */
const ICON = /(\\)?\$\(([A-Za-z0-9-]+)(?:~([A-Za-z]+))?\)/g;

/** A piece of a label. Text pieces keep the offset of their first character in the label. */
export type LabelPart = { kind: 'icon'; name: string; spin: boolean } | { kind: 'text'; text: string; start: number };

/** A run to render, either an icon or text that is or is not part of a match. */
export type LabelRun = { icon: string; spin: boolean } | { text: string; match: boolean };

export function parseLabel(label: string): LabelPart[] {
    const parts: LabelPart[] = [];
    let last = 0;
    for (const found of label.matchAll(ICON)) {
        if (found.index > last) parts.push({ kind: 'text', text: label.slice(last, found.index), start: last });
        if (found[1]) parts.push({ kind: 'text', text: found[0].slice(1), start: found.index + 1 });
        else parts.push({ kind: 'icon', name: found[2], spin: found[3] === 'spin' });
        last = found.index + found[0].length;
    }
    if (last < label.length) parts.push({ kind: 'text', text: label.slice(last), start: last });
    return parts;
}

/** The label without its icons, and for every remaining character its offset in the label. */
export function stripIcons(label: string): { text: string; offsets: number[] } {
    let text = '';
    const offsets: number[] = [];
    for (const part of parseLabel(label)) {
        if (part.kind === 'icon') continue;
        text += part.text;
        for (let i = 0; i < part.text.length; i += 1) offsets.push(part.start + i);
    }
    return { text, offsets };
}

/**
 * Fuzzy-matches a label as it reads, without its icons and the space before the text, like VS Code's
 * `matchesFuzzyIconAware`. The positions point into the original label, so highlights land on the right characters.
 */
export function matchesFuzzyIconAware(query: string, label: string): FuzzyMatch | undefined {
    if (!label.includes('$(')) return fuzzyMatch(query, label);
    const { text, offsets } = stripIcons(label);
    const trimmed = text.trimStart();
    const leading = text.length - trimmed.length;
    const match = fuzzyMatch(query, trimmed);
    return match && { score: match.score, positions: match.positions.map((p) => offsets[p + leading]) };
}

/** Splits a label into icons and text runs, with the characters at `positions` (label offsets) marked as matches. */
export function labelRuns(label: string, positions: readonly number[] = []): LabelRun[] {
    const hits = new Set(positions);
    const runs: LabelRun[] = [];
    for (const part of parseLabel(label)) {
        if (part.kind === 'icon') {
            runs.push({ icon: part.name, spin: part.spin });
            continue;
        }
        for (let i = 0; i < part.text.length; i += 1) {
            const match = hits.has(part.start + i);
            const previous = runs.at(-1);
            if (previous && 'text' in previous && previous.match === match) previous.text += part.text[i];
            else runs.push({ text: part.text[i], match });
        }
    }
    return runs;
}
