import type { Transport } from './protocol';
import { type CommonJsFactory, runCommonJs } from './require-shim';
import { type ExtensionModule, startExtensionHost } from './runtime/extension-host';
import { initData } from './runtime/host';

interface WorkerScope {
    __tinyVscFactory?: CommonJsFactory;
    process?: unknown;
    postMessage(message: string): void;
    addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

// The tsconfig has no WebWorker lib, so the worker global is described by the members this file uses.
const scope = globalThis as unknown as WorkerScope;

const NODE_PLATFORMS = { macos: 'darwin', linux: 'linux', windows: 'win32' } as const;

/**
 * A minimal `process` for browser bundles that read `process.env` or `process.platform` without checking. It
 * claims no Node version, so bundles do not mistake the worker for Node.
 */
function provideProcess() {
    if (scope.process !== undefined) return;
    const platform = NODE_PLATFORMS[initData().platform];
    scope.process = {
        env: {},
        platform,
        argv: [],
        versions: {},
        browser: true,
        cwd: () => '/',
        nextTick: (callback: (...args: unknown[]) => void, ...args: unknown[]) => queueMicrotask(() => callback(...args)),
    };
}

const transport: Transport = {
    send: (data) => scope.postMessage(data),
    onMessage: (listener) => scope.addEventListener('message', (event) => listener(String(event.data))),
};

startExtensionHost(transport, async (extension, vscode) => {
    const factory = scope.__tinyVscFactory;
    if (!factory) throw new Error(`The worker for ${extension.id} has no extension code`);
    provideProcess();
    const entry = extension.manifest.browser ?? '';
    return runCommonJs(factory, `${extension.path}/${entry.replace(/^\.\//, '')}`, { vscode }) as ExtensionModule;
});
