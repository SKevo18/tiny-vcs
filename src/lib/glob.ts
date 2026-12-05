function escape(char: string): string {
    return /[.+^${}()|[\]\\/]/.test(char) ? `\\${char}` : char;
}

/**
 * Converts a VS Code style glob (`**`, `*`, `?`, `{a,b}`) to a regular expression over `/`
 * separated paths. With `anyDepth` a pattern also matches below any folder, like `*.ts` in
 * `files.associations`.
 */
export function globToRegExp(glob: string, anyDepth = false): RegExp {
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
            const end = glob.indexOf('}', i);
            if (end === -1) {
                source += '\\{';
                continue;
            }
            const options = glob.slice(i + 1, end).split(',');
            source += `(?:${options.map((o) => [...o].map(escape).join('')).join('|')})`;
            i = end;
        } else {
            source += escape(char);
        }
    }
    return new RegExp(`${anyDepth ? '(?:^|/)' : '^'}${source}$`, 'i');
}
