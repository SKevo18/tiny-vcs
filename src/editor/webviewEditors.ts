import type { Component } from 'solid-js';
import type { EditorInput, OpenOptions } from './editors';

export type WebviewInput = Extract<EditorInput, { kind: 'webview' }>;

/** What shows webview tabs. The extension host registers it, so the editor area does not depend on extensions. */
export interface WebviewEditorHost {
    component: Component<{ input: WebviewInput; groupId: number }>;
    /** The last tab of the webview closed. */
    closed(input: WebviewInput): void;
}

let host: WebviewEditorHost | undefined;

/** Opens a file in an extension's custom editor when one is its default. Answers undefined at once when none matches. */
type DefaultEditorResolver = (path: string, options: OpenOptions) => Promise<boolean> | undefined;

let resolver: DefaultEditorResolver | undefined;

export function registerDefaultEditorResolver(value: DefaultEditorResolver): void {
    resolver = value;
}

/** Resolves true when a custom editor opened the file instead of the text editor. */
export async function openWithDefaultEditor(path: string, options: OpenOptions): Promise<boolean> {
    const pending = resolver?.(path, options);
    return pending ? pending : false;
}

export function registerWebviewEditorHost(value: WebviewEditorHost): void {
    host = value;
}

export function webviewEditorComponent(): WebviewEditorHost['component'] | undefined {
    return host?.component;
}

export function closeWebviewInput(input: WebviewInput): void {
    host?.closed(input);
}

export function webviewInput(webviewId: string, viewType: string, title: string, resource?: string): WebviewInput {
    return { kind: 'webview', id: `webview:${webviewId}`, webviewId, viewType, title, resource };
}
