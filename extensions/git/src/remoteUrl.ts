import type { LineRange } from '@/editor/lineRange';

/** The software behind a remote, which decides how its web pages are laid out. */
export type RemoteKind = 'github' | 'gitlab' | 'bitbucket' | 'gitea' | 'azure' | 'sourcehut';

/** A remote's web home, like `https://github.com/owner/repo`. */
export interface RemoteWeb {
    kind: RemoteKind;
    web: string;
}

/** A commit hash, or a branch or tag name. */
export interface RemoteRef {
    kind: 'commit' | 'branch';
    name: string;
}

function hostKind(host: string): RemoteKind {
    if (host.includes('gitlab')) return 'gitlab';
    if (host === 'bitbucket.org') return 'bitbucket';
    if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) return 'azure';
    if (host.endsWith('sr.ht')) return 'sourcehut';
    if (host.includes('codeberg') || host.includes('gitea') || host.includes('forgejo')) return 'gitea';
    // GitHub Enterprise runs on any domain, so an unknown host gets GitHub's layout.
    return 'github';
}

/** Host and path of a remote URL in any of git's forms, without credentials, `.git` or an ssh port. */
function hostAndPath(url: string): { host: string; path: string } | undefined {
    const trimmed = url.trim().replace(/\/+$/, '').replace(/\.git$/, '');
    const web = /^(?:https?|git):\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/.exec(trimmed);
    if (web) return { host: web[1].toLowerCase(), path: web[2] };
    const ssh = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(trimmed);
    if (ssh) return { host: ssh[1].toLowerCase(), path: ssh[2] };
    const scp = /^(?:[^@/]+@)?([^/:]+):(?!\/\/)(.+)$/.exec(trimmed);
    if (scp) return { host: scp[1].toLowerCase(), path: scp[2] };
    return undefined;
}

/** Azure DevOps ssh remotes (`ssh.dev.azure.com:v3/org/project/repo`) and their pages (`dev.azure.com/org/project/_git/repo`) differ. */
function azureWeb(host: string, path: string): string {
    const v3 = /^v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
    if (host === 'ssh.dev.azure.com' && v3) return `https://dev.azure.com/${v3[1]}/${v3[2]}/_git/${v3[3]}`;
    if (host === 'vs-ssh.visualstudio.com' && v3) return `https://${v3[1]}.visualstudio.com/${v3[2]}/_git/${v3[3]}`;
    return `https://${host}/${path}`;
}

/** The web home of a remote URL (https, ssh or scp-like), or undefined for local paths. */
export function parseRemote(url: string): RemoteWeb | undefined {
    const parts = hostAndPath(url);
    if (!parts) return undefined;
    const host = parts.host === 'ssh.github.com' ? 'github.com' : parts.host;
    const kind = host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com' ? 'azure' : hostKind(host);
    return { kind, web: kind === 'azure' ? azureWeb(host, parts.path) : `https://${host}/${parts.path}` };
}

function encodePath(path: string): string {
    return path.split('/').map(encodeURIComponent).join('/');
}

function lineAnchor(kind: RemoteKind, range: LineRange): string {
    const { startLine: a, endLine: b, startColumn: c1, endColumn: c2 } = range;
    switch (kind) {
        case 'github':
            if (c1 !== undefined && c2 !== undefined) return `#L${a}C${c1}-L${b}C${c2}`;
            return a === b ? `#L${a}` : `#L${a}-L${b}`;
        case 'gitea':
            return a === b ? `#L${a}` : `#L${a}-L${b}`;
        case 'gitlab':
        case 'sourcehut':
            return a === b ? `#L${a}` : `#L${a}-${b}`;
        case 'bitbucket':
            return a === b ? `#lines-${a}` : `#lines-${a}:${b}`;
        case 'azure':
            return '';
    }
}

/** Azure DevOps names lines in the query, with a column range that ends at the start of the line after a whole-line range. */
function azureFileUrl(remote: RemoteWeb, ref: RemoteRef, path: string, range: LineRange | undefined): string {
    const version = `${ref.kind === 'commit' ? 'GC' : 'GB'}${ref.name}`;
    const query = [`path=${encodeURIComponent(`/${path}`)}`, `version=${encodeURIComponent(version)}`];
    if (range) {
        const whole = range.startColumn === undefined || range.endColumn === undefined;
        const lineEnd = whole ? range.endLine + 1 : range.endLine;
        query.push(`line=${range.startLine}`, `lineEnd=${lineEnd}`, `lineStartColumn=${range.startColumn ?? 1}`, `lineEndColumn=${range.endColumn ?? 1}`, 'lineStyle=plain');
    }
    query.push('_a=contents');
    return `${remote.web}?${query.join('&')}`;
}

/** The page of a file or folder at `ref`, scrolled to `range` where the host supports it. An empty path is the repository root. */
export function fileUrl(remote: RemoteWeb, ref: RemoteRef, path: string, options: { folder?: boolean; range?: LineRange } = {}): string {
    if (remote.kind === 'azure') return azureFileUrl(remote, ref, path, options.folder ? undefined : options.range);
    const at = encodePath(ref.name);
    const file = path ? `/${encodePath(path)}` : '';
    const anchor = options.range && !options.folder ? lineAnchor(remote.kind, options.range) : '';
    const view = options.folder || !path ? 'tree' : 'blob';
    switch (remote.kind) {
        case 'gitlab':
            return `${remote.web}/-/${view}/${at}${file}${anchor}`;
        case 'bitbucket':
            return `${remote.web}/src/${at}${file}${anchor}`;
        case 'gitea':
            return `${remote.web}/src/${ref.kind}/${at}${file}${anchor}`;
        case 'sourcehut':
            return `${remote.web}/tree/${at}${path ? `/item${file}` : ''}${anchor}`;
        default:
            return `${remote.web}/${view}/${at}${file}${anchor}`;
    }
}

/** The page of one commit. */
export function commitUrl(remote: RemoteWeb, sha: string): string {
    switch (remote.kind) {
        case 'gitlab':
            return `${remote.web}/-/commit/${sha}`;
        case 'bitbucket':
            return `${remote.web}/commits/${sha}`;
        default:
            return `${remote.web}/commit/${sha}`;
    }
}
