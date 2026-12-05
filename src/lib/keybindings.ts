import * as jsonc from 'jsonc-parser';
import { createSignal } from 'solid-js';
import { executeCommand } from './commands';
import { evaluateWhen, setContext } from './context';
import type { Disposer } from './emitter';
import { DEFAULT_KEYBINDINGS, type KeybindingRule } from './keybindings-defaults';
import { isMac } from './platform';
import { nativeTextField } from './textfield';

export type { KeybindingRule } from './keybindings-defaults';

export interface ResolvedRule {
    chords: string[];
    command: string;
    when?: string;
    args?: unknown;
    source: 'default' | 'user';
}

const CODE_KEYS: Record<string, string> = {
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    IntlBackslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Space: 'space',
    Enter: 'enter',
    NumpadEnter: 'enter',
    Escape: 'escape',
    Tab: 'tab',
    Backspace: 'backspace',
    Delete: 'delete',
    Insert: 'insert',
    Home: 'home',
    End: 'end',
    PageUp: 'pageup',
    PageDown: 'pagedown',
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
    NumpadAdd: 'numpad_add',
    NumpadSubtract: 'numpad_subtract',
    NumpadMultiply: 'numpad_multiply',
    NumpadDivide: 'numpad_divide',
};

const KEY_ALIASES: Record<string, string> = { esc: 'escape', return: 'enter', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', oem_3: '`' };

function keyFromCode(code: string): string | undefined {
    if (code.startsWith('Key') && code.length === 4) return code.slice(3).toLowerCase();
    if (code.startsWith('Digit')) return code.slice(5);
    if (/^Numpad\d$/.test(code)) return `numpad${code.slice(6)}`;
    if (/^F\d{1,2}$/.test(code)) return code.toLowerCase();
    return CODE_KEYS[code];
}

/** Canonical form of one chord, with modifiers in a fixed order followed by the key. */
function canonical(ctrl: boolean, shift: boolean, alt: boolean, meta: boolean, key: string): string {
    return `${ctrl ? 'ctrl+' : ''}${shift ? 'shift+' : ''}${alt ? 'alt+' : ''}${meta ? 'meta+' : ''}${key}`;
}

/** Parses one chord like `cmd+shift+p`, `alt+[Period]` or `mod+k`. */
export function parseChord(text: string): string | undefined {
    const parts = text.toLowerCase().split('+');
    let key = parts.pop() ?? '';
    if (key === '' && text.endsWith('+')) key = '+';
    let ctrl = false;
    let shift = false;
    let alt = false;
    let meta = false;
    for (const part of parts) {
        if (part === 'ctrl' || part === 'control') ctrl = true;
        else if (part === 'shift') shift = true;
        else if (part === 'alt' || part === 'option' || part === 'opt') alt = true;
        else if (part === 'cmd' || part === 'meta' || part === 'win' || part === 'super') meta = true;
        else if (part === 'mod') {
            if (isMac) meta = true;
            else ctrl = true;
        }
    }
    const scan = /^\[(\w+)\]$/.exec(text.split('+').pop() ?? '');
    // A letter scan code names the physical key, which differs from the letter on layouts like QWERTZ, so it keeps its own form.
    if (scan) key = /^Key[A-Z]$/.test(scan[1]) ? `[${scan[1].toLowerCase()}]` : (keyFromCode(scan[1]) ?? scan[1].toLowerCase());
    key = KEY_ALIASES[key] ?? key;
    if (!key || ['ctrl', 'shift', 'alt', 'cmd', 'meta', 'mod'].includes(key)) return undefined;
    return canonical(ctrl, shift, alt, meta, key);
}

/**
 * The key a press means. Letters follow the keyboard layout, so `cmd+z` is the key labelled Z on a QWERTZ keyboard
 * too, like in VS Code. Other keys, and letters typed with Option or on non-Latin layouts, go by their position.
 */
function keyFromEvent(event: KeyboardEvent): string {
    const letter = event.key.length === 1 ? event.key.toLowerCase() : '';
    if (letter >= 'a' && letter <= 'z') return letter;
    return keyFromCode(event.code) ?? event.key.toLowerCase();
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn']);

export function chordFromEvent(event: KeyboardEvent): string | undefined {
    if (MODIFIER_KEYS.has(event.key)) return undefined;
    return canonical(event.ctrlKey, event.shiftKey, event.altKey, event.metaKey, keyFromEvent(event));
}

/** The chords a key press can match. The first one goes by the letter, the second one by the physical key for `[KeyY]` bindings. */
export function chordsFromEvent(event: KeyboardEvent): string[] {
    const chord = chordFromEvent(event);
    if (!chord) return [];
    const scan = /^Key([A-Z])$/.exec(event.code);
    return scan ? [chord, canonical(event.ctrlKey, event.shiftKey, event.altKey, event.metaKey, `[key${scan[1].toLowerCase()}]`)] : [chord];
}

const MAC_SYMBOLS: Record<string, string> = { ctrl: '⌃', shift: '⇧', alt: '⌥', meta: '⌘' };
const KEY_LABELS: Record<string, string> = { enter: '↵', escape: 'Esc', backspace: '⌫', delete: '⌦', up: '↑', down: '↓', left: '←', right: '→', tab: '⇥', space: 'Space' };

/** Human readable label, like `⇧⌘P` on macOS or `Ctrl+Shift+P` elsewhere. */
export function chordLabel(chord: string): string {
    const parts = chord.split('+');
    const key = parts.pop() ?? '';
    const keyLabel = KEY_LABELS[key] ?? /^\[key([a-z])\]$/.exec(key)?.[1].toUpperCase() ?? (key.length === 1 ? key.toUpperCase() : key.replace(/^f(\d+)$/, 'F$1'));
    if (isMac) return `${parts.map((p) => MAC_SYMBOLS[p] ?? p).join('')}${keyLabel}`;
    const names: Record<string, string> = { ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', meta: 'Win' };
    return [...parts.map((p) => names[p] ?? p), keyLabel].join('+');
}

const [userRules, setUserRules] = createSignal<KeybindingRule[]>([]);
const featureDefaults: KeybindingRule[] = [];

/** Adds default keybindings for a feature module. User keybindings still override them. The disposer removes them again. */
export function registerDefaultKeybindings(rules: KeybindingRule[]): Disposer {
    featureDefaults.push(...rules);
    resolveDefaults();
    return () => {
        for (const rule of rules) {
            const index = featureDefaults.indexOf(rule);
            if (index !== -1) featureDefaults.splice(index, 1);
        }
        resolveDefaults();
    };
}

function resolveDefaults() {
    resolved = resolve([...DEFAULT_KEYBINDINGS, ...featureDefaults], userRules());
    setUserRules([...userRules()]);
}

let resolved: ResolvedRule[] = [];

function resolve(rules: KeybindingRule[], user: KeybindingRule[]): ResolvedRule[] {
    let out: ResolvedRule[] = [];
    for (const [index, rule] of [...rules, ...user].entries()) {
        if (rule.command.startsWith('-')) {
            const command = rule.command.slice(1);
            const chords = rule.key ? rule.key.split(' ').map(parseChord) : undefined;
            out = out.filter((r) => !(r.command === command && (!chords || chords.join(' ') === r.chords.join(' '))));
            continue;
        }
        const chords = rule.key.trim().split(/\s+/).map(parseChord);
        if (chords.some((c) => c === undefined)) continue;
        out.push({ chords: chords as string[], command: rule.command, when: rule.when, args: rule.args, source: index < rules.length ? 'default' : 'user' });
    }
    return out;
}

/** Every active keybinding after user overrides, in resolution order. Reactive. */
export function resolvedKeybindings(): readonly ResolvedRule[] {
    userRules();
    return resolved;
}

export function setUserKeybindings(rules: KeybindingRule[]): void {
    resolved = resolve([...DEFAULT_KEYBINDINGS, ...featureDefaults], rules);
    setUserRules(rules);
}

export function parseKeybindingsJson(text: string): KeybindingRule[] {
    const parsed: unknown = jsonc.parse(text, [], { allowTrailingComma: true });
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((r): r is KeybindingRule => typeof r === 'object' && r !== null && typeof r.command === 'string' && typeof (r.key ?? '') === 'string');
}

/**
 * Keybinding label for a command, for menus and the command palette. The newest user binding wins,
 * otherwise the first default, so a command with alternate keys shows its primary one. Reactive.
 */
export function keybindingFor(command: string): string | undefined {
    userRules();
    const rules = resolved.filter((r) => r.command === command);
    const rule = rules.findLast((r) => r.source === 'user') ?? rules[0];
    return rule?.chords.map(chordLabel).join(' ');
}

let pending: string | undefined;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
const [pendingChord, setPendingChord] = createSignal<string | undefined>();

export { pendingChord };

/** WKWebView performs these in text fields only through menu items, so the dispatcher does it for them. */
const TEXT_FIELD_EDITS = new Map(
    [['mod+a', 'selectAll'], ['mod+z', 'undo'], ['mod+shift+z', 'redo'], ...(isMac ? [] : [['ctrl+y', 'redo']])].map(([key, edit]) => [parseChord(key), edit]),
);

function clearPending() {
    pending = undefined;
    clearTimeout(pendingTimer);
    setPendingChord(undefined);
}

function handleKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    const chords = chordsFromEvent(event);
    if (chords.length === 0) return;
    const sequences = chords.map((chord) => (pending ? `${pending} ${chord}` : chord));
    const active = resolved.filter((r) => evaluateWhen(r.when));
    const exact = active.findLast((r) => sequences.includes(r.chords.join(' ')));
    const prefix = pending ? undefined : chords.find((chord) => active.some((r) => r.chords.length > 1 && r.chords[0] === chord));
    if (prefix && !exact) {
        event.preventDefault();
        event.stopPropagation();
        pending = prefix;
        setPendingChord(chordLabel(prefix));
        clearTimeout(pendingTimer);
        pendingTimer = setTimeout(clearPending, 3000);
        return;
    }
    const wasPending = pending !== undefined;
    clearPending();
    if (exact) {
        event.preventDefault();
        event.stopPropagation();
        void executeCommand(exact.command, ...(exact.args === undefined ? [] : [exact.args]));
    } else if (wasPending) {
        event.preventDefault();
        event.stopPropagation();
    } else {
        const edit = TEXT_FIELD_EDITS.get(chords[0]);
        if (!edit || !nativeTextField(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        document.execCommand(edit);
    }
}

/** Installs the global keyboard dispatcher and double-Shift detection. */
export function installKeybindings(onDoubleShift: () => void): void {
    setContext('isMac', isMac);
    setContext('isLinux', /Linux/.test(navigator.userAgent));
    setContext('isWindows', /Windows/.test(navigator.userAgent));
    resolved = resolve([...DEFAULT_KEYBINDINGS, ...featureDefaults], userRules());
    window.addEventListener('keydown', handleKeydown, true);

    let shiftOnly = false;
    let lastShiftUp = 0;
    window.addEventListener(
        'keydown',
        (event) => {
            shiftOnly = event.key === 'Shift' && !event.repeat;
            if (!shiftOnly) lastShiftUp = 0;
        },
        true,
    );
    window.addEventListener(
        'keyup',
        (event) => {
            if (event.key !== 'Shift' || !shiftOnly) return;
            const now = performance.now();
            if (now - lastShiftUp < 350) {
                lastShiftUp = 0;
                onDoubleShift();
            } else {
                lastShiftUp = now;
            }
        },
        true,
    );
}
