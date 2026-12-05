import buffer from 'node:buffer';
import { realpathSync } from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Transport } from './protocol';
import { VscodeModules } from './require-shim';
import { type ExtensionModule, startExtensionHost } from './runtime/extension-host';

type Load = (request: string, parent: { filename?: string | null } | undefined, isMain: boolean) => unknown;

// `Module._load` is Node's internal loader. It is untyped, and hooking it is how VS Code serves `require('vscode')`.
const loader = Module as unknown as { _load: Load };

// macOS and Windows volumes are usually case-insensitive, so a folder may be reported in another case.
const apis = new VscodeModules<Record<string, unknown>>(process.platform !== 'linux');
const originalLoad = loader._load;
loader._load = function load(request, parent, isMain) {
    if (request === 'vscode') {
        const api = apis.resolve(parent?.filename ?? '');
        if (api) return api;
    }
    return originalLoad.call(this, request, parent, isMain);
};

interface EsmHooks {
    resolve(specifier: string, context: { parentURL?: string }, next: (specifier: string, context: object) => object): object;
    load(url: string, context: object, next: (url: string, context: object) => object): object;
}

const API_URL = 'tiny-vsc-api:';
const esmApis = new Map<string, Record<string, unknown>>();
Object.defineProperty(globalThis, '__tinyVscEsmApi', { value: (url: string) => esmApis.get(url) });

/** The source of a synthetic ES module that re-exports the `vscode` API an `import` from `parentUrl` gets. */
function esmSource(url: string, parentUrl: string): string {
    const api = apis.resolve(parentUrl.startsWith('file:') ? fileURLToPath(parentUrl) : parentUrl) ?? {};
    esmApis.set(url, api);
    const names = Object.keys(api).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
    return [`const api = globalThis.__tinyVscEsmApi(${JSON.stringify(url)});`, 'export default api;', ...names.map((name) => `export const ${name} = api.${name};`)].join('\n');
}

// `Module.registerHooks` (Node 22.15 and later) is missing from the Node typings, so its shape is spelled out.
const registerHooks = (Module as unknown as { registerHooks?: (hooks: EsmHooks) => void }).registerHooks;
// ES module extensions `import` from 'vscode', which only these hooks can serve. Older Node runs CommonJS ones only.
registerHooks?.({
    resolve: (specifier, context, next) => (specifier === 'vscode' ? { url: `${API_URL}${encodeURIComponent(context.parentURL ?? '')}`, shortCircuit: true } : next(specifier, context)),
    load: (url, context, next) => (url.startsWith(API_URL) ? { format: 'module', source: esmSource(url, decodeURIComponent(url.slice(API_URL.length))), shortCircuit: true } : next(url, context)),
});

// Node 25 removed `buffer.SlowBuffer`, which common dependencies like buffer-equal-constant-time still patch at load.
// VS Code's Node still has it, so the system Node gets a stand-in.
const legacyBuffer = buffer as typeof buffer & { SlowBuffer?: unknown };
if (legacyBuffer.SlowBuffer === undefined) legacyBuffer.SlowBuffer = Object.assign((size: number) => Buffer.allocUnsafeSlow(size), { prototype: Buffer.prototype });

const protocolOut = process.stdout.write.bind(process.stdout);
// Extensions log with console.log, which would corrupt the framed protocol on stdout, so their output goes to stderr.
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;

function frames(onMessage: (data: string) => void): (chunk: Buffer) => void {
    let buffer = Buffer.alloc(0);
    return (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
            const headerEnd = buffer.indexOf('\r\n\r\n');
            if (headerEnd === -1) return;
            const length = Number(/content-length:\s*(\d+)/i.exec(buffer.subarray(0, headerEnd).toString('ascii'))?.[1] ?? Number.NaN);
            if (Number.isNaN(length)) throw new Error('extension host frame without Content-Length');
            const start = headerEnd + 4;
            if (buffer.length < start + length) return;
            const body = buffer.subarray(start, start + length).toString('utf8');
            buffer = buffer.subarray(start + length);
            onMessage(body);
        }
    };
}

const listeners: ((data: string) => void)[] = [];
process.stdin.on('data', frames((data) => listeners.forEach((l) => l(data))));
process.stdin.on('end', () => process.exit(0));

const transport: Transport = {
    send: (data) => {
        protocolOut(`Content-Length: ${Buffer.byteLength(data, 'utf8')}\r\n\r\n${data}`);
    },
    onMessage: (listener) => listeners.push(listener),
};

process.on('uncaughtException', (err) => console.error('Uncaught exception in an extension', err));
process.on('unhandledRejection', (reason) => console.error('Unhandled rejection in an extension', reason));

startExtensionHost(transport, async (extension, vscode) => {
    // Node reports module paths with symlinks resolved, so the real folder is registered too.
    apis.add([extension.path, realpathSync(extension.path)], vscode);
    const entry = path.resolve(extension.path, extension.manifest.main ?? '');
    const required = Module.createRequire(entry)(entry) as ExtensionModule;
    return required;
});
