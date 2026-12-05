import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { createMemo } from 'solid-js';
import { call } from '@/lib/rpc';

export function openExternal(url: string): void {
    void call('fs.openExternal', { target: url });
}

const REFERENCE = /(^|[\s(])(@[A-Za-z\d][A-Za-z\d-]{0,38}|#\d+)\b/g;

function referenceUrl(reference: string, repoUrl: string | undefined): string | undefined {
    if (reference.startsWith('@')) return `https://github.com/${reference.slice(1)}`;
    return repoUrl ? `${repoUrl}/issues/${reference.slice(1)}` : undefined;
}

/** Replaces `#123` and `@user` in a text node with links, the way GitHub renders them. */
function linkTextNode(node: Text, repoUrl: string | undefined): void {
    const text = node.data;
    const parts: Node[] = [];
    let last = 0;
    for (const match of text.matchAll(REFERENCE)) {
        const start = match.index + match[1].length;
        const url = referenceUrl(match[2], repoUrl);
        if (!url) continue;
        parts.push(document.createTextNode(text.slice(last, start)));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.textContent = match[2];
        parts.push(anchor);
        last = start + match[2].length;
    }
    if (parts.length === 0) return;
    parts.push(document.createTextNode(text.slice(last)));
    node.replaceWith(...parts);
}

function linkReferences(root: DocumentFragment, repoUrl: string | undefined): void {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => (node.parentElement?.closest('a, code, pre') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes: Text[] = [];
    while (walker.nextNode()) if (walker.currentNode instanceof Text) nodes.push(walker.currentNode);
    for (const node of nodes) linkTextNode(node, repoUrl);
}

/** Converts GitHub flavored markdown to sanitized HTML. */
export function renderMarkdown(source: string, repoUrl?: string): string {
    const html = marked.parse(source, { gfm: true, breaks: true, async: false });
    const fragment = DOMPurify.sanitize(html, { FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'], RETURN_DOM_FRAGMENT: true });
    if (!fragment) return '';
    linkReferences(fragment, repoUrl);
    const container = document.createElement('div');
    container.append(fragment);
    return container.innerHTML;
}

/** Opens clicked links in the system browser instead of navigating the workbench. */
function interceptLinks(event: MouseEvent): void {
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest('a');
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.getAttribute('href');
    if (href && /^https?:\/\//.test(href)) openExternal(href);
}

/** Markdown from GitHub, sanitized and rendered with editor styling. */
export function Markdown(props: { source: string | null | undefined; repoUrl?: string; class?: string }) {
    const html = createMemo(() => renderMarkdown(props.source ?? '', props.repoUrl));
    return <div class={`gh-markdown selectable${props.class ? ` ${props.class}` : ''}`} innerHTML={html()} onClick={interceptLinks} />;
}
