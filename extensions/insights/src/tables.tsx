import { createMemo, createSignal, For, Show } from 'solid-js';
import { openFile } from '@/editor/editors';
import type { LanguageStats, RepoStats } from '@ext/git/src/api';
import { formatNumber, fromNow, pluralize } from '@/lib/format';
import { basename, dirname, resolve } from '@/lib/paths';
import { Button, FileIcon } from '@/workbench/ui';
import { avatarColor, formatDay, formatMonthDay, initials, shortNumber } from './data';
import { languageRows } from './languages';
import { Avatar, Section } from './primitives';

function Card(props: { label: string; value: string; detail?: string }) {
    return (
        <div class="insights-card">
            <div class="insights-card-label">{props.label}</div>
            <div class="insights-card-value">{props.value}</div>
            <Show when={props.detail}>
                <div class="insights-muted insights-card-detail">{props.detail}</div>
            </Show>
        </div>
    );
}

function DateCard(props: { label: string; time: number }) {
    return (
        <Card
            label={props.label}
            value={props.time ? formatMonthDay(props.time) : '-'}
            detail={props.time ? `${new Date(props.time * 1000).getFullYear()}, ${fromNow(props.time)}` : undefined}
        />
    );
}

export function SummaryCards(props: { stats: RepoStats }) {
    const totals = () => props.stats.totals;
    const activeDays = () => props.stats.days.length;
    const perDay = () => (activeDays() === 0 ? 0 : totals().commits / activeDays());
    const spanDays = () => Math.max(1, Math.round((totals().lastTime - totals().firstTime) / 86_400) + 1);
    return (
        <div class="insights-cards">
            <Card label="Commits" value={formatNumber(totals().commits)} detail={props.stats.truncated ? 'Latest commits only' : 'Merges excluded'} />
            <Card label="Contributors" value={formatNumber(totals().authors)} />
            <Card label="Lines added" value={`+${shortNumber(totals().additions)}`} detail={`-${shortNumber(totals().deletions)} removed`} />
            <Card label="Files touched" value={formatNumber(totals().filesTouched)} />
            <DateCard label="First commit" time={totals().firstTime} />
            <DateCard label="Last commit" time={totals().lastTime} />
            <Card label="Active days" value={formatNumber(activeDays())} detail={`of ${pluralize(spanDays(), 'day')}`} />
            <Card label="Per active day" value={perDay().toFixed(1)} detail="commits" />
        </div>
    );
}

const AUTHOR_PAGE = 25;

export function ContributionIndex(props: { stats: RepoStats }) {
    const [showAll, setShowAll] = createSignal(false);
    const authors = createMemo(() => (showAll() ? props.stats.authors : props.stats.authors.slice(0, AUTHOR_PAGE)));
    const maxIndex = createMemo(() => props.stats.authors.reduce((m, a) => Math.max(m, a.index), 0.0001));
    return (
        <Section title="Contribution index" note="Weighted shares of commits 35%, changed lines 35%, active days 15% and files touched 15%">
            <div class="insights-table insights-authors" role="table">
                <div class="insights-row insights-head" role="row">
                    <span>#</span>
                    <span>Contributor</span>
                    <span class="num">Commits</span>
                    <span class="num">Lines</span>
                    <span class="num">Files</span>
                    <span class="num">Active days</span>
                    <span>First commit</span>
                    <span>Last commit</span>
                    <span>Index</span>
                </div>
                <For each={authors()}>
                    {(author, i) => (
                        <div class="insights-row" role="row">
                            <span class="insights-muted">{i() + 1}</span>
                            <span class="insights-person">
                                <Avatar name={author.name} initials={initials(author.name)} color={avatarColor(author.email)} />
                                <span class="insights-person-text">
                                    <span class="insights-ellipsis">{author.name}</span>
                                    <span class="insights-muted insights-ellipsis">{author.email}</span>
                                </span>
                            </span>
                            <span class="num">{formatNumber(author.commits)}</span>
                            <span class="num">
                                <span class="insights-added">+{shortNumber(author.additions)}</span> <span class="insights-removed">-{shortNumber(author.deletions)}</span>
                            </span>
                            <span class="num">{formatNumber(author.files)}</span>
                            <span class="num">{formatNumber(author.activeDays)}</span>
                            <span class="insights-muted">{formatDay(author.first)}</span>
                            <span class="insights-muted">{formatDay(author.last)}</span>
                            <span class="insights-index">
                                <span class="insights-index-track">
                                    <span class="insights-index-bar" style={{ width: `${(author.index / maxIndex()) * 100}%` }} />
                                </span>
                                <span class="num insights-index-value">{author.index.toFixed(1)}%</span>
                            </span>
                        </div>
                    )}
                </For>
            </div>
            <Show when={props.stats.authors.length > AUTHOR_PAGE}>
                <Button secondary class="insights-more" onClick={() => setShowAll(!showAll())}>
                    {showAll() ? 'Show fewer' : `Show all ${formatNumber(props.stats.authors.length)} contributors`}
                </Button>
            </Show>
        </Section>
    );
}

const HOTSPOT_PAGE = 20;

export function Hotspots(props: { stats: RepoStats; repo: string }) {
    const [showAll, setShowAll] = createSignal(false);
    const files = createMemo(() => (showAll() ? props.stats.hotspots : props.stats.hotspots.slice(0, HOTSPOT_PAGE)));
    const maxChurn = createMemo(() => props.stats.hotspots.reduce((m, h) => Math.max(m, h.additions + h.deletions), 1));
    return (
        <Section title="Hotspots" note="Most frequently changed files that still exist">
            <Show when={props.stats.hotspots.length > 0} fallback={<div class="insights-muted">No changed files in this range.</div>}>
                <div class="insights-table insights-hotspots" role="table">
                    <div class="insights-row insights-head" role="row">
                        <span>File</span>
                        <span class="num">Commits</span>
                        <span>Churn</span>
                        <span class="num">Authors</span>
                    </div>
                    <For each={files()}>
                        {(file) => (
                            <div class="insights-row clickable" role="row" title={file.path} onClick={() => void openFile(resolve(props.repo, file.path))}>
                                <span class="insights-file">
                                    <FileIcon name={basename(file.path)} />
                                    <span class="insights-ellipsis insights-file-name">{basename(file.path)}</span>
                                    <Show when={file.path.includes('/')}>
                                        <span class="insights-muted insights-ellipsis">{dirname(file.path)}</span>
                                    </Show>
                                </span>
                                <span class="num">{formatNumber(file.commits)}</span>
                                <span class="insights-churn" title={`+${formatNumber(file.additions)} -${formatNumber(file.deletions)}`}>
                                    <span class="insights-churn-track">
                                        <span class="insights-churn-added" style={{ width: `${(file.additions / maxChurn()) * 100}%` }} />
                                        <span class="insights-churn-removed" style={{ width: `${(file.deletions / maxChurn()) * 100}%` }} />
                                    </span>
                                    <span class="num insights-muted">{shortNumber(file.additions + file.deletions)}</span>
                                </span>
                                <span class="num">{formatNumber(file.authors)}</span>
                            </div>
                        )}
                    </For>
                </div>
                <Show when={props.stats.hotspots.length > HOTSPOT_PAGE}>
                    <Button secondary class="insights-more" onClick={() => setShowAll(!showAll())}>
                        {showAll() ? 'Show fewer' : `Show all ${props.stats.hotspots.length} files`}
                    </Button>
                </Show>
            </Show>
        </Section>
    );
}

export function Languages(props: { languages: LanguageStats[] | undefined }) {
    const rows = createMemo(() => languageRows(props.languages ?? []));
    const total = createMemo(() => rows().reduce((sum, r) => sum + r.lines, 0));
    return (
        <Section title="Languages" note={`${formatNumber(total())} lines in the working tree, lock files excluded`}>
            <Show when={rows().length > 0} fallback={<div class="insights-muted">{props.languages ? 'No text files found.' : 'Counting lines...'}</div>}>
                <div class="insights-language-bar">
                    <For each={rows()}>{(row) => <span style={{ width: `${row.percent}%`, background: row.color }} title={`${row.name} ${row.percent.toFixed(1)}%`} />}</For>
                </div>
                <div class="insights-languages">
                    <For each={rows()}>
                        {(row) => (
                            <div class="insights-language">
                                <span class="insights-dot" style={{ background: row.color }} />
                                <span class="insights-language-name">{row.name}</span>
                                <span class="insights-muted">{row.percent.toFixed(1)}%</span>
                                <span class="insights-muted insights-language-detail">
                                    {formatNumber(row.lines)} lines, {pluralize(row.files, 'file')}
                                </span>
                            </div>
                        )}
                    </For>
                </div>
            </Show>
        </Section>
    );
}
