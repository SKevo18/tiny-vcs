import { createMemo, createSignal, For, Show } from 'solid-js';
import type { RepoStats } from '@ext/git/src/api';
import { formatNumber, pluralize } from '@/lib/format';
import { addDays, dayKey, formatDayKey, mondayOf, monthName, percentile } from './data';
import { localX, localY, observeWidth, Section, useTooltip } from './primitives';

const WEEKS = 53;
const LABEL_WIDTH = 30;
const HEADER = 18;
const LEVEL_OPACITY = [0.22, 0.35, 0.55, 0.78, 1];
const WEEKDAYS = ['Mon', '', 'Wed', '', 'Fri', '', ''];

interface Cell {
    key: string;
    count: number;
    level: number;
    col: number;
    row: number;
}

interface CalendarModel {
    cells: Cell[];
    months: { col: number; text: string }[];
    total: number;
    end: Date;
    recent: boolean;
}

/** The calendar ends today when the history reaches into the last year, else at the last commit. */
function buildModel(stats: RepoStats): CalendarModel {
    const counts = new Map(stats.days);
    const now = new Date();
    const lastCommit = new Date(stats.totals.lastTime * 1000);
    const recent = stats.totals.lastTime === 0 || now.getTime() - lastCommit.getTime() < 365 * 86_400_000;
    const end = new Date((recent ? now : lastCommit).setHours(12, 0, 0, 0));
    const start = addDays(mondayOf(end), -(WEEKS - 1) * 7);
    const raw: Omit<Cell, 'level'>[] = [];
    for (let date = start, i = 0; date <= end; date = addDays(date, 1), i += 1) {
        const key = dayKey(date);
        raw.push({ key, count: counts.get(key) ?? 0, col: Math.floor(i / 7), row: i % 7 });
    }
    const scale = Math.max(1, percentile(raw.map((c) => c.count), 0.95));
    const cells = raw.map((c) => ({ ...c, level: c.count === 0 ? 0 : Math.min(4, Math.ceil((c.count / scale) * 4)) }));
    const months: { col: number; text: string }[] = [];
    for (const cell of cells) {
        if (cell.row !== 0) continue;
        const date = addDays(start, cell.col * 7);
        const previous = addDays(date, -7);
        if (cell.col > 0 && date.getMonth() === previous.getMonth()) continue;
        if (cell.col > WEEKS - 3) continue;
        const last = months.at(-1);
        if (last && cell.col - last.col < 3) months.pop();
        months.push({ col: cell.col, text: monthName(date) });
    }
    return { cells, months, total: raw.reduce((sum, c) => sum + c.count, 0), end, recent };
}

export function ContributionCalendar(props: { stats: RepoStats }) {
    const [width, ref] = observeWidth();
    const tip = useTooltip();
    const [hover, setHover] = createSignal<Cell>();
    const model = createMemo(() => buildModel(props.stats));
    const step = createMemo(() => Math.max(8, Math.min(16, (width() - LABEL_WIDTH) / WEEKS)));
    const cell = () => Math.max(5, step() - 3);
    const title = () => {
        const m = model();
        const range = m.recent ? 'in the last year' : `in the year up to ${formatDayKey(dayKey(m.end))}`;
        return `${pluralize(m.total, 'contribution')} ${range}`;
    };
    const onMove = (event: MouseEvent) => {
        const col = Math.floor((localX(event) - LABEL_WIDTH) / step());
        const row = Math.floor((localY(event) - HEADER) / step());
        const found = model().cells[col * 7 + row];
        if (col < 0 || row < 0 || row > 6 || !found) {
            setHover(undefined);
            tip.hide();
            return;
        }
        setHover(found);
        tip.show(event, { title: `${found.count === 0 ? 'No' : formatNumber(found.count)} ${found.count === 1 ? 'commit' : 'commits'}`, lines: [formatDayKey(found.key)] });
    };
    const onLeave = () => {
        setHover(undefined);
        tip.hide();
    };
    return (
        <Section title={title()} actions={<Legend />}>
            <div class="insights-chart" ref={ref}>
                <Show when={width() > 0}>
                    <svg width={LABEL_WIDTH + WEEKS * step()} height={HEADER + 7 * step()} onMouseMove={onMove} onMouseLeave={onLeave} role="img" aria-label="Contribution calendar">
                        <For each={model().months}>{(m) => <text class="insights-axis-label" x={LABEL_WIDTH + m.col * step()} y={11}>{m.text}</text>}</For>
                        <For each={WEEKDAYS}>{(label, row) => <text class="insights-axis-label" x={0} y={HEADER + row() * step() + cell() - 1}>{label}</text>}</For>
                        <For each={model().cells}>
                            {(c) => (
                                <rect
                                    x={LABEL_WIDTH + c.col * step()}
                                    y={HEADER + c.row * step()}
                                    width={cell()}
                                    height={cell()}
                                    rx={2}
                                    class={c.level === 0 ? 'insights-cal-empty' : 'insights-cal-filled'}
                                    fill-opacity={LEVEL_OPACITY[c.level]}
                                />
                            )}
                        </For>
                        <Show when={hover()}>
                            {(h) => <rect class="insights-cal-outline" x={LABEL_WIDTH + h().col * step() - 0.5} y={HEADER + h().row * step() - 0.5} width={cell() + 1} height={cell() + 1} rx={2} />}
                        </Show>
                    </svg>
                </Show>
            </div>
        </Section>
    );
}

function Legend() {
    return (
        <span class="insights-legend">
            Less
            <For each={LEVEL_OPACITY}>
                {(opacity, level) => (
                    <svg width={10} height={10}>
                        <rect width={10} height={10} rx={2} class={level() === 0 ? 'insights-cal-empty' : 'insights-cal-filled'} fill-opacity={opacity} />
                    </svg>
                )}
            </For>
            More
        </span>
    );
}
