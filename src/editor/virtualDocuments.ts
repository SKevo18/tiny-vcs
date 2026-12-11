import * as monaco from 'monaco-editor';
import { basename, dirname } from '../lib/paths';
import type { EditorInput } from './editors';
import { ensureHighlighting } from './highlight';

/** Creates the model for a URI of one scheme, such as a `git:` revision or an extension's content provider. */
export type VirtualResolver = (uri: monaco.Uri) => Promise<monaco.editor.ITextModel>;

export type VirtualInput = Extract<EditorInput, { kind: 'virtual' }>;

const resolvers = new Map<string, VirtualResolver[]>();
const refs = new Map<string, number>();

/** Serves the documents of a scheme. The latest resolver of a scheme wins until it is disposed. */
export function registerVirtualScheme(scheme: string, resolver: VirtualResolver): () => void {
    resolvers.set(scheme, [...(resolvers.get(scheme) ?? []), resolver]);
    return () => {
        const rest = (resolvers.get(scheme) ?? []).filter((r) => r !== resolver);
        if (rest.length > 0) resolvers.set(scheme, rest);
        else resolvers.delete(scheme);
    };
}

export function isVirtualScheme(scheme: string): boolean {
    return resolvers.has(scheme);
}

/** The model of a virtual URI, created by the scheme's resolver when no model exists yet. */
export async function resolveVirtualModel(uri: monaco.Uri): Promise<monaco.editor.ITextModel> {
    const existing = monaco.editor.getModel(uri);
    if (existing) return existing;
    const resolver = resolvers.get(uri.scheme)?.at(-1);
    if (!resolver) throw new Error(`Unable to resolve text model content for '${uri.toString()}'. No content provider serves '${uri.scheme}' URIs.`);
    const model = await resolver(uri);
    await ensureHighlighting(model.getLanguageId());
    return model;
}

/** Resolves the model of a virtual URI and takes a reference to it, for a tab or a diff side. */
export async function acquireVirtualDocument(uri: string): Promise<monaco.editor.ITextModel> {
    const model = await resolveVirtualModel(monaco.Uri.parse(uri));
    const key = model.uri.toString();
    refs.set(key, (refs.get(key) ?? 0) + 1);
    return model;
}

/** Drops a reference. The model goes away with the last tab that showed it, like a closed VS Code document. */
export function releaseVirtualDocument(uri: string): void {
    const parsed = monaco.Uri.parse(uri);
    const key = parsed.toString();
    const count = (refs.get(key) ?? 0) - 1;
    if (count > 0) {
        refs.set(key, count);
        return;
    }
    refs.delete(key);
    monaco.editor.getModel(parsed)?.dispose();
}

export function virtualModel(uri: string): monaco.editor.ITextModel | null {
    return monaco.editor.getModel(monaco.Uri.parse(uri));
}

/** The revision part of a `git:` tab title, as VS Code's git extension labels it. */
function gitRevisionLabel(ref: string): string {
    if (ref === '' || ref === '~') return 'Index';
    return /^[0-9a-f]{40}$/i.test(ref) ? ref.slice(0, 8) : ref;
}

/** The title of a `git:` tab, and the folder that tells two tabs of the same file name apart. */
function gitTitle(uri: monaco.Uri): { name: string; title: string; description: string } {
    let path = uri.path;
    let ref = '';
    try {
        const query = JSON.parse(uri.query) as { path?: string; ref?: string };
        path = query.path ?? path;
        ref = query.ref ?? '';
    } catch {
        // A git URI without a JSON query names the file at the index.
    }
    const name = basename(path);
    return { name, title: `${name} (${gitRevisionLabel(ref)})`, description: basename(dirname(path)) };
}

/** A read-only tab for a document that is not a file. */
export function virtualInput(uri: monaco.Uri): VirtualInput {
    const key = uri.toString();
    if (uri.scheme === 'git') return { kind: 'virtual', id: `virtual:${key}`, uri: key, ...gitTitle(uri) };
    const name = basename(uri.path) || uri.authority || key;
    return { kind: 'virtual', id: `virtual:${key}`, uri: key, name, title: name, description: uri.scheme };
}
