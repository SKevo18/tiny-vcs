/** The function a CommonJS bundle's code is wrapped in, with Node's module parameters. */
export type CommonJsFactory = (exports: unknown, require: (name: string) => unknown, module: { exports: unknown }, filename: string, dirname: string) => void;

export interface CommonJsModule {
    exports: unknown;
    id: string;
    filename: string;
    loaded: boolean;
    children: unknown[];
    paths: string[];
}

/**
 * Runs a webpack or esbuild browser bundle the way Node would run a CommonJS file. Only the given
 * modules can be required, a web extension host has no file system to resolve others from.
 */
export function runCommonJs(factory: CommonJsFactory, filename: string, modules: Readonly<Record<string, unknown>>): unknown {
    const dirname = filename.slice(0, Math.max(0, filename.lastIndexOf('/')));
    const module: CommonJsModule = { exports: {}, id: filename, filename, loaded: false, children: [], paths: [] };
    const require = Object.assign(
        (name: string): unknown => {
            if (Object.hasOwn(modules, name)) return modules[name];
            throw new Error(`Cannot find module '${name}'. The web extension host only provides ${Object.keys(modules).map((m) => `'${m}'`).join(', ')}, so the extension must bundle its other modules.`);
        },
        { cache: {}, resolve: (name: string) => name },
    );
    factory.call(module.exports, module.exports, require, module, filename, dirname);
    module.loaded = true;
    return module.exports;
}

/**
 * Wraps extension code into a classic worker script that defines its factory and then runs the host
 * runtime. The production CSP allows `blob:` workers but not `eval`, so the code has to be part of the
 * worker's own script.
 */
export function workerScript(runtime: string, code: string, sourceName: string): string {
    return `self.__tinyVscFactory = function (exports, require, module, __filename, __dirname) {\n${code}\n};\n${runtime}\n//# sourceURL=${encodeURI(sourceName)}\n`;
}

/**
 * The `vscode` module of each extension in a shared Node host. Like VS Code, `require('vscode')` gets the API of
 * the extension whose folder holds the requiring file. Folders are registered under every name Node may report,
 * such as the real path behind a symlink like macOS's `/tmp`.
 */
export class VscodeModules<T> {
    readonly #roots = new Map<string, T>();
    readonly #ignoreCase: boolean;
    #latest: T | undefined;

    constructor(ignoreCase = false) {
        this.#ignoreCase = ignoreCase;
    }

    #key(path: string): string {
        const slashed = path.replaceAll('\\', '/');
        return this.#ignoreCase ? slashed.toLowerCase() : slashed;
    }

    add(folders: readonly string[], api: T): void {
        for (const folder of folders) this.#roots.set(this.#key(folder).replace(/\/*$/, '/'), api);
        this.#latest = api;
    }

    /**
     * The API for a requiring file, from the deepest extension folder that contains it. A file outside every
     * extension, like code evaluated without a file name, gets the extension that activated last.
     */
    resolve(file: string): T | undefined {
        const key = this.#key(file);
        let best: [string, T] | undefined;
        for (const [root, api] of this.#roots) if (key.startsWith(root) && (!best || root.length > best[0].length)) best = [root, api];
        return best ? best[1] : this.#latest;
    }
}
