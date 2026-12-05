import { contributedDebugger } from '@/extensions/contributions/debuggers';
import { createAdapterDescriptor, hasDescriptorFactory, type InlineAdapter } from '@/extensions/host/main/debug';
import type { AdapterDescriptorDto, DebugSessionDto } from '@/extensions/host/runtime/debug-dto';
import { dirname, join } from '@/lib/paths';
import { isWindows } from '@/lib/platform';
import { call } from '@/lib/rpc';
import { getExtensionExports } from '@/extensions/registry';
import type { LanguagesApi } from '@ext/languages/src';
import { setting } from '@/lib/settings';
import { workspaceRoot } from '@/workspace';
import type { LaunchConfig } from './config';
import type { AdapterEndpoint } from './transport';

/** A user override from `debug.adapters`, keyed by debug type. `${port}` in args becomes a free TCP port. */
export interface AdapterOverride {
    command: string;
    args?: string[];
}

export interface ResolvedAdapter {
    endpoint: AdapterEndpoint;
    /** Arguments of the launch or attach request. */
    args: LaunchConfig;
    /** True when an extension supplied the adapter, through its descriptor factory or its `contributes.debuggers` program. */
    fromExtension?: boolean;
}

/** A setup problem the user can fix, shown as a notification rather than an error trace. */
export class AdapterUnavailableError extends Error {
    constructor(
        message: string,
        readonly detail?: string,
    ) {
        super(message);
        this.name = 'AdapterUnavailableError';
    }
}

const TYPE_ALIASES: Record<string, string> = { python: 'debugpy', debugpy: 'debugpy', go: 'go', node: 'node', 'pwa-node': 'node', php: 'php' };

export function adapterKind(type: string): string | undefined {
    return TYPE_ALIASES[type];
}

function override(type: string): AdapterOverride | undefined {
    const all = setting<Record<string, AdapterOverride> | undefined>('debug.adapters') ?? {};
    const entry = all[type] ?? Object.entries(all).find(([key]) => TYPE_ALIASES[key] === TYPE_ALIASES[type])?.[1];
    return entry && typeof entry.command === 'string' ? entry : undefined;
}

async function which(command: string): Promise<string | undefined> {
    return (await call<string | null>('lsp.which', { command })) ?? undefined;
}

async function exists(path: string): Promise<boolean> {
    return (await call<unknown>('fs.stat', { path })) !== null;
}

function cwdOf(config: LaunchConfig): string {
    if (typeof config.cwd === 'string' && config.cwd) return config.cwd;
    const root = workspaceRoot();
    if (root) return root;
    return typeof config.program === 'string' ? dirname(config.program) : '/';
}

/** The interpreter from the config, then the one the Python support selected, the setting, the workspace `.venv` and python3. */
async function pythonInterpreter(config: LaunchConfig): Promise<string> {
    const fromConfig = Array.isArray(config.python) ? config.python[0] : config.python;
    if (typeof fromConfig === 'string' && fromConfig) return fromConfig;
    const selected = getExtensionExports<LanguagesApi>('tiny-vsc.languages')?.activePythonInterpreter();
    if (selected) return selected;
    const configured = setting<string>('python.defaultInterpreterPath');
    if (configured && configured !== 'python3' && configured !== 'python') return configured;
    const root = workspaceRoot();
    if (root) {
        for (const venv of ['.venv', 'venv']) {
            const candidate = isWindows ? join(root, venv, 'Scripts', 'python.exe') : join(root, venv, 'bin', 'python');
            if (await exists(candidate)) return candidate;
        }
    }
    return isWindows ? 'python' : 'python3';
}

async function resolveDebugpy(config: LaunchConfig): Promise<ResolvedAdapter> {
    const python = await pythonInterpreter(config);
    const custom = override(config.type);
    const args = config.request === 'launch' && config.python === undefined ? { ...config, python: [python] } : config;
    if (custom) return { endpoint: { kind: 'stdio', command: custom.command, args: custom.args ?? [], cwd: cwdOf(config) }, args };
    if (!(await which(python))) throw new AdapterUnavailableError(`The Python interpreter ${python} was not found.`, 'Set "python" in the launch configuration or the python.defaultInterpreterPath setting.');
    const probe = await call<{ code: number | null }>('proc.run', { command: python, args: ['-c', 'import debugpy'], cwd: cwdOf(config), timeoutMs: 15_000 });
    if (probe.code !== 0) throw new AdapterUnavailableError(`debugpy is not installed for ${python}.`, `Install it with: ${python} -m pip install debugpy`);
    return { endpoint: { kind: 'stdio', command: python, args: ['-m', 'debugpy.adapter'], cwd: cwdOf(config) }, args };
}

async function dlvPath(): Promise<string> {
    const custom = override('go');
    if (custom) return custom.command;
    const found = await which('dlv');
    if (found) return found;
    const info = await call<{ home: string | null }>('app.info');
    const env = await call<Record<string, string>>('proc.env');
    const candidates = [env.GOBIN, env.GOPATH && join(env.GOPATH, 'bin'), info.home && join(info.home, 'go', 'bin')].filter((d): d is string => Boolean(d));
    for (const dir of candidates) {
        const candidate = join(dir, isWindows ? 'dlv.exe' : 'dlv');
        if (await exists(candidate)) return candidate;
    }
    throw new AdapterUnavailableError('Delve (dlv) was not found.', 'Install it with: go install github.com/go-delve/delve/cmd/dlv@latest, or set debug.adapters.go.command.');
}

/** Picks `test` for test files and `debug` otherwise, like the Go extension does for mode `auto`. */
async function goMode(config: LaunchConfig, program: string): Promise<string> {
    if (config.mode !== 'auto' && config.mode !== undefined) return String(config.mode);
    if (program.endsWith('_test.go')) return 'test';
    const stat = await call<{ kind: string } | null>('fs.stat', { path: program });
    if (stat?.kind !== 'dir') return 'debug';
    const entries = await call<{ name: string }[]>('fs.readDir', { path: program });
    const onlyTests = entries.some((e) => e.name.endsWith('_test.go')) && !entries.some((e) => e.name.endsWith('.go') && !e.name.endsWith('_test.go'));
    return onlyTests ? 'test' : 'debug';
}

async function resolveGo(config: LaunchConfig): Promise<ResolvedAdapter> {
    if (config.request === 'attach' && config.mode === 'remote') {
        const port = Number(config.port);
        if (!port) throw new AdapterUnavailableError('A remote Go attach configuration needs a "port".');
        return { endpoint: { kind: 'tcp', host: typeof config.host === 'string' ? config.host : '127.0.0.1', port }, args: config };
    }
    if (config.request === 'attach' && !config.processId) throw new AdapterUnavailableError('A local Go attach configuration needs a "processId".');
    const dlv = await dlvPath();
    const port = await call<number>('dap.freePort');
    const program = typeof config.program === 'string' ? config.program : undefined;
    const args: LaunchConfig = { ...config };
    let cwd = cwdOf(config);
    if (config.request === 'launch') {
        if (!program) throw new AdapterUnavailableError('A Go launch configuration needs a "program".');
        args.mode = await goMode(config, program);
        // dlv runs go build in its own working directory, which has to be inside the program's module.
        // The "cwd" of the configuration still reaches dlv as the working directory of the program.
        cwd = program.endsWith('.go') ? dirname(program) : program;
    }
    const custom = override('go');
    const spawnArgs = (custom?.args ?? ['dap', '--listen=127.0.0.1:${port}']).map((a) => a.replaceAll('${port}', String(port)));
    // PWD keeps symlinked paths such as /tmp intact in the file names that go build records.
    return { endpoint: { kind: 'tcp', host: '127.0.0.1', port, spawn: { command: dlv, args: spawnArgs, cwd, env: { PWD: cwd } } }, args };
}

async function resolveTcpServer(config: LaunchConfig, binary: string, install: string): Promise<ResolvedAdapter> {
    const custom = override(config.type);
    const command = custom?.command ?? (await which(binary));
    if (!command) throw new AdapterUnavailableError(`${binary} was not found on PATH.`, install);
    const port = await call<number>('dap.freePort');
    const spawnArgs = (custom?.args ?? ['${port}', '127.0.0.1']).map((a) => a.replaceAll('${port}', String(port)));
    return { endpoint: { kind: 'tcp', host: '127.0.0.1', port, spawn: { command, args: spawnArgs, cwd: cwdOf(config) } }, args: { ...config, type: 'pwa-node' } };
}

async function resolvePhp(config: LaunchConfig): Promise<ResolvedAdapter> {
    const custom = override('php');
    const command = custom?.command ?? (await which('php-debug-adapter')) ?? (await which('php-debug'));
    if (!command) throw new AdapterUnavailableError('The PHP debug adapter was not found on PATH.', 'Install vscode-php-debug and put a php-debug-adapter launcher on PATH, or set debug.adapters.php.');
    return { endpoint: { kind: 'stdio', command, args: custom?.args ?? [], cwd: cwdOf(config) }, args: config };
}

async function builtinAdapter(config: LaunchConfig): Promise<ResolvedAdapter> {
    switch (adapterKind(config.type)) {
        case 'debugpy':
            return resolveDebugpy(config);
        case 'go':
            return resolveGo(config);
        case 'node':
            return resolveTcpServer(config, 'js-debug-adapter', 'Node debugging needs the js-debug DAP server. Download js-debug-dap from the vscode-js-debug releases and put its js-debug-adapter launcher on PATH.');
        case 'php':
            return resolvePhp(config);
        default: {
            const custom = override(config.type);
            if (custom) return { endpoint: { kind: 'stdio', command: custom.command, args: custom.args ?? [], cwd: cwdOf(config) }, args: config };
            throw new AdapterUnavailableError(`Tiny VSC has no debug adapter for type "${config.type}".`, 'Add one to the debug.adapters setting with a command and args.');
        }
    }
}

type ExecutableDescriptor = Extract<AdapterDescriptorDto, { kind: 'executable' }>;

/** The adapter program of a debugger contribution, which VS Code also hands to descriptor factories. */
function contributedExecutable(type: string): ExecutableDescriptor | undefined {
    const entry = contributedDebugger(type);
    if (!entry?.program) return undefined;
    if (entry.runtime) return { kind: 'executable', command: entry.runtime, args: [entry.program, ...entry.args] };
    return { kind: 'executable', command: entry.program, args: entry.args };
}

function endpointOf(descriptor: AdapterDescriptorDto, inline: InlineAdapter | undefined, config: LaunchConfig): AdapterEndpoint {
    switch (descriptor.kind) {
        case 'executable':
            return { kind: 'stdio', command: descriptor.command, args: descriptor.args, cwd: descriptor.cwd ?? cwdOf(config), env: descriptor.env };
        case 'server':
            return { kind: 'tcp', host: descriptor.host ?? '127.0.0.1', port: descriptor.port };
        case 'pipe':
            return { kind: 'pipe', path: descriptor.path };
        case 'inline':
            if (!inline) throw new Error('The extension returned an inline debug adapter without an implementation.');
            return { kind: 'inline', adapter: inline };
    }
}

/**
 * Finds the adapter for a resolved configuration and checks that it is installed. An extension's descriptor
 * factory comes first, then the program its debugger contribution names, then Tiny VSC's own adapters and
 * the debug.adapters setting.
 */
export async function resolveAdapter(config: LaunchConfig, session: DebugSessionDto): Promise<ResolvedAdapter> {
    const executable = contributedExecutable(config.type);
    if (hasDescriptorFactory(config.type)) {
        const created = await createAdapterDescriptor(session, executable);
        if (created) return { endpoint: endpointOf(created.descriptor, created.inline, config), args: config, fromExtension: true };
    }
    if (executable) return { endpoint: endpointOf(executable, undefined, config), args: config, fromExtension: true };
    return builtinAdapter(config);
}
