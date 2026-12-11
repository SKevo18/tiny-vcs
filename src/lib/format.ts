const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const numberFormat = new Intl.NumberFormat();

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 365 * 24 * 3600],
    ['month', 30 * 24 * 3600],
    ['week', 7 * 24 * 3600],
    ['day', 24 * 3600],
    ['hour', 3600],
    ['minute', 60],
];

/** "3 days ago" style label for a unix timestamp in seconds. */
export function fromNow(unixSeconds: number, now = Date.now() / 1000): string {
    const delta = unixSeconds - now;
    for (const [unit, seconds] of UNITS) {
        if (Math.abs(delta) >= seconds) return relativeFormat.format(Math.round(delta / seconds), unit);
    }
    return relativeFormat.format(0, 'minute');
}

export function formatDate(unixSeconds: number): string {
    return dateFormat.format(new Date(unixSeconds * 1000));
}

export function formatNumber(value: number): string {
    return numberFormat.format(value);
}

export function formatBytes(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function errorMessage(err: unknown): string {
    if (err instanceof Error) return err.message;
    return String(err);
}

export function pluralize(count: number, word: string, plural = `${word}s`): string {
    return `${formatNumber(count)} ${count === 1 ? word : plural}`;
}
