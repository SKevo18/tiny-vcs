import type * as monaco from 'monaco-editor';
import { isRecord } from './parse';

type CharacterPair = [string, string];

/** Monaco's `IndentAction` values for VS Code's `onEnterRules` action names. */
const INDENT_ACTIONS: Record<string, monaco.languages.IndentAction> = { none: 0, indent: 1, indentOutdent: 2, outdent: 3 };

/** A VS Code regex, written as a string or as `{ pattern, flags }`. Invalid patterns give undefined. */
export function toRegExp(value: unknown): RegExp | undefined {
    const pattern = typeof value === 'string' ? value : isRecord(value) && typeof value.pattern === 'string' ? value.pattern : undefined;
    const flags = isRecord(value) && typeof value.flags === 'string' ? value.flags : undefined;
    if (pattern === undefined) return undefined;
    try {
        return new RegExp(pattern, flags);
    } catch {
        // VS Code also drops patterns JavaScript cannot compile, so the rule just does not apply.
        return undefined;
    }
}

function isPair(value: unknown): value is CharacterPair {
    return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'string';
}

function pairs(value: unknown): CharacterPair[] | undefined {
    return Array.isArray(value) ? value.filter(isPair) : undefined;
}

function autoClosingPairs(value: unknown): monaco.languages.IAutoClosingPairConditional[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const out: monaco.languages.IAutoClosingPairConditional[] = [];
    for (const entry of value) {
        if (isPair(entry)) out.push({ open: entry[0], close: entry[1] });
        else if (isRecord(entry) && typeof entry.open === 'string' && typeof entry.close === 'string') {
            const notIn = typeof entry.notIn === 'string' ? [entry.notIn] : Array.isArray(entry.notIn) ? entry.notIn.filter((n): n is string => typeof n === 'string') : undefined;
            out.push({ open: entry.open, close: entry.close, notIn });
        }
    }
    return out;
}

function comments(value: unknown): monaco.languages.CommentRule | undefined {
    if (!isRecord(value)) return undefined;
    const line = value.lineComment;
    const lineComment = typeof line === 'string' ? line : isRecord(line) && typeof line.comment === 'string' ? line.comment : undefined;
    return { lineComment, blockComment: isPair(value.blockComment) ? value.blockComment : undefined };
}

function indentationRules(value: unknown): monaco.languages.IndentationRule | undefined {
    if (!isRecord(value)) return undefined;
    const increaseIndentPattern = toRegExp(value.increaseIndentPattern);
    const decreaseIndentPattern = toRegExp(value.decreaseIndentPattern);
    if (!increaseIndentPattern || !decreaseIndentPattern) return undefined;
    return { increaseIndentPattern, decreaseIndentPattern, indentNextLinePattern: toRegExp(value.indentNextLinePattern), unIndentedLinePattern: toRegExp(value.unIndentedLinePattern) };
}

function onEnterRules(value: unknown): monaco.languages.OnEnterRule[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const out: monaco.languages.OnEnterRule[] = [];
    for (const rule of value) {
        if (!isRecord(rule) || !isRecord(rule.action)) continue;
        const beforeText = toRegExp(rule.beforeText);
        const indentAction = INDENT_ACTIONS[String(rule.action.indent)];
        if (!beforeText || indentAction === undefined) continue;
        out.push({
            beforeText,
            afterText: toRegExp(rule.afterText),
            previousLineText: toRegExp(rule.previousLineText),
            action: {
                indentAction,
                appendText: typeof rule.action.appendText === 'string' ? rule.action.appendText : undefined,
                removeText: typeof rule.action.removeText === 'number' ? rule.action.removeText : undefined,
            },
        });
    }
    return out;
}

function folding(value: unknown): monaco.languages.FoldingRules | undefined {
    if (!isRecord(value)) return undefined;
    const markers = isRecord(value.markers) ? { start: toRegExp(value.markers.start), end: toRegExp(value.markers.end) } : undefined;
    return {
        offSide: typeof value.offSide === 'boolean' ? value.offSide : undefined,
        markers: markers?.start && markers.end ? { start: markers.start, end: markers.end } : undefined,
    };
}

/** Converts a VS Code `language-configuration.json` into Monaco's language configuration. */
export function toLanguageConfiguration(json: unknown): monaco.languages.LanguageConfiguration {
    if (!isRecord(json)) return {};
    const config: monaco.languages.LanguageConfiguration = {
        comments: comments(json.comments),
        brackets: pairs(json.brackets),
        colorizedBracketPairs: pairs(json.colorizedBracketPairs),
        autoClosingPairs: autoClosingPairs(json.autoClosingPairs),
        surroundingPairs: autoClosingPairs(json.surroundingPairs),
        autoCloseBefore: typeof json.autoCloseBefore === 'string' ? json.autoCloseBefore : undefined,
        wordPattern: toRegExp(json.wordPattern),
        indentationRules: indentationRules(json.indentationRules),
        onEnterRules: onEnterRules(json.onEnterRules),
        folding: folding(json.folding),
    };
    return Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined));
}
