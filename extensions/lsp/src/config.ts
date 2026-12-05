import { configuredKeys, setting } from '@/lib/settings';
import { SETTINGS } from '@/lib/settings-schema';
import type { ServerSpec } from './servers';

type Settings = Record<string, unknown>;

function isObject(value: unknown): value is Settings {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function setPath(target: Settings, path: string[], value: unknown) {
    let current = target;
    for (const part of path.slice(0, -1)) {
        if (part === '__proto__' || part === 'constructor' || part === 'prototype') return;
        if (!isObject(current[part])) current[part] = {};
        current = current[part] as Settings;
    }
    const last = path.at(-1);
    if (last && last !== '__proto__') current[last] = value;
}

function merge(target: Settings, source: Settings): Settings {
    for (const [key, value] of Object.entries(source)) {
        if (key === '__proto__') continue;
        target[key] = isObject(value) && isObject(target[key]) ? merge({ ...(target[key] as Settings) }, value) : value;
    }
    return target;
}

function lookup(source: unknown, path: string[]): unknown {
    let current = source;
    for (const part of path) {
        if (!isObject(current) || !Object.hasOwn(current, part)) return undefined;
        current = current[part];
    }
    return current;
}

/**
 * Builds the value of a settings section such as `gopls` or `python.analysis` from Tiny VSC settings,
 * the way VS Code does. Dotted top-level keys become nested objects while keys inside an object value
 * stay as written, so `"gopls": {"formatting.gofumpt": true}` reaches gopls unchanged. Entries of
 * `lsp.servers[name].settings` win.
 */
export function configurationSection(section: string, server: ServerSpec, languageId?: string): unknown {
    const result: Settings = {};
    const keys = new Set([...Object.keys(SETTINGS), ...configuredKeys()]);
    const exact = setting<unknown>(section, languageId);
    if (exact !== undefined && !isObject(exact)) return exact;
    if (isObject(exact)) merge(result, exact);
    const prefix = `${section}.`;
    for (const key of keys) {
        if (!key.startsWith(prefix)) continue;
        const value = setting<unknown>(key, languageId);
        if (value !== undefined) setPath(result, key.slice(prefix.length).split('.'), value);
    }
    if (section.startsWith('basedpyright')) {
        const python = configurationSection(section.replace(/^basedpyright/, 'python'), { ...server, settings: undefined }, languageId);
        if (isObject(python)) merge(result, merge(python, { ...result }));
    }
    const extra = lookup(server.settings ?? {}, section.split('.'));
    if (isObject(extra)) merge(result, extra);
    else if (extra !== undefined) return extra;
    return Object.keys(result).length > 0 ? result : null;
}

/** Settings pushed with `workspace/didChangeConfiguration`, keyed by the server's sections. */
export function pushedSettings(server: ServerSpec): Settings {
    const out: Settings = {};
    for (const section of server.sections) {
        const value = configurationSection(section, server);
        if (value !== null) setPath(out, section.split('.'), value);
    }
    return out;
}
