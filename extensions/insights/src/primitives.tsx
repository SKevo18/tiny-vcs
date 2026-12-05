import { type Accessor, createContext, createSignal, For, type JSX, onCleanup, Show, useContext } from 'solid-js';
import { monthName, parseDay } from './data';

export interface TooltipContent {
    title: string;
    lines?: string[];
}

interface TooltipApi {
    show: (event: MouseEvent, content: TooltipContent) => void;
    hide: () => void;
}

const TooltipContext = createContext<TooltipApi>();

export function useTooltip(): TooltipApi {
    const api = useContext(TooltipContext);
    if (!api) throw new Error('useTooltip needs a TooltipProvider');
    return api;
}

/** Hosts one hover tooltip that follows the mouse for every chart inside it. */
export function TooltipProvider(props: { children: JSX.Element }) {
    const [state, setState] = createSignal<{ x: number; y: number; flip: boolean; content: TooltipContent }>();
    const api: TooltipApi = {
        show: (event, content) => setState({ x: event.clientX, y: event.clientY, flip: event.clientX > window.innerWidth - 260, content }),
        hide: () => setState(undefined),
    };
    return (
        <TooltipContext.Provider value={api}>
            {props.children}
            <Show when={state()}>
                {(tip) => (
                    <div class="insights-tooltip" classList={{ flip: tip().flip }} style={{ left: `${tip().x}px`, top: `${tip().y}px` }}>
                        <div class="insights-tooltip-title">{tip().content.title}</div>
                        <For each={tip().content.lines}>{(line) => <div class="insights-tooltip-line">{line}</div>}</For>
                    </div>
                )}
            </Show>
        </TooltipContext.Provider>
    );
}

/** Content width of an element, kept up to date with a ResizeObserver. Zero while hidden. */
export function observeWidth(): [Accessor<number>, (el: HTMLElement) => void] {
    const [width, setWidth] = createSignal(0);
    let observer: ResizeObserver | undefined;
    onCleanup(() => observer?.disconnect());
    const ref = (el: HTMLElement) => {
        observer = new ResizeObserver((entries) => setWidth(Math.floor(entries[0].contentRect.width)));
        observer.observe(el);
    };
    return [width, ref];
}

/** Mouse x relative to the element the handler is attached to. */
export function localX(event: MouseEvent): number {
    const target = event.currentTarget;
    return target instanceof Element ? event.clientX - target.getBoundingClientRect().left : 0;
}

export function localY(event: MouseEvent): number {
    const target = event.currentTarget;
    return target instanceof Element ? event.clientY - target.getBoundingClientRect().top : 0;
}

export interface AxisLabel {
    x: number;
    text: string;
}

/** Year labels for long ranges, month labels for short ones, at the first week of each period. */
export function timeLabels(starts: string[], x: (index: number) => number, minGap = 44): AxisLabel[] {
    const yearly = starts.length > 104;
    const labels: AxisLabel[] = [];
    let previous = '';
    starts.forEach((start, index) => {
        const period = yearly ? start.slice(0, 4) : start.slice(0, 7);
        if (period === previous) return;
        previous = period;
        const position = x(index);
        const last = labels.at(-1);
        if (last && position - last.x < minGap) return;
        const date = parseDay(start);
        const text = yearly ? period : date.getMonth() === 0 || labels.length === 0 ? `${monthName(date)} ${date.getFullYear()}` : monthName(date);
        labels.push({ x: position, text });
    });
    return labels;
}

export function Section(props: { title: string; note?: string; actions?: JSX.Element; children: JSX.Element }) {
    return (
        <section class="insights-section">
            <header class="insights-section-header">
                <h2>{props.title}</h2>
                <Show when={props.note}>
                    <span class="insights-muted">{props.note}</span>
                </Show>
                <div class="insights-section-actions">{props.actions}</div>
            </header>
            {props.children}
        </section>
    );
}

export function Avatar(props: { name: string; color: string; initials: string; size?: number }) {
    return (
        <span class="insights-avatar" style={{ background: props.color, width: `${props.size ?? 24}px`, height: `${props.size ?? 24}px` }} title={props.name}>
            {props.initials}
        </span>
    );
}
