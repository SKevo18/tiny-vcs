import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import { extensionHostRuntimes } from './src/extensions/host/vite-plugin';

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
    plugins: [solid(), extensionHostRuntimes()],
    resolve: {
        alias: [
            { find: /^@\//, replacement: fileURLToPath(new URL('./src/', import.meta.url)) },
            { find: /^@ext\//, replacement: fileURLToPath(new URL('./extensions/', import.meta.url)) },
        ],
    },
    clearScreen: false,
    server: {
        port: 1420,
        strictPort: true,
        host: host || false,
        hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
        watch: { ignored: ['**/src-tauri/**', '**/crates/**', '**/target/**'] },
    },
    envPrefix: ['VITE_', 'TAURI_ENV_'],
    worker: { format: 'es' },
    build: {
        target: ['safari17', 'chrome120'],
        chunkSizeWarningLimit: 16_000,
        sourcemap: false,
    },
});
