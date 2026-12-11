import type { ConfigurationDto } from '../dto';

type Tree = Record<string, unknown>;

function isTree(value: unknown): value is Tree {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function setPath(tree: Tree, path: string[], value: unknown) {
    let node = tree;
    for (const part of path.slice(0, -1)) {
        if (part === '__proto__' || part === 'constructor' || part === 'prototype') return;
        const next = node[part];
        if (!isTree(next)) node[part] = {};
        node = node[part] as Tree;
    }
    const last = path.at(-1);
    if (last && last !== '__proto__') node[last] = isTree(value) && isTree(node[last]) ? merge(node[last], value) : value;
}

function merge(target: Tree, source: Tree): Tree {
    const out: Tree = { ...target };
    for (const [key, value] of Object.entries(source)) out[key] = isTree(value) && isTree(out[key]) ? merge(out[key], value) : value;
    return out;
}

/** Expands `"editor.fontSize": 12` style keys into nested objects. `[language]` sections stay apart. */
export function toTree(flat: Record<string, unknown>): { tree: Tree; overrides: Record<string, Tree> } {
    const tree: Tree = {};
    const overrides: Record<string, Tree> = {};
    for (const [key, value] of Object.entries(flat)) {
        const language = /^\[(.+)\]$/.exec(key)?.[1];
        if (language && isTree(value)) overrides[language] = toTree(value).tree;
        else setPath(tree, key.split('.'), value);
    }
    return { tree, overrides };
}

export function lookup(tree: Tree, key: string): unknown {
    if (!key) return tree;
    let node: unknown = tree;
    for (const part of key.split('.')) {
        if (!isTree(node) || !Object.hasOwn(node, part)) return undefined;
        node = node[part];
    }
    return node;
}

interface Layer {
    tree: Tree;
    overrides: Record<string, Tree>;
}

export interface Inspection {
    key: string;
    defaultValue?: unknown;
    globalValue?: unknown;
    workspaceValue?: unknown;
    workspaceFolderValue?: unknown;
    defaultLanguageValue?: unknown;
    globalLanguageValue?: unknown;
    workspaceLanguageValue?: unknown;
    languageIds?: string[];
}

/** The `[language]` sections of one settings layer as written, with their flat keys. */
function languageSections(flat: Record<string, unknown>): Record<string, Tree> {
    return Object.fromEntries(Object.entries(flat).filter((entry): entry is [string, Tree] => /^\[.+\]$/.test(entry[0]) && isTree(entry[1])));
}

/** The settings the window sent, resolved the way VS Code does. Workspace beats user, and user beats defaults. */
export class ConfigurationModel {
    readonly #defaults: Layer;
    readonly #user: Layer;
    readonly #workspace: Layer;
    readonly #merged: Tree;
    /** `[language]` sections merged over the layers, so `get('[xml]')` returns them like VS Code. */
    readonly #sections: Record<string, Tree>;

    constructor(data: ConfigurationDto) {
        this.#defaults = toTree(data.defaults);
        this.#user = toTree(data.user);
        this.#workspace = toTree(data.workspace);
        this.#merged = merge(merge(this.#defaults.tree, this.#user.tree), this.#workspace.tree);
        this.#sections = {};
        for (const layer of [data.defaults, data.user, data.workspace]) {
            for (const [key, section] of Object.entries(languageSections(layer))) this.#sections[key] = { ...this.#sections[key], ...section };
        }
    }

    /** The merged value for a full key, with `[language]` sections applied when a language is given. */
    get(key: string, languageId?: string): unknown {
        if (Object.hasOwn(this.#sections, key)) return this.#sections[key];
        if (languageId) {
            for (const layer of [this.#workspace, this.#user, this.#defaults]) {
                const scoped = layer.overrides[languageId];
                const value = scoped ? lookup(scoped, key) : undefined;
                if (value !== undefined) return isTree(value) ? merge(lookup(this.#merged, key) as Tree, value) : value;
            }
        }
        return lookup(this.#merged, key);
    }

    has(key: string): boolean {
        return this.get(key) !== undefined;
    }

    inspect(key: string, languageId?: string): Inspection {
        const scoped = (layer: Layer) => (languageId && layer.overrides[languageId] ? lookup(layer.overrides[languageId], key) : undefined);
        return {
            key,
            defaultValue: lookup(this.#defaults.tree, key),
            globalValue: lookup(this.#user.tree, key),
            workspaceValue: lookup(this.#workspace.tree, key),
            defaultLanguageValue: scoped(this.#defaults),
            globalLanguageValue: scoped(this.#user),
            workspaceLanguageValue: scoped(this.#workspace),
            languageIds: languageId ? [languageId] : undefined,
        };
    }

    hasWorkspaceValue(key: string): boolean {
        return lookup(this.#workspace.tree, key) !== undefined;
    }

    /** Every full key whose merged value differs from `other`. */
    changedKeys(other: ConfigurationModel): string[] {
        const changed: string[] = [];
        const walk = (a: unknown, b: unknown, prefix: string) => {
            if (isTree(a) && isTree(b)) {
                for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[key], b[key], prefix ? `${prefix}.${key}` : key);
            } else if (JSON.stringify(a) !== JSON.stringify(b)) {
                changed.push(prefix);
            }
        };
        walk(this.#merged, other.#merged, '');
        return changed;
    }
}

/** True when `section` names a changed key, one of its parents or one of its children. */
export function affects(changed: readonly string[], section: string): boolean {
    return changed.some((key) => key === section || key.startsWith(`${section}.`) || section.startsWith(`${key}.`));
}
