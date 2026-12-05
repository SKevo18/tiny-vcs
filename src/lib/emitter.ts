export type Disposer = () => void;

/** Minimal typed event emitter. */
export class Emitter<T> {
    #listeners = new Set<(value: T) => void>();

    on(listener: (value: T) => void): Disposer {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    fire(value: T): void {
        for (const listener of [...this.#listeners]) listener(value);
    }
}

/**
 * Disposers collected for one owner, like an extension's contributions. A disposer added after `dispose`
 * runs at once, for registrations an asynchronous load makes after its owner went away.
 */
export class DisposerBag {
    #disposers: Disposer[] = [];
    #disposed = false;

    add(disposer: Disposer): void {
        if (this.#disposed) disposer();
        else this.#disposers.push(disposer);
    }

    get disposed(): boolean {
        return this.#disposed;
    }

    /** Runs every disposer, last added first. */
    readonly dispose = (): void => {
        this.#disposed = true;
        for (const disposer of this.#disposers.splice(0).toReversed()) disposer();
    };
}

export type Debounced<A extends unknown[]> = ((...args: A) => void) & { flush(): void; cancel(): void };

/** Runs `fn` at most once per `ms`, on the trailing edge. */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): Debounced<A> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: A | undefined;
    const run = () => {
        timer = undefined;
        const args = pending;
        pending = undefined;
        if (args) fn(...args);
    };
    const debounced = (...args: A) => {
        pending = args;
        clearTimeout(timer);
        timer = setTimeout(run, ms);
    };
    debounced.flush = () => {
        clearTimeout(timer);
        run();
    };
    debounced.cancel = () => {
        clearTimeout(timer);
        timer = undefined;
        pending = undefined;
    };
    return debounced;
}
