import type { Component } from 'solid-js';

export interface PageProps {
    /** Props stored on the editor input. */
    props: Record<string, unknown>;
    /** Group showing the page. */
    groupId: number;
    inputId: string;
}

const pages = new Map<string, Component<PageProps>>();

/** Registers a component that can be opened as an editor tab, such as the commit graph or settings. */
export function registerPage(name: string, component: Component<PageProps>): void {
    pages.set(name, component);
}

export function pageComponent(name: string): Component<PageProps> | undefined {
    return pages.get(name);
}
