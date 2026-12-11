import { createMemo, createSignal, For, Show } from 'solid-js';
import type { RepoStats } from '@ext/git/src/api';
import { formatNumber, pluralize } from '@/lib/format';
import { compact, formatDayKey, niceTicks, percentile } from './data';
import { localX, observeWidth, Section, type TooltipContent, timeLabels, useTooltip } from './primitives';

const LEFT = 44;
const RIGHT = 8;
const TOP = 8;
const BOTTOM = 22;

interface BarChartProps {
    starts: string[];
    up: number[];
    /** Values drawn below the zero line on the same scale. */
    down?: number[];
    height: number;
    upClass: string;
    downClass?: string;
    /** Clip outlier weeks so that one huge import does not flatten every other bar. */
    clipOutliers?: boolean;
    tooltip: (index: number) => TooltipContent;
}

function domainMax(values: number[], clip: boolean): { max: number; clipped: boolean } {
    const max = values.reduce((m, v) => Math.max(m, v), 0);
    if (!clip || values.length < 20) return { max, clipped: false };
    const cap = percentile(values, 0.98) * 1.5;
    return cap > 0 && cap < max ? { max: cap, clipped: true } : { max, clipped: false };
}

function barPath(values: number[], x: (i: number) => number, barWidth: number, y: (v: number) => number, base: number): string {
    let d = '';
    values.forEach((value, i) => {
        if (value <= 0) return;
        const top = y(value);
        d += `M${x(i).toFixed(1)} ${base.toFixed(1)}V${top.toFixed(1)}h${barWidth.toFixed(2)}V${base.toFixed(1)}Z`;
    });
    return d;
}

function useGeometry(props: BarChartProps, width: () => number) {
    return createMemo(() => {
        const n = Math.max(1, props.starts.length);
        const plotWidth = Math.max(10, width() - LEFT - RIGHT);
        const slot = plotWidth / n;
        const barWidth = slot >= 4 ? Math.min(slot - (slot >= 8 ? 2 : 1), 48) : slot;
        const offset = (slot - barWidth) / 2;
        const both = [...props.up, ...(props.down ?? [])];
        const { max, clipped } = domainMax(both, props.clipOutliers ?? false);
        const ticks = niceTicks(max, props.down ? 2 : 3);
        const top = ticks.at(-1) ?? 1;
        const plotHeight = props.height - TOP - BOTTOM;
        const zero = props.down ? TOP + plotHeight / 2 : TOP + plotHeight;
        const half = zero - TOP;
        const x = (i: number) => LEFT + i * slot + offset;
        const upY = (v: number) => zero - (Math.min(v, top) / top) * half;
        const downY = (v: number) => zero + (Math.min(v, top) / top) * half;
        return {
            slot,
            zero,
            clipped,
            upTicks: ticks.map((t) => ({ y: upY(t), label: compact(t) })),
            downTicks: props.down ? ticks.slice(1).map((t) => ({ y: downY(t), label: `-${compact(t)}` })) : [],
            upPath: barPath(props.up, x, barWidth, upY, zero),
            downPath: props.down ? barPath(props.down, x, barWidth, downY, zero) : '',
            labels: timeLabels(props.starts, (i) => LEFT + i * slot + slot / 2),
        };
    });
}

function BarChart(props: BarChartProps) {
    const [width, ref] = observeWidth();
    const tip = useTooltip();
    const [hover, setHover] = createSignal(-1);
    const geometry = useGeometry(props, width);
    const onMove = (event: MouseEvent) => {
        const index = Math.floor((localX(event) - LEFT) / geometry().slot);
        if (index < 0 || index >= props.starts.length) {
            setHover(-1);
            tip.hide();
            return;
        }
        setHover(index);
        tip.show(event, props.tooltip(index));
    };
    const onLeave = () => {
        setHover(-1);
        tip.hide();
    };
    return (
        <div class="insights-chart" ref={ref}>
            <Show when={width() > 0}>
                <svg width={width()} height={props.height} onMouseMove={onMove} onMouseLeave={onLeave} role="img">
                    <Show when={hover() >= 0}>
                        <rect class="insights-hover-band" x={LEFT + hover() * geometry().slot} y={TOP} width={Math.max(2, geometry().slot)} height={props.height - TOP - BOTTOM} />
                    </Show>
                    <For each={[...geometry().upTicks, ...geometry().downTicks]}>
                        {(tick) => (
                            <>
                                <line class="insights-grid" x1={LEFT} x2={width() - RIGHT} y1={tick.y} y2={tick.y} />
                                <text class="insights-axis-label" x={LEFT - 6} y={tick.y + 4} text-anchor="end">
                                    {tick.label}
                                </text>
                            </>
                        )}
                    </For>
                    <path class={props.upClass} d={geometry().upPath} />
                    <Show when={props.downClass}>{(cls) => <path class={cls()} d={geometry().downPath} />}</Show>
                    <line class="insights-axis" x1={LEFT} x2={width() - RIGHT} y1={geometry().zero} y2={geometry().zero} />
                    <For each={geometry().labels}>
                        {(label) => (
                            <text class="insights-axis-label" x={label.x} y={props.height - 6} text-anchor="middle">
                                {label.text}
                            </text>
                        )}
                    </For>
                </svg>
            </Show>
            <Show when={geometry().clipped}>
                <div class="insights-muted insights-chart-note">Outlier weeks are clipped at the top of the scale. Hover a bar for its exact numbers.</div>
            </Show>
        </div>
    );
}

export function CommitsOverTime(props: { stats: RepoStats }) {
    const weeks = () => props.stats.weeks;
    const starts = createMemo(() => weeks().map((w) => w.start));
    const commits = createMemo(() => weeks().map((w) => w.commits));
    const peak = createMemo(() => weeks().reduce((m, w) => Math.max(m, w.commits), 0));
    return (
        <Section title="Commits over time" note={`Weekly, peak ${pluralize(peak(), 'commit')} in a week`}>
            <BarChart
                starts={starts()}
                up={commits()}
                height={170}
                upClass="insights-bars-commits"
                tooltip={(i) => ({
                    title: `Week of ${formatDayKey(weeks()[i].start)}`,
                    lines: [pluralize(weeks()[i].commits, 'commit'), pluralize(weeks()[i].authors, 'author')],
                })}
            />
        </Section>
    );
}

export function CodeChurn(props: { stats: RepoStats }) {
    const weeks = () => props.stats.weeks;
    const starts = createMemo(() => weeks().map((w) => w.start));
    const additions = createMemo(() => weeks().map((w) => w.additions));
    const deletions = createMemo(() => weeks().map((w) => w.deletions));
    return (
        <Section title="Code churn" note="Lines added and removed per week">
            <BarChart
                starts={starts()}
                up={additions()}
                down={deletions()}
                height={200}
                upClass="insights-bars-added"
                downClass="insights-bars-removed"
                clipOutliers
                tooltip={(i) => ({
                    title: `Week of ${formatDayKey(weeks()[i].start)}`,
                    lines: [`+${formatNumber(weeks()[i].additions)} added`, `-${formatNumber(weeks()[i].deletions)} removed`, pluralize(weeks()[i].commits, 'commit')],
                })}
            />
        </Section>
    );
}
