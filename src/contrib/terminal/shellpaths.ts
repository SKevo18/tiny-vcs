import { basename } from '../../lib/paths';
import { quoteArg } from './tasks-json';

/** Paths PowerShell and cmd read as one word without quotes. */
const WINDOWS_SAFE = /^[\w.\\/:-]+$/;

/** `path` as one word on the command line of `shell`, quoted only when it needs to be. */
export function quotePathForShell(path: string, shell: string): string {
    const name = basename(shell).replace(/\.exe$/i, '').toLowerCase();
    // cmd has no escape for a quote inside quotes, and Windows paths cannot hold one.
    if (name === 'cmd') return WINDOWS_SAFE.test(path) ? path : `"${path}"`;
    if (name === 'powershell' || name === 'pwsh') return WINDOWS_SAFE.test(path) ? path : `'${path.replaceAll("'", "''")}'`;
    return quoteArg(path);
}
