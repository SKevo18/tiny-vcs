function escape(char: string): string {
    return /[.*+?^${}()|[\]\\/]/.test(char) ? `\\${char}` : char;
}

/** The index of the brace that closes the one at `start`, counting nested braces. */
function closingBrace(glob: string, start: number): number {
    let depth = 0;
    for (let i = start; i < glob.length; i += 1) {
        if (glob[i] === '{') depth += 1;
        else if (glob[i] === '}' && --depth === 0) return i;
    }
    return -1;
}

/** Splits brace content at its top-level commas, so `a,{b,c}` gives `a` and `{b,c}`. */
function braceOptions(content: string): string[] {
    const options: string[] = [];
    let depth = 0;
    let current = '';
    for (const char of content) {
        if (char === ',' && depth === 0) {
            options.push(current);
            current = '';
            continue;
        }
        if (char === '{') depth += 1;
        else if (char === '}') depth -= 1;
        current += char;
    }
    options.push(current);
    return options;
}

/** A `[...]` class as a regex class. `[!a]` and `[^a]` negate and never match `/`. Returns undefined when unclosed. */
function characterClass(glob: string, start: number): { source: string; end: number } | undefined {
    const end = glob.indexOf(']', start + 2);
    if (end === -1) return undefined;
    let body = glob.slice(start + 1, end);
    const negated = body.startsWith('!') || body.startsWith('^');
    if (negated) body = body.slice(1);
    const inner = body.replaceAll(/[\\\]^]/g, (c) => `\\${c}`);
    return { source: negated ? `[^/${inner}]` : `[${inner}]`, end };
}

function globSource(glob: string): string {
    let source = '';
    for (let i = 0; i < glob.length; i += 1) {
        const char = glob[i];
        if (char === '*' && glob[i + 1] === '*') {
            i += 1;
            if (glob[i + 1] === '/') {
                i += 1;
                source += '(?:.*/)?';
            } else {
                source += '.*';
            }
        } else if (char === '*') {
            source += '[^/]*';
        } else if (char === '?') {
            source += '[^/]';
        } else if (char === '{') {
            const end = closingBrace(glob, i);
            if (end === -1) {
                source += '\\{';
                continue;
            }
            source += `(?:${braceOptions(glob.slice(i + 1, end)).map(globSource).join('|')})`;
            i = end;
        } else if (char === '[') {
            const range = characterClass(glob, i);
            if (!range) {
                source += '\\[';
                continue;
            }
            source += range.source;
            i = range.end;
        } else {
            source += escape(char);
        }
    }
    return source;
}

/**
 * Converts a VS Code style glob (`**`, `*`, `?`, `{a,b}`, `[a-z]`) to a regular expression over `/`
 * separated paths. Brace options are globs themselves, like `{*.java,pom.xml}`. With `anyDepth` a pattern
 * also matches below any folder, like `*.ts` in `files.associations`.
 */
export function globToRegExp(glob: string, anyDepth = false): RegExp {
    return new RegExp(`${anyDepth ? '(?:^|/)' : '^'}${globSource(glob)}$`, 'i');
}
