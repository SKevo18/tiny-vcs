import { Disposable } from './events';
import { gitExtensionExports, whenGitReady } from './git-api';
import { reportIgnored } from './host';
import { ExtensionKind } from './ui-types';
import { Uri } from './uri';

/**
 * VS Code built-in extensions that Tiny VSC replaces with its own features. Extensions that depend on them
 * run, and `vscode.extensions` lists them as active, with exports where VS Code's have an API.
 */
export const STAND_INS: Readonly<Record<string, string>> = {
    'vscode.git': 'Git',
    'vscode.git-base': 'Git Base',
    'vscode.github': 'GitHub',
    'vscode.github-authentication': 'GitHub Authentication',
    'vscode.html-language-features': 'HTML Language Features',
    'vscode.css-language-features': 'CSS Language Features',
    'vscode.json-language-features': 'JSON Language Features',
    'vscode.typescript-language-features': 'TypeScript and JavaScript Language Features',
    'vscode.markdown-language-features': 'Markdown Language Features',
    'vscode.emmet': 'Emmet',
};

/**
 * VS Code's built-in extensions that only contribute a language, its grammar and snippets. Tiny VSC has those
 * languages itself, so a dependency on one is met. Built-ins with an API of their own, like `vscode.npm`, are not here.
 */
const LANGUAGE_BASICS: readonly string[] = [
    'bat', 'clojure', 'coffeescript', 'cpp', 'csharp', 'css', 'dart', 'diff', 'docker', 'fsharp', 'go', 'groovy', 'handlebars', 'hlsl', 'html',
    'ini', 'java', 'javascript', 'json', 'julia', 'latex', 'less', 'log', 'lua', 'make', 'markdown-basics', 'objective-c', 'perl', 'php', 'powershell',
    'pug', 'python', 'r', 'razor', 'restructuredtext', 'ruby', 'rust', 'scss', 'shaderlab', 'shellscript', 'sql', 'swift', 'typescript-basics', 'vb',
    'xml', 'yaml',
];

export function isStandIn(id: string): boolean {
    const key = id.toLowerCase();
    if (Object.hasOwn(STAND_INS, key)) return true;
    if (!key.startsWith('vscode.')) return false;
    const name = key.slice('vscode.'.length);
    return LANGUAGE_BASICS.includes(name) || name.startsWith('theme-');
}

interface RemoteSourceProvider {
    name: string;
}

/** `vscode.git-base`, which other extensions use to offer remote sources in clone pickers. Tiny VSC keeps the providers but shows none of them. */
function gitBaseExports(extensionId: string) {
    const providers = new Set<RemoteSourceProvider>();
    return {
        getAPI: (_version: 1) => ({
            registerRemoteSourceProvider: (provider: RemoteSourceProvider) => {
                reportIgnored(extensionId, 'git-base.registerRemoteSourceProvider');
                providers.add(provider);
                return new Disposable(() => providers.delete(provider));
            },
            getRemoteProviders: () => [...providers],
            getRemoteSourceActions: async () => [],
            pickRemoteSource: async () => undefined,
        }),
    };
}

/** `vscode.typescript-language-features`, whose `configurePlugin` TypeScript server plugins call. Tiny VSC runs no tsserver plugins. */
function typescriptExports(extensionId: string) {
    return {
        getAPI: (_version: 0) => ({
            configurePlugin: () => reportIgnored(extensionId, 'typescript-language-features.configurePlugin'),
        }),
    };
}

/** The exports one extension sees for a stand-in, or undefined when VS Code's extension exports nothing useful. */
function standInExports(id: string, extensionId: string): unknown {
    switch (id) {
        case 'vscode.git':
            return gitExtensionExports(extensionId);
        case 'vscode.git-base':
            return gitBaseExports(extensionId);
        case 'vscode.typescript-language-features':
            return typescriptExports(extensionId);
        default:
            return undefined;
    }
}

const objects = new Map<string, object>();

/**
 * The `vscode.Extension` of a stand-in, active from the start. `activate()` on `vscode.git` resolves once the
 * repositories arrived, like VS Code's git extension finishing its first scan.
 */
export function standInExtension(id: string, extensionId: string): object {
    const key = `${extensionId}\0${id}`;
    const existing = objects.get(key);
    if (existing) return existing;
    const [publisher, name] = id.split('.');
    let exports: unknown;
    let created = false;
    const lazyExports = () => {
        if (!created) {
            created = true;
            exports = standInExports(id, extensionId);
        }
        return exports;
    };
    const object = {
        id,
        extensionUri: Uri.from({ scheme: 'tiny-vsc-builtin', path: `/${id}` }),
        extensionPath: `/${id}`,
        packageJSON: { name, publisher, displayName: STAND_INS[id] ?? `${name} (provided by Tiny VSC)`, version: '1.100.0', isBuiltin: true },
        extensionKind: ExtensionKind.Workspace,
        isActive: true,
        get exports() {
            return lazyExports();
        },
        activate: async () => {
            const value = lazyExports();
            if (id === 'vscode.git') await whenGitReady();
            return value;
        },
    };
    objects.set(key, object);
    return object;
}
