import DOMPurify from 'dompurify';
import { Marked, type Tokens } from 'marked';
import { createEffect, on, onCleanup, onMount } from 'solid-js';
import { acquireDocument, releaseDocument } from '@/editor/documents';
import { activeInput, openEditor, openFile, pageInput } from '@/editor/editors';
import { highlightToHtml } from '@/editor/highlight';
import { type PageProps, registerPage } from '@/editor/pages';
import { registerCommands } from '@/lib/commands';
import { debounce } from '@/lib/emitter';
import { basename, dirname, extname, join } from '@/lib/paths';
import { call } from '@/lib/rpc';
import { currentTheme } from '@/theme/theme';
import { notify } from '@/workbench/notifications';

const IMAGE_TYPES: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    avif: 'image/avif',
};

const EXTERNAL = /^[a-z][a-z\d+.-]*:/i;
const highlightCache = new Map<string, string>();
let slugCounts = new Map<string, number>();

function escapeHtml(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function slug(text: string): string {
    const base = text
        .toLowerCase()
        .trim()
        .replaceAll(/<[^>]*>/g, '')
        .replaceAll(/[^\p{L}\p{N}\s-]/gu, '')
        .replaceAll(/\s/g, '-');
    const count = slugCounts.get(base) ?? 0;
    slugCounts.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
}

const marked = new Marked({ gfm: true });
marked.use({
    renderer: {
        heading(token: Tokens.Heading) {
            const html = this.parser.parseInline(token.tokens);
            return `<h${token.depth} id="${escapeHtml(slug(html))}">${html}</h${token.depth}>\n`;
        },
        code(token: Tokens.Code) {
            const lang = (token.lang ?? '').split(/\s/)[0];
            return `<pre class="md-code" data-lang="${escapeHtml(lang)}"><code>${escapeHtml(token.text)}</code></pre>\n`;
        },
        image(token: Tokens.Image) {
            const attr = EXTERNAL.test(token.href) ? 'src' : 'data-src';
            const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
            return `<img ${attr}="${escapeHtml(token.href)}" alt="${escapeHtml(token.text)}"${title}>`;
        },
    },
});

function renderMarkdown(source: string): string {
    slugCounts = new Map();
    const html = marked.parse(source, { async: false });
    return DOMPurify.sanitize(html, { ADD_ATTR: ['data-lang', 'data-src'] });
}

async function highlightBlocks(root: HTMLElement, theme: string) {
    for (const pre of root.querySelectorAll<HTMLElement>('pre.md-code')) {
        const lang = pre.dataset.lang;
        const code = pre.textContent ?? '';
        if (!lang) continue;
        const key = `${theme}\n${lang}\n${code}`;
        let html = highlightCache.get(key);
        if (html === undefined) {
            html = DOMPurify.sanitize(await highlightToHtml(code.replace(/\n$/, ''), lang, theme));
            highlightCache.set(key, html);
            if (highlightCache.size > 500) highlightCache.delete(highlightCache.keys().next().value ?? '');
        }
        if (!html || !pre.isConnected) continue;
        const template = document.createElement('template');
        template.innerHTML = html;
        const highlighted = template.content.firstElementChild;
        if (!highlighted) continue;
        highlighted.classList.add('md-code');
        highlighted.setAttribute('data-lang', lang);
        pre.replaceWith(highlighted);
    }
}

async function resolveImages(root: HTMLElement, base: string) {
    for (const img of root.querySelectorAll<HTMLImageElement>('img[data-src]')) {
        const src = decodeURI(img.dataset.src ?? '').split(/[?#]/)[0];
        const path = src.startsWith('/') ? src : join(base, ...src.split('/'));
        const type = IMAGE_TYPES[extname(path)];
        if (!type) continue;
        try {
            img.src = `data:${type};base64,${await call<string>('fs.readBinary', { path })}`;
        } catch (err) {
            // A missing image renders as its alt text, like on GitHub.
            console.debug(`markdown image ${path} not found`, err);
        }
    }
}

function handleLinkClick(event: MouseEvent, root: HTMLElement, base: string) {
    const anchor = (event.target as Element | null)?.closest('a');
    const href = anchor?.getAttribute('href');
    if (!href) return;
    event.preventDefault();
    if (href.startsWith('#')) {
        root.querySelector(`#${CSS.escape(decodeURIComponent(href.slice(1)))}`)?.scrollIntoView({ block: 'start' });
    } else if (EXTERNAL.test(href)) {
        void call('fs.openExternal', { target: href });
    } else {
        const target = decodeURI(href.split('#')[0]);
        void openFile(target.startsWith('/') ? target : join(base, ...target.split('/')));
    }
}

function MarkdownPreview(props: PageProps) {
    const path = String(props.props.path ?? '');
    const base = dirname(path);
    let root!: HTMLDivElement;
    let source = '';

    const draw = async () => {
        root.innerHTML = renderMarkdown(source);
        await Promise.all([highlightBlocks(root, currentTheme().syntax), resolveImages(root, base)]);
    };
    const redraw = debounce(() => void draw(), 250);

    onMount(() => {
        let disposed = false;
        let release: (() => void) | undefined;
        acquireDocument(path)
            .then((doc) => {
                const subscription = doc.model.onDidChangeContent(() => {
                    source = doc.model.getValue();
                    redraw();
                });
                release = () => {
                    subscription.dispose();
                    releaseDocument(path);
                };
                if (disposed) return release();
                source = doc.model.getValue();
                void draw();
            })
            .catch((err: unknown) => notify.error(err));
        onCleanup(() => {
            disposed = true;
            redraw.cancel();
            release?.();
        });
    });

    createEffect(on(currentTheme, () => void draw(), { defer: true }));

    return (
        <div class="md-preview-scroll">
            <div class="markdown-body selectable" ref={root} onClick={(e) => handleLinkClick(e, root, base)} />
        </div>
    );
}

async function showPreview(sideBySide: boolean, path?: unknown) {
    const input = activeInput();
    const target = typeof path === 'string' ? path : input?.kind === 'file' ? input.path : undefined;
    if (!target) {
        notify.info('Open a Markdown file to preview it.');
        return;
    }
    await openEditor(pageInput('markdown-preview', `Preview ${basename(target)}`, { path: target }, 'open-preview', target), { sideBySide, preserveFocus: sideBySide });
}

/** Markdown preview rendered with marked, sanitized with DOMPurify and highlighted with the editor grammars. */
export function registerMarkdownPreview(): void {
    registerPage('markdown-preview', MarkdownPreview);
    registerCommands([
        { id: 'markdown.showPreview', title: 'Open Preview', category: 'Markdown', icon: 'open-preview', run: (path?: string) => showPreview(false, path) },
        { id: 'markdown.showPreviewToSide', title: 'Open Preview to the Side', category: 'Markdown', icon: 'open-preview', run: (path?: string) => showPreview(true, path) },
    ]);
}
