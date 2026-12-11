import * as jsonc from 'jsonc-parser';
import type { Configuration } from 'markdownlint';
import { basename, dirname, isInside, join } from '@/lib/paths';
import { on } from '@/lib/rpc';
import { workspaceRoot } from '@/workspace';
import { readText } from './fsutil';

const CONFIG_FILES = ['.markdownlint-cli2.jsonc', '.markdownlint.jsonc', '.markdownlint.json'];
// A Set because an object literal cannot hold `__proto__` as an own key.
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Config found for a folder, keyed by folder path. Cleared whenever a config file changes. */
const cache = new Map<string, Promise<Configuration | undefined>>();

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Copies the keys of each source into a fresh object, later sources winning, skipping keys that would touch prototypes. */
export function mergeConfig(...sources: (Record<string, unknown> | undefined)[]): Configuration {
    const merged: Record<string, unknown> = {};
    for (const source of sources) {
        if (!source) continue;
        for (const [key, value] of Object.entries(source)) {
            if (!UNSAFE_KEYS.has(key)) merged[key] = value;
        }
    }
    return merged;
}

function parse(text: string): Record<string, unknown> | undefined {
    const value: unknown = jsonc.parse(text, [], { allowTrailingComma: true });
    return isObject(value) ? value : undefined;
}

/** Reads one config file and the files it extends, relative to its folder. */
async function readConfigFile(path: string, depth = 0): Promise<Configuration | undefined> {
    const text = await readText(path);
    if (text === undefined) return undefined;
    let parsed = parse(text);
    if (parsed && basename(path).startsWith('.markdownlint-cli2')) parsed = isObject(parsed.config) ? parsed.config : undefined;
    if (!parsed) return undefined;
    const { extends: base, ...rest } = parsed;
    if (typeof base === 'string' && depth < 4 && !base.startsWith('markdownlint/')) {
        const parent = await readConfigFile(join(dirname(path), ...base.split('/')), depth + 1);
        return mergeConfig(parent, rest);
    }
    return mergeConfig(rest);
}

async function configForDir(dir: string, root: string | undefined): Promise<Configuration | undefined> {
    for (const name of CONFIG_FILES) {
        const config = await readConfigFile(join(dir, name));
        if (config) return config;
    }
    const parent = dirname(dir);
    if (parent === dir || parent === '.' || (root !== undefined && dir === root) || (root !== undefined && !isInside(root, parent))) return undefined;
    return cachedConfig(parent, root);
}

function cachedConfig(dir: string, root: string | undefined): Promise<Configuration | undefined> {
    let found = cache.get(dir);
    if (!found) {
        found = configForDir(dir, root);
        cache.set(dir, found);
    }
    return found;
}

/** The nearest `.markdownlint.json(c)` config walking up from the file to the workspace root. */
export function fileConfig(path: string): Promise<Configuration | undefined> {
    const root = workspaceRoot();
    const dir = dirname(path);
    return cachedConfig(dir, root && isInside(root, dir) ? root : undefined);
}

export function isConfigFile(path: string): boolean {
    return /^\.markdownlint(-cli2)?\.jsonc?$/.test(basename(path));
}

/** Forgets cached configs when a config file changes on disk. Calls `changed` so open documents lint again. */
export function watchConfigFiles(changed: () => void): void {
    on<{ changes: { path: string }[]; overflow?: boolean }>('fs.changed', (event) => {
        if (!event.overflow && !event.changes.some((c) => isConfigFile(c.path))) return;
        cache.clear();
        changed();
    });
}
