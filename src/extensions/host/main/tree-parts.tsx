import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { createSignal, type JSX, Show } from 'solid-js';
import type { TreeItemDto } from '../dto';
import type { HostConnection } from './connection';
import { IconLabel } from '../../../workbench/ui';

const CODICON = /\$\(([a-z0-9-]+)(~spin)?\)/g;

/** Renders Markdown from an extension, with `$(codicon)` icons, sanitized. */
export function markdownHtml(markdown: string, inline = false): string {
    const html = inline ? marked.parseInline(markdown, { async: false }) : marked.parse(markdown, { async: false });
    const withIcons = html.replace(CODICON, (_match, name: string, spin?: string) => `<span class="codicon codicon-${name}${spin ? ' codicon-modifier-spin' : ''}"></span>`);
    return DOMPurify.sanitize(withIcons, { ADD_ATTR: ['target'] });
}

/** The label of a row, with highlighted ranges in bold or rendered Markdown. */
export function TreeLabel(props: { item: TreeItemDto; color?: string }) {
    const parts = (): JSX.Element[] => {
        const { label, highlights } = props.item;
        if (!highlights?.length) return [<IconLabel text={label} />];
        const out: JSX.Element[] = [];
        let last = 0;
        for (const [start, end] of highlights.toSorted((a, b) => a[0] - b[0])) {
            if (start > last) out.push(label.slice(last, start));
            out.push(<b>{label.slice(Math.max(start, last), end)}</b>);
            last = Math.max(last, end);
        }
        if (last < label.length) out.push(label.slice(last));
        return out;
    };
    return (
        <Show when={props.item.labelMarkdown} fallback={<span class="ext-tree-label" style={{ color: props.color }}>{parts()}</span>}>
            <span class="ext-tree-label" style={{ color: props.color }} innerHTML={markdownHtml(props.item.label, true)} />
        </Show>
    );
}

const [hover, setHover] = createSignal<{ x: number; y: number; html: string } | undefined>();
let timer: ReturnType<typeof setTimeout> | undefined;
let hovered: HTMLElement | undefined;

function show(target: HTMLElement, markdown: string) {
    if (hovered !== target) return;
    const rect = target.getBoundingClientRect();
    setHover({ x: rect.left + 16, y: rect.bottom + 2, html: markdownHtml(markdown) });
}

/** Hover handlers for a row whose tooltip is Markdown or comes from `resolveTreeItem`. Plain text tooltips use the title attribute. */
export function tooltipHandlers(connection: () => HostConnection, viewId: string, item: () => TreeItemDto) {
    return {
        onMouseEnter: (event: MouseEvent) => {
            const target = event.currentTarget as HTMLElement;
            const current = item();
            if (typeof current.tooltip === 'string' || (!current.tooltip && !current.resolveTooltip)) return;
            hovered = target;
            clearTimeout(timer);
            timer = setTimeout(() => {
                const tooltip = current.tooltip;
                if (tooltip && typeof tooltip === 'object') return show(target, tooltip.markdown);
                void connection()
                    .rpc.request<TreeItemDto['tooltip'] | null>('$treeResolveTooltip', viewId, current.handle)
                    .then((resolved) => resolved && show(target, typeof resolved === 'string' ? resolved.replaceAll(/[\\`*_[\]#]/g, '\\$&') : resolved.markdown));
            }, 500);
        },
        onMouseLeave: () => {
            hovered = undefined;
            clearTimeout(timer);
            setHover(undefined);
        },
    };
}

/** The popup that shows Markdown tooltips of extension tree rows. Rendered once by every tree view, only the hovered one shows. */
export function TreeTooltip() {
    return (
        <Show when={hover()}>
            {(current) => (
                <div class="ext-tree-hover" style={{ left: `${current().x}px`, top: `${current().y}px` }} innerHTML={current().html} />
            )}
        </Show>
    );
}
