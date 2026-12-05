import { basename, dirname, join } from '@/lib/paths';
import { appInfo } from '@/lib/platform';
import { exists, listDir, run, which } from './fsutil';

export type InterpreterKind = 'venv' | 'uv' | 'poetry' | 'pyenv' | 'conda' | 'homebrew' | 'global';

export interface Interpreter {
    path: string;
    kind: InterpreterKind;
    /** Environment name shown in parentheses, like `.venv`. */
    envName?: string;
    version?: string;
}

export const WORKSPACE_ENV_DIRS = ['.venv', 'venv', 'env'];

const versions = new Map<string, Promise<string | undefined>>();

function onWindows(): boolean {
    return appInfo().platform === 'windows';
}

/** Interpreter inside a virtual environment folder. */
export function envPython(envDir: string): string {
    return onWindows() ? join(envDir, 'Scripts', 'python.exe') : join(envDir, 'bin', 'python');
}

/** `3.13.1` from `python --version`, cached per path. */
export function interpreterVersion(path: string): Promise<string | undefined> {
    let version = versions.get(path);
    if (!version) {
        version = run(path, ['--version'], undefined, 5000).then((result) => /Python\s+(\S+)/.exec(`${result?.stdout ?? ''} ${result?.stderr ?? ''}`)?.[1]);
        versions.set(path, version);
    }
    return version;
}

export function forgetVersions(): void {
    versions.clear();
}

/** Virtual environments in the workspace root, the first one being the one used by default. */
export async function workspaceEnvs(root: string): Promise<Interpreter[]> {
    const usesUv = await exists(join(root, 'uv.lock'));
    const found = await Promise.all(
        WORKSPACE_ENV_DIRS.map(async (name): Promise<Interpreter | undefined> => {
            const path = envPython(join(root, name));
            if (!(await exists(path))) return undefined;
            return { path, kind: usesUv && name === '.venv' ? 'uv' : 'venv', envName: name };
        }),
    );
    return found.filter((i) => i !== undefined);
}

async function poetryEnvs(root: string): Promise<Interpreter[]> {
    if (!(await exists(join(root, 'poetry.lock'))) || !(await which('poetry'))) return [];
    const result = await run('poetry', ['env', 'info', '-p'], root);
    const envDir = result?.code === 0 ? result.stdout.trim() : '';
    if (!envDir) return [];
    return [{ path: envPython(envDir), kind: 'poetry', envName: basename(envDir) }];
}

async function pyenvEnvs(): Promise<Interpreter[]> {
    if (!(await which('pyenv'))) return [];
    const [rootResult, list] = await Promise.all([run('pyenv', ['root']), run('pyenv', ['versions', '--bare'])]);
    const pyenvRoot = rootResult?.stdout.trim();
    if (!pyenvRoot || list?.code !== 0) return [];
    return list.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((name) => ({ path: envPython(join(pyenvRoot, 'versions', name)), kind: 'pyenv' as const, envName: name }));
}

/** Parsed JSON output of a tool, or undefined when it printed something else, such as an older version without JSON output. */
function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function stringField(value: unknown, key: string): string | undefined {
    if (typeof value !== 'object' || value === null || !(key in value)) return undefined;
    const field: unknown = Reflect.get(value, key);
    return typeof field === 'string' ? field : undefined;
}

async function condaEnvs(): Promise<Interpreter[]> {
    if (!(await which('conda'))) return [];
    const result = await run('conda', ['env', 'list', '--json'], undefined, 15_000);
    if (result?.code !== 0) return [];
    const parsed = parseJson(result.stdout);
    const envs: unknown = typeof parsed === 'object' && parsed !== null && 'envs' in parsed ? parsed.envs : undefined;
    if (!Array.isArray(envs)) return [];
    return envs
        .filter((env): env is string => typeof env === 'string')
        .map((env, index) => ({ path: onWindows() ? join(env, 'python.exe') : join(env, 'bin', 'python'), kind: 'conda' as const, envName: index === 0 ? 'base' : basename(env) }));
}

async function uvPythons(): Promise<Interpreter[]> {
    if (!(await which('uv'))) return [];
    const result = await run('uv', ['python', 'list', '--only-installed', '--output-format', 'json']);
    if (result?.code !== 0) return [];
    const list = parseJson(result.stdout);
    if (!Array.isArray(list)) return [];
    return list.flatMap((entry: unknown) => {
        const path = stringField(entry, 'path');
        return path ? [{ path, kind: 'global' as const, version: stringField(entry, 'version') }] : [];
    });
}

async function homebrewPythons(): Promise<Interpreter[]> {
    if (onWindows()) return [];
    const dirs = ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin'];
    const listed = await Promise.all(dirs.map(async (dir) => (await listDir(dir)).map((entry) => ({ dir, name: entry.name }))));
    return listed
        .flat()
        .filter((entry) => /^python3(\.\d+)?$/.test(entry.name))
        .map((entry) => ({ path: join(entry.dir, entry.name), kind: 'homebrew' as const }));
}

async function pathPythons(): Promise<Interpreter[]> {
    const names = onWindows() ? ['python', 'python3', 'py'] : ['python3', 'python'];
    const paths = await Promise.all(names.map(which));
    return paths.filter((p) => p !== undefined).map((path) => ({ path, kind: 'global' as const }));
}

/** Every interpreter Tiny VSC can find, workspace environments first, with versions filled in. */
export async function discoverInterpreters(root: string | undefined): Promise<Interpreter[]> {
    const groups = await Promise.all([
        root ? workspaceEnvs(root) : [],
        root ? poetryEnvs(root) : [],
        pyenvEnvs(),
        condaEnvs(),
        pathPythons(),
        homebrewPythons(),
        uvPythons(),
    ]);
    const unique = new Map<string, Interpreter>();
    for (const interpreter of groups.flat()) if (!unique.has(interpreter.path)) unique.set(interpreter.path, interpreter);
    const all = await Promise.all(
        [...unique.values()].map(async (interpreter) => ({ ...interpreter, version: interpreter.version ?? (await interpreterVersion(interpreter.path)) })),
    );
    return all.filter((i) => i.version !== undefined);
}

/** Describes an interpreter like VS Code, `3.13.1 ('.venv': venv)`. */
export function interpreterLabel(interpreter: Interpreter): string {
    const version = interpreter.version ?? basename(interpreter.path);
    return interpreter.envName ? `${version} ('${interpreter.envName}': ${interpreter.kind})` : version;
}

/** Kind and environment name of an interpreter path, guessed from where it lives. */
export function classify(path: string, root: string | undefined): Interpreter {
    const envDir = dirname(dirname(path));
    const envName = basename(envDir);
    if (root && dirname(envDir) === root && WORKSPACE_ENV_DIRS.includes(envName)) return { path, kind: 'venv', envName };
    if (/[\\/]pyenv[\\/]versions[\\/]|[\\/]\.pyenv[\\/]versions[\\/]/.test(path)) return { path, kind: 'pyenv', envName };
    if (/[\\/]pypoetry[\\/]virtualenvs[\\/]/.test(path)) return { path, kind: 'poetry', envName };
    if (/[\\/](ana|mini)conda\d*[\\/]|[\\/]conda[\\/]envs[\\/]/.test(path)) return { path, kind: 'conda', envName };
    if (/^(\/opt\/homebrew|\/usr\/local|\/home\/linuxbrew)\//.test(path)) return { path, kind: 'homebrew' };
    return { path, kind: 'global' };
}
