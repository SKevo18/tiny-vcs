import type { IDecoration, IMarker, Terminal } from '@xterm/xterm';

interface MarkedCommand {
    decoration: IDecoration;
    exitCode: number;
}

/** The theme's color for a finished command, greenish blue when it succeeded and red when it failed. */
function commandColor(exitCode: number): string {
    const key = exitCode === 0 ? 'successBackground' : 'errorBackground';
    const color = getComputedStyle(document.documentElement).getPropertyValue(`--vscode-terminalCommandDecoration-${key}`).trim();
    return color || (exitCode === 0 ? '#1B81A8' : '#F14C4C');
}

/**
 * Marks the commands a shell runs in the terminal's overview ruler, like VS Code. Shells report prompts and exit codes
 * with OSC 633, which Tiny VSC's shell integration sends, or with OSC 133, which fish and iTerm2 style prompts send. A
 * command that succeeded marks the left half of the ruler at its prompt and a failed one the right half.
 */
export class CommandMarks {
    readonly #term: Terminal;
    readonly #commands = new Set<MarkedCommand>();
    #prompt: IMarker | undefined;
    #running = false;

    constructor(term: Terminal) {
        this.#term = term;
        for (const ident of [633, 133]) term.parser.registerOscHandler(ident, (data) => this.#sequence(data));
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
        const exitCode = Number(code);
        const decoration = this.#term.registerDecoration({ marker, overviewRulerOptions: { color: commandColor(exitCode), position: exitCode === 0 ? 'left' : 'right' } });
        if (!decoration) return;
        const command = { decoration, exitCode };
        this.#commands.add(command);
        decoration.onDispose(() => this.#commands.delete(command));
    }

    /** Paints the marks in the colors of the current theme. */
    recolor(): void {
        for (const { decoration, exitCode } of this.#commands) {
            const options = decoration.options.overviewRulerOptions;
            if (options) options.color = commandColor(exitCode);
        }
    }
}
