import Module from 'node:module';
import path from 'node:path';
import type { Transport } from './protocol';
import { type ExtensionModule, startExtensionHost } from './runtime/extension-host';

type Load = (request: string, parent: { filename?: string | null } | undefined, isMain: boolean) => unknown;

// `Module._load` is Node's internal loader. It is untyped, and hooking it is how VS Code serves `require('vscode')`.
const loader = Module as unknown as { _load: Load };

const apis = new Map<string, Record<string, unknown>>();
const originalLoad = loader._load;
loader._load = function load(request, parent, isMain) {
    if (request === 'vscode') {
        const file = parent?.filename ?? '';
        for (const [root, api] of apis) if (file.startsWith(root)) return api;
        const [first] = apis.values();
        if (first) return first;
    }
    return originalLoad.call(this, request, parent, isMain);
};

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
    apis.set(`${extension.path}${path.sep}`, vscode);
    const entry = path.resolve(extension.path, extension.manifest.main ?? '');
    const required = Module.createRequire(entry)(entry) as ExtensionModule;
    return required;
});
