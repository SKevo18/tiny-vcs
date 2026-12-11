export type Listener<T> = (event: T) => unknown;

/** VS Code's `Event`, a function that subscribes a listener and returns its Disposable. */
export type Event<T> = (listener: Listener<T>, thisArgs?: unknown, disposables?: Disposable[]) => Disposable;

export class Disposable {
    #callOnDispose: (() => unknown) | undefined;

    constructor(callOnDispose: () => unknown) {
        this.#callOnDispose = callOnDispose;
    }

    static from(...disposables: { dispose(): unknown }[]): Disposable {
        return new Disposable(() => {
            for (const disposable of disposables) disposable.dispose();
        });
    }

    dispose(): unknown {
        const call = this.#callOnDispose;
        this.#callOnDispose = undefined;
        return call?.();
    }
}

export class EventEmitter<T> {
    readonly #listeners = new Set<Listener<T>>();
    #disposed = false;
    #event: Event<T> | undefined;

    get event(): Event<T> {
        this.#event ??= (listener, thisArgs, disposables) => {
            const bound: Listener<T> = thisArgs === undefined ? listener : (event) => listener.call(thisArgs, event);
            if (!this.#disposed) this.#listeners.add(bound);
            const disposable = new Disposable(() => this.#listeners.delete(bound));
            disposables?.push(disposable);
            return disposable;
        };
        return this.#event;
    }

    fire(data: T): void {
        // An extension may call `fire` detached from its emitter, which VS Code ignores, so it must not throw.
        if (!(#listeners in this)) return;
        for (const listener of [...this.#listeners]) {
            try {
                listener(data);
            } catch (err) {
                // VS Code isolates listeners the same way, so one failing listener does not stop the rest.
                console.error(err);
            }
        }
    }

    dispose(): void {
        this.#disposed = true;
        this.#listeners.clear();
    }
}

export interface CancellationToken {
    isCancellationRequested: boolean;
    onCancellationRequested: Event<unknown>;
}

const noneEmitter = new EventEmitter<unknown>();

export const CancellationTokenNone: CancellationToken = Object.freeze({ isCancellationRequested: false, onCancellationRequested: noneEmitter.event });

export class CancellationTokenSource {
    readonly #emitter = new EventEmitter<unknown>();
    readonly token: CancellationToken;

    constructor() {
        const emitter = this.#emitter;
        const token = {
            isCancellationRequested: false,
            onCancellationRequested: emitter.event,
        };
        this.token = token;
    }

    cancel(): void {
        if (this.token.isCancellationRequested) return;
        this.token.isCancellationRequested = true;
        this.#emitter.fire(undefined);
    }

    dispose(cancel = false): void {
        if (cancel) this.cancel();
        this.#emitter.dispose();
    }
}

export class CancellationError extends Error {
    constructor() {
        super('Canceled');
        this.name = 'Canceled';
    }
}
