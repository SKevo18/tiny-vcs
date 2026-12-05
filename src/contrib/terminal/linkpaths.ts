import { join } from '../../lib/paths';

export interface PathCandidate {
    /** Offset of the link text in the line. */
    start: number;
    /** Text that becomes the link, including any position suffix. */
    text: string;
    path: string;
    line?: number;
    column?: number;
}

const TOKEN = /[^\s'"`<>()[\]{},;|]+/g;
const POSITION = /^(.+?)(?::(\d+)(?::(\d+))?)?:?$/;
const PAREN_POSITION = /^\((\d+)(?:,\s*(\d+))?\)/;

function looksLikePath(path: string): boolean {
    if (path.includes('://') || path.length < 2 || /^\d/.test(path)) return false;
    return /[\\/]/.test(path) || /\.[a-z]\w*$/i.test(path);
}

/**
 * Tokens on a line that look like file paths. A position follows as `:line:column`, as in `src/a.ts:12:4`,
 * or in parentheses, as in `src/a.ts(12,4)` from tsc and MSBuild.
 */
export function pathCandidates(text: string): PathCandidate[] {
    const out: PathCandidate[] = [];
    for (const match of text.matchAll(TOKEN)) {
        const token = match[0].replace(/[.,:]+$/, '');
        const position = POSITION.exec(token);
        if (!position || !looksLikePath(position[1])) continue;
        const candidate: PathCandidate = { start: match.index, text: token, path: position[1] };
        if (position[2]) {
            candidate.line = Number(position[2]);
            if (position[3]) candidate.column = Number(position[3]);
        } else {
            const paren = token === match[0] ? PAREN_POSITION.exec(text.slice(match.index + token.length)) : null;
            if (paren) {
                candidate.text += paren[0];
                candidate.line = Number(paren[1]);
                if (paren[2]) candidate.column = Number(paren[2]);
            }
        }
        out.push(candidate);
    }
    return out;
}

/**
 * Absolute paths a link may point at, in the order to try them. Relative paths resolve against each root, and
 * the `a/` and `b/` prefixes of git diff output are also tried without the prefix.
 */
export function linkLocations(path: string, roots: string[], home: string | null): string[] {
    if (path.startsWith('/') || /^[a-z]:[\\/]/i.test(path)) return [path];
    if (path.startsWith('~/')) return home ? [join(home, path.slice(2))] : [];
    const relative = path.replace(/^\.[\\/]/, '');
    const stripped = /^[ab]\//.test(relative) ? [relative.slice(2)] : [];
    return [...new Set(roots)].flatMap((root) => [relative, ...stripped].map((p) => join(root, p)));
}
