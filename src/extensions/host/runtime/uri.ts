const URI_REGEX = /^(([^:/?#]+?):)?(\/\/([^/?#]*))?([^?#]*)(\?([^#]*))?(#(.*))?/;
const SCHEME_REGEX = /^\w[\w\d+.-]*$/;
const DRIVE_PATH = /^\/[a-zA-Z]:/;
const UNRESERVED = /[A-Za-z0-9\-._~]/;

let windowsPaths = false;

/** Makes `fsPath` and `Uri.file` use backslashes, like VS Code on Windows. */
export function setWindowsPaths(windows: boolean): void {
    windowsPaths = windows;
}

export interface UriComponents {
    scheme: string;
    authority?: string;
    path?: string;
    query?: string;
    fragment?: string;
}

function decode(text: string): string {
    return text.replaceAll(/(%[0-9A-Fa-f]{2})+/g, (match) => {
        try {
            return decodeURIComponent(match);
        } catch {
            return match;
        }
    });
}

function encode(text: string, keep: string): string {
    let out = '';
    for (const char of text) {
        out += UNRESERVED.test(char) || keep.includes(char) ? char : encodeURIComponent(char);
    }
    return out;
}

function encodeAuthority(authority: string): string {
    const at = authority.lastIndexOf('@');
    const userinfo = at === -1 ? '' : `${encode(authority.slice(0, at), ':')}@`;
    const host = authority.slice(at + 1);
    return userinfo + encode(host.toLowerCase(), ':[]');
}

function posixNormalize(path: string): string {
    const absolute = path.startsWith('/');
    const parts: string[] = [];
    for (const part of path.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..' && parts.length > 0 && parts.at(-1) !== '..') parts.pop();
        else if (part !== '..' || !absolute) parts.push(part);
    }
    const joined = parts.join('/');
    const trailing = path.endsWith('/') && joined !== '' ? '/' : '';
    return (absolute ? '/' : '') + joined + trailing;
}

/** VS Code's `Uri`. Parsing, formatting and `fsPath` follow its rules so extensions see the same strings. */
export class Uri {
    readonly scheme: string;
    readonly authority: string;
    readonly path: string;
    readonly query: string;
    readonly fragment: string;

    /** Like VS Code, subclasses such as GitLens's `GitUri` may pass the components as one object, which skips validation. */
    protected constructor(schemeOrData: string | UriComponents, authority = '', path = '', query = '', fragment = '') {
        if (typeof schemeOrData === 'object') {
            this.scheme = schemeOrData.scheme || 'file';
            this.authority = schemeOrData.authority ?? '';
            this.path = schemeOrData.path ?? '';
            this.query = schemeOrData.query ?? '';
            this.fragment = schemeOrData.fragment ?? '';
            return;
        }
        const scheme = schemeOrData || 'file';
        if (!SCHEME_REGEX.test(scheme)) throw new Error(`[UriError]: Scheme contains illegal characters: '${scheme}'`);
        this.scheme = scheme;
        this.authority = authority;
        let resolved = path;
        if ((scheme === 'file' || scheme === 'http' || scheme === 'https') && !resolved.startsWith('/')) resolved = `/${resolved}`;
        if (authority && resolved && !resolved.startsWith('/')) throw new Error('[UriError]: a path must start with a slash when there is an authority');
        this.path = resolved;
        this.query = query;
        this.fragment = fragment;
    }

    static isUri(thing: unknown): thing is Uri {
        if (thing instanceof Uri) return true;
        if (!thing || typeof thing !== 'object') return false;
        const candidate = thing as Record<string, unknown>;
        return typeof candidate.scheme === 'string' && typeof candidate.path === 'string' && typeof candidate.with === 'function' && typeof candidate.fsPath === 'string';
    }

    static parse(value: string, strict = false): Uri {
        const match = URI_REGEX.exec(value);
        if (!match) return new Uri('file', '', '', '', '');
        const scheme = match[2] || (strict ? '' : 'file');
        if (!scheme) throw new Error(`[UriError]: Scheme is missing: {scheme: "", authority: "${match[4] ?? ''}", path: "${match[5] ?? ''}"}`);
        return new Uri(scheme, decode(match[4] ?? ''), decode(match[5] ?? ''), decode(match[7] ?? ''), decode(match[9] ?? ''));
    }

    static file(path: string): Uri {
        let normalized = windowsPaths ? path.replaceAll('\\', '/') : path;
        let authority = '';
        if (normalized.startsWith('//')) {
            const end = normalized.indexOf('/', 2);
            authority = end === -1 ? normalized.slice(2) : normalized.slice(2, end);
            normalized = end === -1 ? '/' : normalized.slice(end);
        }
        if (!normalized.startsWith('/')) normalized = `/${normalized}`;
        return new Uri('file', authority, normalized, '', '');
    }

    static from(components: UriComponents): Uri {
        return new Uri(components.scheme, components.authority ?? '', components.path ?? '', components.query ?? '', components.fragment ?? '');
    }

    static joinPath(base: Uri, ...segments: string[]): Uri {
        if (!base.path) throw new Error('[UriError]: cannot call joinPath on a URI without path');
        return base.with({ path: posixNormalize([base.path, ...segments].join('/')) });
    }

    /** Turns the JSON form of a Uri (from `toJSON` or the window) back into a Uri. */
    static revive(data: UriComponents | Uri): Uri;
    static revive(data: UriComponents | Uri | undefined | null): Uri | undefined;
    static revive(data: UriComponents | Uri | undefined | null): Uri | undefined {
        if (!data) return undefined;
        if (data instanceof Uri) return data;
        return Uri.from(data);
    }

    get fsPath(): string {
        let value: string;
        if (this.authority && this.path.length > 1 && this.scheme === 'file') value = `//${this.authority}${this.path}`;
        else if (DRIVE_PATH.test(this.path)) value = this.path[1].toLowerCase() + this.path.slice(2);
        else value = this.path;
        return windowsPaths ? value.replaceAll('/', '\\') : value;
    }

    with(change: { scheme?: string; authority?: string | null; path?: string | null; query?: string | null; fragment?: string | null }): Uri {
        const pick = (next: string | null | undefined, current: string) => (next === undefined ? current : (next ?? ''));
        const scheme = change.scheme ?? this.scheme;
        const authority = pick(change.authority, this.authority);
        const path = pick(change.path, this.path);
        const query = pick(change.query, this.query);
        const fragment = pick(change.fragment, this.fragment);
        if (scheme === this.scheme && authority === this.authority && path === this.path && query === this.query && fragment === this.fragment) return this;
        return new Uri(scheme, authority, path, query, fragment);
    }

    toString(skipEncoding = false): string {
        const enc = skipEncoding ? (text: string) => text : encode;
        let out = `${this.scheme}:`;
        if (this.authority || this.scheme === 'file') out += '//';
        if (this.authority) out += skipEncoding ? this.authority : encodeAuthority(this.authority);
        if (this.path) {
            let path = this.path;
            if (DRIVE_PATH.test(path)) path = `/${path[1].toLowerCase()}${path.slice(2)}`;
            const drive = /^\/[a-z]:/.exec(path)?.[0] ?? '';
            out += drive + enc(path.slice(drive.length), '/');
        }
        if (this.query) out += `?${enc(this.query, '')}`;
        if (this.fragment) out += `#${skipEncoding ? this.fragment : encode(this.fragment, '')}`;
        return out;
    }

    toJSON(): UriComponents & { $mid: 1; external: string; fsPath?: string } {
        const json: UriComponents & { $mid: 1; external: string; fsPath?: string } = { $mid: 1, scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment, external: this.toString() };
        if (this.scheme === 'file') json.fsPath = this.fsPath;
        return json;
    }
}

/** True for the JSON form of a Uri, which carries VS Code's `$mid: 1` marker. */
export function isUriJson(value: unknown): value is UriComponents {
    return typeof value === 'object' && value !== null && '$mid' in value && value.$mid === 1 && 'scheme' in value && typeof value.scheme === 'string';
}
