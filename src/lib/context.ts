import { createSignal } from 'solid-js';

const values = new Map<string, unknown>();
const [version, setVersion] = createSignal(0);

/** Sets a context key used by `when` clauses (keybindings, menus, command palette). */
export function setContext(key: string, value: unknown): void {
    if (values.get(key) === value) return;
    values.set(key, value);
    setVersion((v) => v + 1);
}

export function getContext(key: string): unknown {
    return values.get(key);
}

/** Reactive variant of {@link evaluateWhen} for UI that shows or hides with context. */
export function whenSignal(expression: string | undefined, overlay?: Readonly<Record<string, unknown>>): () => boolean {
    return () => {
        version();
        return evaluateWhen(expression, overlay);
    };
}

type Expr =
    | { kind: 'const'; value: boolean }
    | { kind: 'key'; key: string }
    | { kind: 'not'; expr: Expr }
    | { kind: 'and' | 'or'; left: Expr; right: Expr }
    | { kind: 'eq' | 'neq'; key: string; value: string }
    | { kind: 'regex'; key: string; regex: RegExp };

const TOKEN = /\s*(&&|\|\||==|!=|=~|!|\(|\)|'[^']*'|"[^"]*"|\/(?:\\.|[^/\\])+\/[a-z]*|[^\s()!=&|]+)/y;

function tokenize(source: string): string[] {
    const tokens: string[] = [];
    TOKEN.lastIndex = 0;
    while (TOKEN.lastIndex < source.length) {
        const match = TOKEN.exec(source);
        if (!match) break;
        tokens.push(match[1]);
    }
    return tokens;
}

function unquote(token: string): string {
    return /^(['"]).*\1$/.test(token) ? token.slice(1, -1) : token;
}

function parse(source: string): Expr {
    const tokens = tokenize(source);
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];

    const primary = (): Expr => {
        const token = next();
        if (token === undefined) return { kind: 'const', value: true };
        if (token === '(') {
            const inner = or();
            if (peek() === ')') pos += 1;
            return inner;
        }
        if (token === 'true' || token === 'false') return { kind: 'const', value: token === 'true' };
        const op = peek();
        if (op === '==' || op === '!=') {
            pos += 1;
            return { kind: op === '==' ? 'eq' : 'neq', key: token, value: unquote(next() ?? '') };
        }
        if (op === '=~') {
            pos += 1;
            const literal = next() ?? '//';
            const lastSlash = literal.lastIndexOf('/');
            return { kind: 'regex', key: token, regex: new RegExp(literal.slice(1, lastSlash), literal.slice(lastSlash + 1)) };
        }
        return { kind: 'key', key: token };
    };
    const unary = (): Expr => (peek() === '!' ? (next(), { kind: 'not', expr: unary() }) : primary());
    const and = (): Expr => {
        let left = unary();
        while (peek() === '&&') {
            pos += 1;
            left = { kind: 'and', left, right: unary() };
        }
        return left;
    };
    const or = (): Expr => {
        let left = and();
        while (peek() === '||') {
            pos += 1;
            left = { kind: 'or', left, right: and() };
        }
        return left;
    };
    return or();
}

type Lookup = (key: string) => unknown;

function evaluate(expr: Expr, get: Lookup): boolean {
    switch (expr.kind) {
        case 'const':
            return expr.value;
        case 'key':
            return Boolean(get(expr.key));
        case 'not':
            return !evaluate(expr.expr, get);
        case 'and':
            return evaluate(expr.left, get) && evaluate(expr.right, get);
        case 'or':
            return evaluate(expr.left, get) || evaluate(expr.right, get);
        case 'eq':
            return String(get(expr.key) ?? '') === expr.value;
        case 'neq':
            return String(get(expr.key) ?? '') !== expr.value;
        case 'regex':
            return expr.regex.test(String(get(expr.key) ?? ''));
    }
}

const parsed = new Map<string, Expr>();

/**
 * Evaluates a VS Code style `when` clause against the current context. Empty means true. Keys in
 * `overlay` win over the global context, for clauses about one item like `viewItem == file`.
 */
export function evaluateWhen(expression: string | undefined, overlay?: Readonly<Record<string, unknown>>): boolean {
    if (!expression?.trim()) return true;
    let expr = parsed.get(expression);
    if (!expr) {
        expr = parse(expression);
        parsed.set(expression, expr);
    }
    return evaluate(expr, overlay ? (key) => (Object.hasOwn(overlay, key) ? overlay[key] : values.get(key)) : (key) => values.get(key));
}

const FOCUS_KEYS = ['editorTextFocus', 'editorFocus', 'terminalFocus', 'inputFocus', 'textInputFocus', 'listFocus'];

/** Tracks DOM focus into context keys. Containers declare extra keys with `data-context="a b"`. */
export function installFocusTracking(): void {
    let areaKeys: string[] = [];
    const update = (target: Element | null) => {
        for (const key of [...FOCUS_KEYS, ...areaKeys]) setContext(key, false);
        areaKeys = [];
        if (!target) return;
        const inMonaco = target.closest('.monaco-editor') !== null;
        const inMonacoWidget = target.closest('.find-widget, .rename-box, .monaco-inputbox, .zone-widget') !== null;
        const inTerminal = target.closest('.xterm') !== null;
        const isInput = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target as HTMLElement).isContentEditable;
        setContext('editorFocus', inMonaco);
        setContext('editorTextFocus', inMonaco && !inMonacoWidget);
        setContext('terminalFocus', inTerminal);
        setContext('inputFocus', isInput && (!inMonaco || inMonacoWidget) && !inTerminal);
        setContext('textInputFocus', isInput);
        for (let el: Element | null = target; el; el = el.parentElement) {
            const declared = el.getAttribute('data-context');
            if (declared) areaKeys.push(...declared.split(' '));
            if (el.getAttribute('role') === 'tree' || el.getAttribute('role') === 'listbox') setContext('listFocus', true);
        }
        for (const key of areaKeys) setContext(key, true);
    };
    document.addEventListener('focusin', (event) => update(event.target as Element));
    document.addEventListener('focusout', (event) => {
        if (!event.relatedTarget) update(null);
    });
}
