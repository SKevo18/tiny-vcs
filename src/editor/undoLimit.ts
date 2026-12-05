/** Monaco's type of a step that changed one file only. A step of several files, like a rename, has another type. */
const SINGLE_FILE_STEP = 0;

/**
 * How many of the oldest steps of a file to drop so that at most `limit` remain. Only steps of that file alone are
 * dropped, so a step that spans several files ends the run. A limit of 0 keeps every step.
 */
export function stepsToDrop(past: readonly { type: number }[], limit: number): number {
    if (limit <= 0) return 0;
    const excess = past.length - limit;
    let count = 0;
    while (count < excess && past[count].type === SINGLE_FILE_STEP) count += 1;
    return count;
}
