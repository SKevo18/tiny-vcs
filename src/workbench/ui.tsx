import { type Accessor, createEffect, createMemo, createSignal, For, type JSX, onCleanup, onMount, Show, splitProps } from 'solid-js';
import { labelRuns } from '../lib/iconLabel';
import { fileIcon } from '../theme/icons';
import { Sash } from './Sash';
import { type SectionEdge, type SectionEntry, type SectionGroup, storedSectionOpen, storeSectionOpen, useSectionGroup, useSectionView } from './sectiongroup';
import { startViewDrag } from './viewdrag';

export function Codicon(props: { name: string; class?: string; spin?: boolean; title?: string; style?: JSX.CSSProperties }) {
    return <i class={`codicon codicon-${props.name}${props.spin ? ' codicon-modifier-spin' : ''}${props.class ? ` ${props.class}` : ''}`} title={props.title} style={props.style} aria-hidden="true" />;
}

/** Seti file icon for a file name. */
export function FileIcon(props: { name: string; languageId?: string; class?: string }) {
    const icon = createMemo(() => fileIcon(props.name, props.languageId));
    return (
        <span class={`file-icon${props.class ? ` ${props.class}` : ''}`} style={{ color: icon().color }} aria-hidden="true">
            {icon().char}
        </span>
    );
}

/** Text with matched character positions emphasized. */
export function Highlighted(props: { text: string; positions?: number[]; offset?: number }) {
    const segments = createMemo(() => {
        const positions = new Set((props.positions ?? []).map((p) => p - (props.offset ?? 0)));
        if (positions.size === 0) return [{ text: props.text, match: false }];
        const out: { text: string; match: boolean }[] = [];
        for (let i = 0; i < props.text.length; i += 1) {
            const match = positions.has(i);
            const last = out.at(-1);
            if (last && last.match === match) last.text += props.text[i];
            else out.push({ text: props.text[i], match });
        }
        return out;
    });
    return <For each={segments()}>{(segment) => (segment.match ? <span class="highlight">{segment.text}</span> : segment.text)}</For>;
}

/** Renders VS Code style labels where `$(name)` becomes a codicon. `positions` are label offsets of matched characters to emphasize. */
export function IconLabel(props: { text: string; positions?: readonly number[] }) {
    const runs = createMemo(() => labelRuns(props.text, props.positions));
    return <For each={runs()}>{(run) => ('icon' in run ? <Codicon name={run.icon} spin={run.spin} /> : run.match ? <span class="highlight">{run.text}</span> : run.text)}</For>;
}

export function KeybindingLabel(props: { keys?: string }) {
    return (
        <Show when={props.keys}>
            <span class="keybinding">
                <For each={props.keys?.split(' ')}>{(chord) => <kbd>{chord}</kbd>}</For>
            </span>
        </Show>
    );
}

export function Button(props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & { secondary?: boolean; icon?: string }) {
    const [local, rest] = splitProps(props, ['secondary', 'icon', 'children', 'class']);
    return (
        <button type="button" class={`button${local.secondary ? ' secondary' : ''}${local.class ? ` ${local.class}` : ''}`} {...rest}>
            <Show when={local.icon}>{(icon) => <Codicon name={icon()} />}</Show>
            {local.children}
        </button>
    );
}

export interface ToolbarAction {
    icon: string;
    title: string;
    run: (event: MouseEvent) => void;
    checked?: Accessor<boolean>;
    hidden?: Accessor<boolean>;
}

/** Row of icon buttons, like the actions in a view header. */
export function Toolbar(props: { actions: ToolbarAction[]; class?: string }) {
    return (
        <div class={`toolbar${props.class ? ` ${props.class}` : ''}`}>
            <For each={props.actions}>
                {(action) => (
                    <Show when={!action.hidden?.()}>
                        <button
                            type="button"
                            class="action-button"
                            classList={{ checked: action.checked?.() ?? false }}
                            title={action.title}
                            aria-label={action.title}
                            onClick={(e) => {
                                e.stopPropagation();
                                action.run(e);
                            }}
                        >
                            <Codicon name={action.icon} />
                        </button>
                    </Show>
                )}
            </For>
        </div>
    );
}

/** The draggable outer border of a container's sections, above the first section or below the last one. */
function EdgeSash(props: { group: SectionGroup; edge: SectionEdge }) {
    let resize: ((delta: number) => void) | undefined;
    return (
        <Sash
            orientation="horizontal"
            class={`view-section-edge-sash ${props.edge}`}
            onStart={() => (resize = props.group.startEdgeResize(props.edge))}
            onDrag={(delta) => resize?.(delta)}
            onReset={() => props.group.resetEdge(props.edge)}
        />
    );
}

/**
 * Collapsible section of a side bar view, like OPEN EDITORS or BRANCHES. Inside a view container the border
 * to the open section above can be dragged, and so can the top of the first section and the bottom of the last
 * one. Sizes persist under `id`, or the title when `id` is missing. As the section of a contained view it
 * remembers whether it is open, and its header drags the view.
 */
export function ViewSection(props: {
    title: string;
    id?: string;
    open?: boolean;
    onToggle?: (open: boolean) => void;
    actions?: ToolbarAction[];
    badge?: string | number;
    grow?: boolean;
    children: JSX.Element;
}) {
    const view = useSectionView();
    const [open, setOpen] = createSignal((view && storedSectionOpen(view.id)) ?? props.open ?? true);
    const toggle = () => {
        setOpen(!open());
        if (view) storeSectionOpen(view.id, open());
        props.onToggle?.(open());
    };
    const group = useSectionGroup();
    let element!: HTMLElement;
    const entry: SectionEntry = {
        key: () => props.id ?? props.title,
        get element() {
            return element;
        },
        open,
    };
    if (group) onMount(() => onCleanup(group.register(entry)));
    const style = () => group?.style(entry);
    const drop = view?.drop;
    return (
        <section
            ref={element}
            class="view-section"
            classList={{ open: open(), grow: props.grow ?? false, sized: style() !== undefined, 'drop-before': drop?.indicator() === 'before', 'drop-after': drop?.indicator() === 'after' }}
            style={{ ...style(), ...group?.edgeStyle(entry) }}
            onDragOver={(e) => drop?.over(e, element)}
            onDragLeave={(e) => drop?.leave(e, element)}
            onDrop={(e) => drop?.drop(e)}
        >
            <Show when={open() && group?.previous(entry) ? group : undefined}>
                {(resizable) => {
                    let resize: ((delta: number) => void) | undefined;
                    return <Sash orientation="horizontal" class="view-section-sash" onStart={() => (resize = resizable().startResize(entry))} onDrag={(delta) => resize?.(delta)} onReset={() => resizable().reset()} />;
                }}
            </Show>
            <Show when={group}>{(g) => <For each={g().edgesOf(entry)}>{(edge) => <EdgeSash group={g()} edge={edge} />}</For>}</Show>
            <div
                class="view-section-header"
                role="button"
                tabIndex={0}
                draggable={view !== undefined}
                onDragStart={(e) => view && startViewDrag(e, view.id)}
                onClick={toggle}
                onContextMenu={(e) => view?.menu(e)}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && toggle()}
            >
                <Codicon name={open() ? 'chevron-down' : 'chevron-right'} />
                <span class="view-section-title">{props.title}</span>
                <Show when={props.badge !== undefined && props.badge !== 0}>
                    <span class="badge">{props.badge}</span>
                </Show>
                <Show when={props.actions}>{(actions) => <Toolbar class="view-section-actions" actions={actions()} />}</Show>
            </div>
            <Show when={open()}>
                <div class="view-section-body">{props.children}</div>
            </Show>
        </section>
    );
}

export function EmptyState(props: { children: JSX.Element }) {
    return <div class="empty-state">{props.children}</div>;
}

export function ProgressBar(props: { active: boolean }) {
    return (
        <div class="progress-bar" classList={{ active: props.active }}>
            <div class="progress-bit" />
        </div>
    );
}

/**
 * Renders only the visible rows of a long, fixed-height list. Rows are keyed by item, so scrolling
 * only creates the rows that come into view. Parent must give the list a height.
 */
export function VirtualList<T>(props: {
    items: T[];
    rowHeight: number;
    overscan?: number;
    class?: string;
    ref?: (el: HTMLDivElement) => void;
    children: (item: T, index: Accessor<number>) => JSX.Element;
    onKeyDown?: (event: KeyboardEvent) => void;
    tabIndex?: number;
    role?: JSX.HTMLAttributes<HTMLDivElement>['role'];
    scrollToIndex?: number;
}) {
    const [scrollTop, setScrollTop] = createSignal(0);
    const [height, setHeight] = createSignal(400);
    let element!: HTMLDivElement;
    onMount(() => {
        const observer = new ResizeObserver(() => setHeight(element.clientHeight));
        observer.observe(element);
        onCleanup(() => observer.disconnect());
    });
    const range = createMemo(() => {
        const overscan = props.overscan ?? 8;
        const start = Math.max(0, Math.floor(scrollTop() / props.rowHeight) - overscan);
        const end = Math.min(props.items.length, Math.ceil((scrollTop() + height()) / props.rowHeight) + overscan);
        return { start, end };
    });
    const visible = createMemo(() => props.items.slice(range().start, range().end));
    createEffect(() => {
        const index = props.scrollToIndex;
        if (index === undefined || index < 0) return;
        const top = index * props.rowHeight;
        if (top < element.scrollTop) element.scrollTop = top;
        else if (top + props.rowHeight > element.scrollTop + element.clientHeight) element.scrollTop = top + props.rowHeight - element.clientHeight;
    });
    return (
        <div
            ref={(el) => {
                element = el;
                props.ref?.(el);
            }}
            class={`virtual-list${props.class ? ` ${props.class}` : ''}`}
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
            onKeyDown={(e) => props.onKeyDown?.(e)}
            tabIndex={props.tabIndex}
            role={props.role}
        >
            <div style={{ height: `${props.items.length * props.rowHeight}px`, position: 'relative' }}>
                <For each={visible()}>
                    {(item, i) => {
                        const index = () => range().start + i();
                        return (
                            <div class="virtual-row" style={{ position: 'absolute', top: `${index() * props.rowHeight}px`, left: '0', right: '0', height: `${props.rowHeight}px` }}>
                                {props.children(item, index)}
                            </div>
                        );
                    }}
                </For>
            </div>
        </div>
    );
}
