import type { IDecoration, IMarker, Terminal } from '@xterm/xterm';

type MarkKind = 'success' | 'failure' | 'bell';

interface Mark {
    decoration: IDecoration;
    kind: MarkKind;
}

/** The theme color of each kind of mark, the color it takes without one, and its third of the overview ruler. */
const MARKS: Record<MarkKind, { color: string; fallback: string; position: 'left' | 'center' | 'right' }> = {
    success: { color: 'terminalCommandDecoration-successBackground', fallback: '#2EA043', position: 'left' },
    failure: { color: 'terminalCommandDecoration-errorBackground', fallback: '#F14C4C', position: 'right' },
    bell: { color: 'editorInfo-foreground', fallback: '#3794FF', position: 'center' },
};

function markColor(kind: MarkKind): string {
    const { color, fallback } = MARKS[kind];
    return getComputedStyle(document.documentElement).getPropertyValue(`--vscode-${color}`).trim() || fallback;
}

/**
 * Marks the terminal's overview ruler like VS Code does. A command that succeeded marks it green and one that failed red,
 * and a bell marks it blue, which agents like omp ring when they finish a turn. Shells report prompts and exit codes
 * with OSC 633, which Tiny VSC's shell integration sends, or with OSC 133, which fish, iTerm2 style prompts and omp send.
 */
export class CommandMarks {
    readonly #term: Terminal;
    readonly #marks = new Set<Mark>();
    #prompt: IMarker | undefined;
    #running = false;
    #lastBell: IMarker | undefined;

    constructor(term: Terminal) {
        this.#term = term;
        for (const ident of [633, 133]) term.parser.registerOscHandler(ident, (data) => this.#sequence(data));
        term.onBell(() => this.#bell());
    }

    #sequence(data: string): boolean {
        const [kind, code] = data.split(';');
        if (kind === 'A') this.#promptStarted();
        else if (kind === 'C') this.#running = true;
        else if (kind === 'D' && this.#running) this.#commandFinished(code);
        return true;
    }

    #promptStarted() {
        // A prompt where no command ran, or one the shell drew again, marks nothing.
        this.#prompt?.dispose();
        this.#prompt = this.#term.registerMarker(0);
        this.#running = false;
    }

    #commandFinished(code: string | undefined) {
        this.#running = false;
        const marker = this.#prompt;
        if (!marker || code === undefined || !/^-?\d+$/.test(code)) return;
        this.#prompt = undefined;
        this.#mark(marker, Number(code) === 0 ? 'success' : 'failure');
    }

    /** A bell that rings again on the line of the last one, like a key the shell refuses, marks nothing new. */
    #bell() {
        const marker = this.#term.registerMarker(0);
        if (this.#lastBell && !this.#lastBell.isDisposed && this.#lastBell.line === marker.line) {
            marker.dispose();
            return;
        }
        this.#lastBell = marker;
        this.#mark(marker, 'bell');
    }

    #mark(marker: IMarker, kind: MarkKind) {
        const decoration = this.#term.registerDecoration({ marker, overviewRulerOptions: { color: markColor(kind), position: MARKS[kind].position } });
        if (!decoration) return;
        const mark = { decoration, kind };
        this.#marks.add(mark);
        decoration.onDispose(() => this.#marks.delete(mark));
    }

    /** Paints the marks in the colors of the current theme. */
    recolor(): void {
        for (const { decoration, kind } of this.#marks) {
            const options = decoration.options.overviewRulerOptions;
            if (options) options.color = markColor(kind);
        }
    }
}
