import { call } from '../../lib/rpc';
import { errorMessage } from '../../lib/format';
import { notify } from '../../workbench/notifications';
import type { ExtensionDescription } from '../registry';
import { parseJsonc, parsePlist } from './parse';

const builtinFiles = import.meta.glob<string>(['/extensions/*/**/*.{json,tmLanguage,tmTheme,plist,md}', '!/extensions/*/src/**', '!/extensions/**/node_modules/**'], { query: '?raw', import: 'default' });

/** Resolves a manifest path like `./syntaxes/a.json` against the extension folder. */
export function extensionFile(extension: ExtensionDescription, relativePath: string): string {
    const parts: string[] = [];
    for (const part of relativePath.replaceAll('\\', '/').split('/')) {
        if (part === '..') parts.pop();
        else if (part && part !== '.') parts.push(part);
    }
    return `${extension.path.replace(/[\\/]+$/, '')}/${parts.join('/')}`;
}

/** Reads a text file of an extension. Built-ins read from the bundle, installed extensions from disk. */
export async function readExtensionText(extension: ExtensionDescription, relativePath: string): Promise<string> {
    return readText(extension.kind === 'builtin', extensionFile(extension, relativePath));
}

async function readText(builtin: boolean, path: string): Promise<string> {
    if (builtin) {
        const load = builtinFiles[path];
        if (!load) throw new Error(`${path} is not bundled`);
        return load();
    }
    return (await call<{ content: string }>('fs.readFile', { path })).content;
}

/** Reads a JSON or plist file by absolute path within an extension, picking the format from the content. */
export async function readStructuredFile(extension: ExtensionDescription, path: string): Promise<unknown> {
    const text = await readText(extension.kind === 'builtin', path);
    return text.trimStart().startsWith('<') ? parsePlist(text) : parseJsonc(text, path);
}

/** Tells the user that part of an extension's contributions could not load. */
export function reportContributionError(extension: ExtensionDescription, what: string, err: unknown): void {
    notify.warn(`${extension.manifest.displayName ?? extension.id}: cannot load ${what}: ${errorMessage(err)}`);
}
