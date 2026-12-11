import { type LanguageStats, languages, type RepoStats, stats } from '@ext/git/src/api';
import { formatNumber } from '@/lib/format';

export interface TimeRange {
    id: string;
    label: string;
    /** Value for `git log --since`, empty for all time. */
    since: string;
}

export const TIME_RANGES: TimeRange[] = [
    { id: 'all', label: 'All time', since: '' },
    { id: 'year', label: 'Last year', since: '1 year ago' },
    { id: '6m', label: '6 months', since: '6 months ago' },
    { id: '3m', label: '3 months', since: '3 months ago' },
    { id: '30d', label: '30 days', since: '30 days ago' },
];

export const MAX_COMMITS = 50_000;

const statsCache = new Map<string, Promise<RepoStats>>();
const languageCache = new Map<string, Promise<LanguageStats[]>>();

/** Statistics for one (repo, rev, since) combination, shared by every open insights page. */
export function loadStats(repo: string, rev: string, since: string, refresh = false): Promise<RepoStats> {
    const key = `${repo}\0${rev}\0${since}`;
    const cached = statsCache.get(key);
    if (cached && !refresh) return cached;
    const promise = stats(repo, { rev: rev || undefined, since: since || undefined, maxCommits: MAX_COMMITS });
    promise.catch(() => statsCache.delete(key));
    statsCache.set(key, promise);
    return promise;
}

export function loadLanguages(repo: string, refresh = false): Promise<LanguageStats[]> {
    const cached = languageCache.get(repo);
    if (cached && !refresh) return cached;
    const promise = languages(repo);
    promise.catch(() => languageCache.delete(repo));
    languageCache.set(repo, promise);
    return promise;
}

const compactFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const monthDayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'short' });

export function compact(value: number): string {
    return compactFormat.format(value);
}

/** Full number below a million, compact above, so that card values and table cells keep their width. */
export function shortNumber(value: number): string {
    return value >= 1_000_000 ? compactFormat.format(value) : formatNumber(value);
}

/** Month and day without the year, like "Aug 24". */
export function formatMonthDay(unixSeconds: number): string {
    return monthDayFormat.format(new Date(unixSeconds * 1000));
}

/** Medium date without the time, for a unix timestamp in seconds. */
export function formatDay(unixSeconds: number): string {
    return dayFormat.format(new Date(unixSeconds * 1000));
}

/** Parses `YYYY-MM-DD` as a local date at noon, which keeps day arithmetic clear of DST shifts. */
export function parseDay(text: string): Date {
    const [y, m, d] = text.split('-').map(Number);
    return new Date(y, m - 1, d, 12);
}

export function dayKey(date: Date): string {
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${m}-${d}`;
}

export function formatDayKey(key: string): string {
    return dayFormat.format(parseDay(key));
}

export function monthName(date: Date): string {
    return monthFormat.format(date);
}

export function addDays(date: Date, days: number): Date {
    const out = new Date(date);
    out.setDate(out.getDate() + days);
    return out;
}

/** Monday on or before `date`. */
export function mondayOf(date: Date): Date {
    return addDays(date, -((date.getDay() + 6) % 7));
}

/** Round axis maximum and evenly spaced whole-number ticks from zero. */
export function niceTicks(max: number, count = 3): number[] {
    if (max <= 0) return [0, 1];
    const raw = max / count;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const factors = magnitude >= 10 ? [1, 2, 2.5, 5, 10] : [1, 2, 5, 10];
    const step = Math.max(1, factors.map((f) => f * magnitude).find((s) => s >= raw) ?? raw);
    const ticks = [0];
    while ((ticks.at(-1) ?? 0) < max) ticks.push(ticks.length * step);
    return ticks;
}

/** Value at percentile `p` (0..1) of the numbers, ignoring zeros. */
export function percentile(values: number[], p: number): number {
    const sorted = values.filter((v) => v > 0).toSorted((a, b) => a - b);
    if (sorted.length === 0) return 0;
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

export function initials(name: string): string {
    const words = name.replaceAll(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    if (words.length === 0) return '?';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + (words.at(-1) ?? ' ')[0]).toUpperCase();
}

const AVATAR_COLORS = ['blue', 'green', 'purple', 'orange', 'yellow', 'red'];

/** Stable chart color for an author, picked from the email. */
export function avatarColor(email: string): string {
    let hash = 0;
    for (const char of email.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) | 0;
    return `var(--vscode-charts-${AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]})`;
}
