import type { Transport } from './protocol';
import { type CommonJsFactory, runCommonJs } from './require-shim';
import { type ExtensionModule, startExtensionHost } from './runtime/extension-host';

interface WorkerScope {
    __tinyVscFactory?: CommonJsFactory;
    postMessage(message: string): void;
    addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

// The tsconfig has no WebWorker lib, so the worker global is described by the members this file uses.
const scope = globalThis as unknown as WorkerScope;

const transport: Transport = {
    send: (data) => scope.postMessage(data),
    onMessage: (listener) => scope.addEventListener('message', (event) => listener(String(event.data))),
};

startExtensionHost(transport, async (extension, vscode) => {
    const factory = scope.__tinyVscFactory;
    if (!factory) throw new Error(`The worker for ${extension.id} has no extension code`);
    const entry = extension.manifest.browser ?? '';
    return runCommonJs(factory, `${extension.path}/${entry.replace(/^\.\//, '')}`, { vscode }) as ExtensionModule;
});
