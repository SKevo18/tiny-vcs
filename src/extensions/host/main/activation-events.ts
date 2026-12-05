import { globToRegExp } from '../../../lib/glob';
import type { ExtensionManifest } from '../../manifest';

function list<T>(value: unknown): T[] {
    return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * The events that activate an extension. These are the declared ones plus those VS Code 1.74+ derives
 * from contributed commands, views, languages and custom editors.
 */
export function activationEvents(manifest: ExtensionManifest): string[] {
    const events = new Set(manifest.activationEvents ?? []);
    const contributes = manifest.contributes ?? {};
    for (const command of list<{ command?: string }>(contributes.commands)) if (command.command) events.add(`onCommand:${command.command}`);
    for (const language of list<{ id?: string }>(contributes.languages)) if (language.id) events.add(`onLanguage:${language.id}`);
    for (const editor of list<{ viewType?: string }>(contributes.customEditors)) if (editor.viewType) events.add(`onCustomEditor:${editor.viewType}`);
    for (const debuggerEntry of list<{ type?: string }>(contributes.debuggers)) if (debuggerEntry.type && debuggerEntry.type !== '*') events.add(`onDebugResolve:${debuggerEntry.type}`);
    const views = contributes.views;
    if (views && typeof views === 'object') {
        for (const group of Object.values(views)) for (const view of list<{ id?: string }>(group)) if (view.id) events.add(`onView:${view.id}`);
    }
    return [...events];
}

/** True when the extension starts with the window, without waiting for an event. */
export function isEager(events: readonly string[]): boolean {
    return events.includes('*');
}

/** True when `event` (like `onLanguage:python`) activates an extension with these events. */
export function matchesEvent(events: readonly string[], event: string): boolean {
    if (events.includes(event)) return true;
    const [kind] = event.split(':', 1);
    return kind === 'onLanguage' && event.includes(':') && events.includes('onLanguage');
}

/** The globs of `workspaceContains:` events. */
export function workspaceContainsGlobs(events: readonly string[]): string[] {
    return events.filter((e) => e.startsWith('workspaceContains:')).map((e) => e.slice('workspaceContains:'.length));
}

/** True when one of the workspace-relative `files`, or a folder that holds one, matches one of the globs. */
export function workspaceContains(globs: readonly string[], files: readonly string[]): boolean {
    const patterns = globs.map((glob) => globToRegExp(glob.replace(/^\.\//, '')));
    const paths = new Set<string>();
    for (const file of files) {
        const path = file.replaceAll('\\', '/');
        paths.add(path);
        for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) paths.add(path.slice(0, slash));
    }
    return [...paths].some((path) => patterns.some((pattern) => pattern.test(path)));
}

/** The globs without wildcards, like `.git` or `pom.xml`, which can be checked on disk even when the index skips them. */
export function literalGlobs(globs: readonly string[]): string[] {
    return globs.filter((glob) => !/[*?{[]/.test(glob)).map((glob) => glob.replace(/^\.\//, ''));
}
