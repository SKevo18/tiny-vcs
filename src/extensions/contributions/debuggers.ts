import { createSignal } from 'solid-js';
import type { Disposer } from '../../lib/emitter';
import { join } from '../../lib/paths';
import { isMac, isWindows } from '../../lib/platform';
import type { ExtensionDescription } from '../registry';
import { isRecord } from './parse';

/** A launch configuration as written in launch.json or offered by an extension. */
export type DebugConfiguration = Record<string, unknown> & { type: string; name: string; request: string };

export interface ConfigurationSnippet {
    label: string;
    description?: string;
    body: Record<string, unknown>;
}

/** One `contributes.debuggers` entry of an installed extension. */
export interface ContributedDebugger {
    type: string;
    label: string;
    extensionId: string;
    extensionPath: string;
    /** Absolute path of the adapter program, run with `runtime` when given. */
    program?: string;
    runtime?: string;
    args: string[];
    languages: string[];
    configurationAttributes: Record<string, unknown>;
    initialConfigurations: DebugConfiguration[];
    configurationSnippets: ConfigurationSnippet[];
    /** `${command:name}` variables mapped to the commands that compute them. */
    variables: Record<string, string>;
}

const [debuggers, setDebuggers] = createSignal<readonly ContributedDebugger[]>([]);

/** The debugger types installed extensions contribute. Reactive. */
export function contributedDebuggers(): readonly ContributedDebugger[] {
    return debuggers();
}

/**
 * The contributed debugger of a type. Entries without a label only add to another extension's debugger, so
 * the labeled one leads and the others fill in its adapter program and variables, like VS Code merges them.
 */
export function contributedDebugger(type: string): ContributedDebugger | undefined {
    const matching = debuggers().filter((d) => d.type === type);
    const main = matching.find((d) => d.label) ?? matching[0];
    if (!main) return undefined;
    return matching.reduce((merged, d) => {
        if (d === main) return merged;
        const adapter = merged.program ? {} : { program: d.program, runtime: d.runtime, args: d.args };
        return { ...merged, ...adapter, variables: { ...d.variables, ...merged.variables } };
    }, main);
}

function strings(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function isConfiguration(value: unknown): value is DebugConfiguration {
    return isRecord(value) && typeof value.type === 'string' && typeof value.name === 'string' && typeof value.request === 'string';
}

function platformValue(entry: Record<string, unknown>, key: string, platform: string): unknown {
    const overlay = entry[platform];
    return isRecord(overlay) && overlay[key] !== undefined ? overlay[key] : entry[key];
}

function snippets(value: unknown): ConfigurationSnippet[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
        if (!isRecord(entry) || typeof entry.label !== 'string' || !isRecord(entry.body)) return [];
        return [{ label: entry.label, description: typeof entry.description === 'string' ? entry.description : undefined, body: entry.body }];
    });
}

/**
 * Turns a value of a configuration snippet into plain JSON. Snippet placeholders become their default text,
 * and a string starting with `^` holds raw JSON, like VS Code inserts it.
 */
export function snippetValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(snippetValue);
    if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, snippetValue(v)]));
    if (typeof value !== 'string') return value;
    const text = value
        .replaceAll(/\$\{\d+:((?:\\.|[^\\}])*)\}/g, '$1')
        .replaceAll(/\$\{\d+\}|\$\d+/g, '')
        .replaceAll(/\\(.)/g, '$1');
    if (!text.startsWith('^')) return text;
    try {
        return JSON.parse(text.slice(1));
    } catch {
        // A raw value that is not JSON, like a bare word, is inserted as the text it is.
        return text.slice(1);
    }
}

/** Reads one `contributes.debuggers` entry. Exported for tests. */
export function parseDebugger(extension: Pick<ExtensionDescription, 'id' | 'path'>, entry: unknown, platform = isMac ? 'osx' : isWindows ? 'windows' : 'linux'): ContributedDebugger | undefined {
    if (!isRecord(entry) || typeof entry.type !== 'string') return undefined;
    const program = platformValue(entry, 'program', platform);
    const runtime = platformValue(entry, 'runtime', platform);
    const variables = isRecord(entry.variables) ? Object.fromEntries(Object.entries(entry.variables).filter((pair): pair is [string, string] => typeof pair[1] === 'string')) : {};
    return {
        type: entry.type,
        label: typeof entry.label === 'string' ? entry.label : '',
        extensionId: extension.id,
        extensionPath: extension.path,
        program: typeof program === 'string' ? join(extension.path, program.replace(/^\.[\\/]/, '')) : undefined,
        runtime: typeof runtime === 'string' ? runtime : undefined,
        args: strings(platformValue(entry, 'args', platform)),
        languages: strings(entry.languages),
        configurationAttributes: isRecord(entry.configurationAttributes) ? entry.configurationAttributes : {},
        initialConfigurations: Array.isArray(entry.initialConfigurations) ? entry.initialConfigurations.filter(isConfiguration) : [],
        configurationSnippets: snippets(entry.configurationSnippets),
        variables,
    };
}

/** `contributes.debuggers`. Adds the debug types to the launch configuration pickers and the adapter lookup. */
export function applyDebuggers(extension: ExtensionDescription, value: unknown): Disposer | undefined {
    if (!Array.isArray(value)) return undefined;
    const added = value.map((entry) => parseDebugger(extension, entry)).filter((d): d is ContributedDebugger => d !== undefined);
    if (added.length === 0) return undefined;
    setDebuggers((list) => [...list, ...added]);
    return () => setDebuggers((list) => list.filter((d) => !added.includes(d)));
}
