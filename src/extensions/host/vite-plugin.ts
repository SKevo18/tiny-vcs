import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import type { Plugin } from 'vite';

const PREFIX = 'virtual:tiny-vsc-exthost/';

const ENTRIES: Record<string, { file: string; format: 'iife' | 'cjs'; platform: 'browser' | 'node' }> = {
    worker: { file: './worker-main.ts', format: 'iife', platform: 'browser' },
    node: { file: './node-main.ts', format: 'cjs', platform: 'node' },
};

/**
 * Bundles the extension host runtimes into strings, `virtual:tiny-vsc-exthost/worker` (a classic worker
 * script) and `virtual:tiny-vsc-exthost/node` (a CommonJS file for the user's `node`). The window writes
 * them into blob workers and onto disk, so they must be single self-contained files in dev and in builds.
 */
export function extensionHostRuntimes(): Plugin {
    return {
        name: 'tiny-vsc-extension-host-runtimes',
        resolveId(id) {
            return id.startsWith(PREFIX) ? `\0${id}` : undefined;
        },
        async load(id) {
            if (!id.startsWith(`\0${PREFIX}`)) return undefined;
            const entry = ENTRIES[id.slice(PREFIX.length + 1)];
            if (!entry) return undefined;
            const bundle = await rolldown({ input: fileURLToPath(new URL(entry.file, import.meta.url)), platform: entry.platform, logLevel: 'warn' });
            try {
                const { output } = await bundle.generate({ format: entry.format, minify: false });
                const [chunk] = output;
                for (const module of chunk.moduleIds) if (!module.startsWith('\0') && !module.includes('node_modules')) this.addWatchFile(module);
                return `export default ${JSON.stringify(chunk.code)};`;
            } finally {
                await bundle.close();
            }
        },
    };
}
