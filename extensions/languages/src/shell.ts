/** Quotes one argument for POSIX shells and PowerShell alike. */
export function shellQuote(arg: string): string {
    if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
    return `'${arg.replaceAll("'", "'\\''")}'`;
}
