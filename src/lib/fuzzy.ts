export interface FuzzyMatch {
    score: number;
    positions: number[];
}

function isBoundary(text: string, index: number): boolean {
    if (index === 0) return true;
    const prev = text[index - 1];
    const current = text[index];
    if (/[\s\-_./\\:()[\]]/.test(prev)) return true;
    return prev === prev.toLowerCase() && current !== current.toLowerCase();
}

/**
 * Scores `pattern` as a subsequence of `target`. Word starts, consecutive runs and early matches
 * score higher, like VS Code's quick pick. Returns undefined when not all characters match.
 */
export function fuzzyMatch(pattern: string, target: string): FuzzyMatch | undefined {
    const needle = pattern.replaceAll(' ', '').toLowerCase();
    if (!needle) return { score: 0, positions: [] };
    const haystack = target.toLowerCase();
    const positions: number[] = [];
    let score = 0;
    let from = 0;
    let previous = -2;
    for (const char of needle) {
        let index = -1;
        for (let i = from; i < haystack.length; i += 1) {
            if (haystack[i] !== char) continue;
            if (i === previous + 1 || isBoundary(target, i)) {
                index = i;
                break;
            }
            if (index === -1) index = i;
        }
        if (index === -1) return undefined;
        score += 1;
        if (index === previous + 1) score += 6;
        if (isBoundary(target, index)) score += 8;
        if (index === 0) score += 6;
        if (target[index] === pattern[positions.length]) score += 1;
        positions.push(index);
        previous = index;
        from = index + 1;
    }
    score -= Math.min(20, Math.floor((target.length - needle.length) / 8));
    return { score, positions };
}
