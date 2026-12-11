import { createMemo, createSignal, For, Show } from 'solid-js';
import type { AuthorStats, RepoStats } from '@ext/git/src/api';
import { pluralize } from '@/lib/format';
import { avatarColor, formatDay, formatDayKey, initials, shortNumber } from './data';
import { Avatar, localX, localY, observeWidth, Section, useTooltip } from './primitives';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const PUNCH_LEFT = 40;
const PUNCH_TOP = 4;
const PUNCH_ROW = 30;

export function Punchcard(props: { stats: RepoStats }) {
    const [width, ref] = observeWidth();
    const tip = useTooltip();
    const [hover, setHover] = createSignal<[number, number]>();
    const column = createMemo(() => Math.max(12, (width() - PUNCH_LEFT) / 24));
    const max = createMemo(() => Math.max(1, ...props.stats.punchcard.flat()));
    const radius = () => Math.min(column(), PUNCH_ROW) / 2 - 1.5;
    const height = 7 * PUNCH_ROW + PUNCH_TOP + 20;
    const hourStep = () => (column() >= 22 ? 1 : column() >= 14 ? 2 : 3);
    const circles = createMemo(() =>
        props.stats.punchcard.flatMap((hours, day) =>
            hours.map((count, hour) => ({ day, hour, count, r: count === 0 ? 0 : Math.max(1.5, Math.sqrt(count / max()) * radius()) })),
        ),
    );
    const onMove = (event: MouseEvent) => {
        const hour = Math.floor((localX(event) - PUNCH_LEFT) / column());
        const day = Math.floor((localY(event) - PUNCH_TOP) / PUNCH_ROW);
        if (hour < 0 || hour > 23 || day < 0 || day > 6) {
            setHover(undefined);
            tip.hide();
            return;
        }
        setHover([day, hour]);
        const count = props.stats.punchcard[day][hour];
        tip.show(event, { title: pluralize(count, 'commit'), lines: [`${DAYS[day]} ${String(hour).padStart(2, '0')}:00 to ${String(hour).padStart(2, '0')}:59`] });
    };
    const onLeave = () => {
        setHover(undefined);
        tip.hide();
    };
    const cx = (hour: number) => PUNCH_LEFT + hour * column() + column() / 2;
    const cy = (day: number) => PUNCH_TOP + day * PUNCH_ROW + PUNCH_ROW / 2;
    return (
        <Section title="Punchcard" note="Commits by weekday and hour, in each author's local time">
            <div class="insights-chart" ref={ref}>
                <Show when={width() > 0}>
                    <svg width={PUNCH_LEFT + 24 * column()} height={height} onMouseMove={onMove} onMouseLeave={onLeave} role="img" aria-label="Punchcard">
                        <Show when={hover()}>
                            {(h) => <rect class="insights-hover-band" x={PUNCH_LEFT + h()[1] * column()} y={PUNCH_TOP + h()[0] * PUNCH_ROW} width={column()} height={PUNCH_ROW} rx={3} />}
                        </Show>
                        <For each={DAYS}>
                            {(day, i) => (
                                <>
                                    <line class="insights-grid" x1={PUNCH_LEFT} x2={PUNCH_LEFT + 24 * column()} y1={cy(i())} y2={cy(i())} />
                                    <text class="insights-axis-label" x={0} y={cy(i()) + 4}>
                                        {day.slice(0, 3)}
                                    </text>
                                </>
                            )}
                        </For>
                        <For each={Array.from({ length: 24 }, (_, h) => h)}>
                            {(hour) => (
                                <Show when={hour % hourStep() === 0}>
                                    <text class="insights-axis-label" x={cx(hour)} y={height - 4} text-anchor="middle">
                                        {hour}
                                    </text>
                                </Show>
                            )}
                        </For>
                        <For each={circles()}>{(c) => <Show when={c.r > 0}><circle class="insights-punch" cx={cx(c.hour)} cy={cy(c.day)} r={c.r} /></Show>}</For>
                    </svg>
                </Show>
            </div>
        </Section>
    );
}

function sparkPath(values: number[], max: number): { area: string; line: string } {
    const height = 100;
    const y = (v: number) => (height - (v / max) * (height - 4)).toFixed(1);
    let line = `M0 ${y(values[0] ?? 0)}`;
    values.forEach((v, i) => {
        line += `L${i + 0.5} ${y(v)}`;
    });
    line += `L${values.length} ${y(values.at(-1) ?? 0)}`;
    return { line, area: `${line}L${values.length} ${height}L0 ${height}Z` };
}

function ContributorCard(props: { author: AuthorStats; rank: number; starts: string[]; max: number }) {
    const tip = useTooltip();
    const [hover, setHover] = createSignal(-1);
    const paths = createMemo(() => sparkPath(props.author.weekly, props.max));
    const color = () => avatarColor(props.author.email);
    const onMove = (event: MouseEvent) => {
        const target = event.currentTarget;
        if (!(target instanceof Element)) return;
        const index = Math.min(props.starts.length - 1, Math.max(0, Math.floor((localX(event) / target.clientWidth) * props.starts.length)));
        setHover(index);
        tip.show(event, { title: `Week of ${formatDayKey(props.starts[index])}`, lines: [`${props.author.name}: ${pluralize(props.author.weekly[index] ?? 0, 'commit')}`] });
    };
    const onLeave = () => {
        setHover(-1);
        tip.hide();
    };
    return (
        <div class="insights-contributor">
            <div class="insights-contributor-header">
                <Avatar name={props.author.name} initials={initials(props.author.name)} color={color()} size={28} />
                <div class="insights-contributor-meta">
                    <div class="insights-contributor-name" title={props.author.email}>
                        {props.author.name}
                    </div>
                    <div class="insights-muted">
                        {pluralize(props.author.commits, 'commit')} <span class="insights-added">+{shortNumber(props.author.additions)}</span>{' '}
                        <span class="insights-removed">-{shortNumber(props.author.deletions)}</span>
                    </div>
                </div>
                <span class="insights-rank">#{props.rank}</span>
            </div>
            <svg class="insights-sparkline" viewBox={`0 0 ${Math.max(1, props.starts.length)} 100`} preserveAspectRatio="none" onMouseMove={onMove} onMouseLeave={onLeave} role="img">
                <path d={paths().area} style={{ fill: color() }} fill-opacity={0.25} />
                <path d={paths().line} style={{ stroke: color() }} class="insights-sparkline-line" />
                <Show when={hover() >= 0}>
                    <line class="insights-sparkline-cursor" x1={hover() + 0.5} x2={hover() + 0.5} y1={0} y2={100} />
                </Show>
            </svg>
            <div class="insights-muted insights-contributor-dates">
                {formatDay(props.author.first)} to {formatDay(props.author.last)}
            </div>
        </div>
    );
}

export function ContributorsOverTime(props: { stats: RepoStats }) {
    const top = createMemo(() => props.stats.authors.filter((a) => a.weekly.length > 0));
    const starts = createMemo(() => props.stats.weeks.map((w) => w.start));
    const max = createMemo(() => top().reduce((m, a) => a.weekly.reduce((n, v) => Math.max(n, v), m), 1));
    return (
        <Section title="Contributors over time" note="Weekly commits of the top contributors, on a shared scale">
            <div class="insights-contributors">
                <For each={top()}>{(author, i) => <ContributorCard author={author} rank={i() + 1} starts={starts()} max={max()} />}</For>
            </div>
        </Section>
    );
}
