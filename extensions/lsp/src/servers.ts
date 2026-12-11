import { join } from '@/lib/paths';
import { call } from '@/lib/rpc';
import { setting } from '@/lib/settings';

export interface Candidate {
    command: string;
    args: string[];
}

export interface ServerSpec {
    /** Unique name, shown in the status bar and used as the Output channel. */
    name: string;
    /** Commands tried in order. The first one on PATH wins. */
    candidates: Candidate[];
    /** Monaco language ids the server handles. */
    languages: string[];
    /** Files whose nearest folder becomes the server root. */
    rootMarkers: string[];
    /** Shell command shown when the server is missing. */
    install: string;
    /** Settings sections sent in `workspace/didChangeConfiguration`. */
    sections: string[];
    /** Only start when the server is installed, without a missing server hint. Monaco covers the language otherwise. */
    optional?: boolean;
    /** The server only starts when the root contains one of these files. */
    requires?: string[];
    initializationOptions?: (root: string) => Promise<unknown>;
    /** Extra settings from `lsp.servers[name].settings`. */
    settings?: Record<string, unknown>;
    /** The server replaces Monaco's TypeScript features for its languages. */
    replacesMonacoTypeScript?: boolean;
    /** False when the user turned the server off. */
    enabled?: boolean;
}

interface UserServer {
    command?: string;
    args?: string[];
    languages?: string[];
    rootMarkers?: string[];
    initializationOptions?: unknown;
    settings?: Record<string, unknown>;
    enabled?: boolean;
}

const JS_ROOTS = ['tsconfig.json', 'jsconfig.json', 'package.json'];
const TAILWIND_CONFIGS = ['tailwind.config.js', 'tailwind.config.cjs', 'tailwind.config.mjs', 'tailwind.config.ts'];

async function exists(path: string): Promise<boolean> {
    return (await call<unknown>('fs.stat', { path })) !== null;
}

async function typescriptSdk(root: string): Promise<string | undefined> {
    const lib = join(root, 'node_modules', 'typescript', 'lib');
    return (await exists(lib)) ? lib : undefined;
}

const spec = (name: string, languages: string[], candidates: [string, ...string[]][], install: string, rest: Partial<ServerSpec> = {}): ServerSpec => ({
    name,
    languages,
    candidates: candidates.map(([command, ...args]) => ({ command, args })),
    install,
    rootMarkers: [],
    sections: [name],
    ...rest,
});

const DEFAULTS: ServerSpec[] = [
    spec('gopls', ['go', 'go.mod'], [['gopls']], 'go install golang.org/x/tools/gopls@latest', { rootMarkers: ['go.work', 'go.mod'], sections: ['gopls'] }),
    spec(
        'pyright',
        ['python'],
        [['basedpyright-langserver', '--stdio'], ['pyright-langserver', '--stdio'], ['pylsp']],
        'pip install basedpyright',
        { rootMarkers: ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'pyrightconfig.json'], sections: ['python', 'basedpyright', 'pylsp'] },
    ),
    spec('ruff', ['python'], [['ruff', 'server']], 'pip install ruff', { rootMarkers: ['pyproject.toml', 'ruff.toml', '.ruff.toml'], optional: true, sections: ['ruff'] }),
    spec('typescript', ['typescript', 'javascript'], [['typescript-language-server', '--stdio'], ['vtsls', '--stdio']], 'npm install -g typescript-language-server typescript', {
        rootMarkers: JS_ROOTS,
        sections: ['typescript', 'javascript', 'vtsls'],
        replacesMonacoTypeScript: true,
        initializationOptions: async (root) => {
            const tsdk = await typescriptSdk(root);
            return { hostInfo: 'tiny-vsc', ...(tsdk ? { tsserver: { path: join(tsdk, 'tsserver.js') }, typescript: { tsdk } } : {}) };
        },
    }),
    spec('vue', ['vue'], [['vue-language-server', '--stdio']], 'npm install -g @vue/language-server', {
        rootMarkers: ['package.json'],
        initializationOptions: async (root) => {
            const tsdk = await typescriptSdk(root);
            return { typescript: { tsdk: tsdk ?? '' }, vue: { hybridMode: false } };
        },
    }),
    spec('rust-analyzer', ['rust'], [['rust-analyzer']], 'rustup component add rust-analyzer', { rootMarkers: ['Cargo.toml'], sections: ['rust-analyzer'] }),
    spec('intelephense', ['php'], [['intelephense', '--stdio']], 'npm install -g intelephense', { rootMarkers: ['composer.json'] }),
    spec('clangd', ['c', 'cpp', 'objective-c', 'objective-cpp'], [['clangd']], 'brew install llvm', { rootMarkers: ['compile_commands.json', 'compile_flags.txt', '.clangd', 'CMakeLists.txt'] }),
    spec('jdtls', ['java'], [['jdtls']], 'brew install jdtls', { rootMarkers: ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle'], sections: ['java'] }),
    spec('csharp-ls', ['csharp'], [['csharp-ls']], 'dotnet tool install --global csharp-ls', { rootMarkers: ['*.sln', '*.csproj'], sections: ['csharp'] }),
    spec('yaml', ['yaml'], [['yaml-language-server', '--stdio']], 'npm install -g yaml-language-server', { sections: ['yaml', 'redhat'] }),
    spec('json', ['json'], [['vscode-json-language-server', '--stdio']], 'npm install -g vscode-langservers-extracted', { optional: true, sections: ['json', 'http'] }),
    spec('css', ['css', 'scss', 'less'], [['vscode-css-language-server', '--stdio']], 'npm install -g vscode-langservers-extracted', { optional: true, sections: ['css', 'scss', 'less'] }),
    spec('html', ['html'], [['vscode-html-language-server', '--stdio']], 'npm install -g vscode-langservers-extracted', { optional: true, sections: ['html', 'css', 'javascript'] }),
    spec('tailwindcss', ['html', 'css', 'scss', 'typescript', 'javascript', 'vue', 'templ'], [['tailwindcss-language-server', '--stdio']], 'npm install -g @tailwindcss/language-server', {
        optional: true,
        requires: TAILWIND_CONFIGS,
        rootMarkers: TAILWIND_CONFIGS,
        sections: ['tailwindCSS', 'editor'],
    }),
    spec('templ', ['templ'], [['templ', 'lsp']], 'go install github.com/a-h/templ/cmd/templ@latest', { rootMarkers: ['go.mod'] }),
    spec('bash-language-server', ['shell'], [['bash-language-server', 'start']], 'npm install -g bash-language-server', { sections: ['bashIde'] }),
    spec('marksman', ['markdown'], [['marksman', 'server']], 'brew install marksman', { optional: true, rootMarkers: ['.marksman.toml'] }),
    spec('taplo', ['toml'], [['taplo', 'lsp', 'stdio']], 'brew install taplo', { sections: ['evenBetterToml'] }),
    spec('docker-langserver', ['dockerfile'], [['docker-langserver', '--stdio']], 'npm install -g dockerfile-language-server-nodejs', { sections: ['docker'] }),
    spec('lua-language-server', ['lua'], [['lua-language-server']], 'brew install lua-language-server', { rootMarkers: ['.luarc.json'], sections: ['Lua'] }),
    spec('zls', ['zig'], [['zls']], 'brew install zls', { rootMarkers: ['build.zig'], sections: ['zls'] }),
    spec('kotlin-language-server', ['kotlin'], [['kotlin-language-server']], 'brew install kotlin-language-server', { rootMarkers: ['settings.gradle.kts', 'build.gradle.kts'], sections: ['kotlin'] }),
];

function isUserServer(value: unknown): value is UserServer {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function applyOverride(base: ServerSpec, user: UserServer): ServerSpec {
    const options = user.initializationOptions;
    return {
        ...base,
        candidates: user.command ? [{ command: user.command, args: user.args ?? [] }] : base.candidates,
        languages: user.languages ?? base.languages,
        rootMarkers: user.rootMarkers ?? base.rootMarkers,
        settings: user.settings,
        optional: user.command ? false : base.optional,
        initializationOptions:
            options === undefined
                ? base.initializationOptions
                : async (root) => {
                      const fromBase = base.initializationOptions ? await base.initializationOptions(root) : {};
                      return isUserServer(fromBase) && isUserServer(options) ? { ...fromBase, ...options } : options;
                  },
    };
}

/**
 * Default servers merged with `lsp.servers`. A key that names a default server overrides it, a key
 * that names a language replaces that language's main server, and other keys add servers.
 * `"enabled": false` turns a server off.
 */
export function serverSpecs(): ServerSpec[] {
    const user = setting<Record<string, unknown>>('lsp.servers');
    const specs = [...DEFAULTS];
    for (const [key, value] of Object.entries(user)) {
        if (!isUserServer(value)) continue;
        let index = specs.findIndex((s) => s.name === key);
        if (index === -1) index = specs.findIndex((s) => s.languages.includes(key));
        if (index >= 0) specs[index] = { ...applyOverride(specs[index], value), enabled: value.enabled };
        else if (value.command && value.languages) specs.push({ ...applyOverride(spec(key, value.languages, [[value.command]], value.command), value), enabled: value.enabled });
    }
    return specs.filter((s) => s.enabled !== false);
}

/** The LSP language id, which differs from Monaco's for React files and shell scripts. */
export function lspLanguageId(languageId: string, path: string): string {
    if (languageId === 'typescript' && path.endsWith('.tsx')) return 'typescriptreact';
    if (languageId === 'javascript' && path.endsWith('.jsx')) return 'javascriptreact';
    if (languageId === 'shell') return 'shellscript';
    if (languageId === 'go.mod') return path.endsWith('go.work') ? 'go.work' : 'go.mod';
    return languageId;
}
