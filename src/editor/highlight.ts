import { EncodedTokenMetadata, INITIAL, type StateStack } from '@shikijs/vscode-textmate';
import * as monaco from 'monaco-editor';
import { type BundledLanguage, type BundledTheme, bundledLanguages, createHighlighter, type Highlighter, type LanguageRegistration, type ThemeRegistration, type ThemeRegistrationResolved } from 'shiki';
import { semanticTokenRule } from '../extensions/host/main/languages-convert';
import type { Disposer } from '../lib/emitter';
import { errorMessage } from '../lib/format';
import { applyTheme, type ColorThemeData, loadColorTheme, type ThemeDefinition } from '../theme/theme';
import { notify } from '../workbench/notifications';
import { SHIKI_IDS } from './languages';

/** A TextMate grammar contributed by an extension, like VS Code's `contributes.grammars` entries. */
export interface GrammarRegistration {
    scopeName: string;
    /** Loads the grammar as a JSON object. */
    load: () => Promise<object>;
    /** Scopes that hold another language, mapped to its language id. Those languages load with the grammar. */
    embeddedLanguages?: Record<string, string>;
    /** Scopes this injection grammar injects into. */
    injectTo?: string[];
    tokenTypes?: Record<string, string>;
    balancedBracketScopes?: string[];
    unbalancedBracketScopes?: string[];
}

const THEMES: BundledTheme[] = ['dark-plus', 'light-plus'];
let highlighter: Highlighter | undefined;
const colorMap: string[] = [];
const scopeByColor = new Map<string, string>();
const registered = new Map<string, Promise<void>>();
const tokenizers = new Map<string, monaco.IDisposable>();
const grammarsByLanguage = new Map<string, GrammarRegistration>();
const grammarsByScope = new Map<string, { languageId?: string; registration: GrammarRegistration }>();
/** Scope name to the name shiki loaded its grammar under, or undefined when no grammar was found. */
const loadedScopes = new Map<string, Promise<string | undefined>>();

class TokenizerState implements monaco.languages.IState {
    constructor(readonly stack: StateStack) {}

    clone(): TokenizerState {
        return new TokenizerState(this.stack);
    }

    equals(other: monaco.languages.IState): boolean {
        return other instanceof TokenizerState && other.stack === this.stack;
    }
}

function normalizeColor(color: string | string[] | undefined): string | undefined {
    const value = Array.isArray(color) ? color[0] : color;
    if (typeof value !== 'string' || !value) return undefined;
    let hex = value.replace(/^#/, '').toLowerCase();
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join('');
    return hex;
}

const FONT_STYLES = ['italic', 'bold', 'underline', 'strikethrough'];

function normalizeFontStyle(style: string | undefined): string {
    if (!style) return '';
    const parts = new Set(style.split(/[\s,]+/).map((s) => (s === 'line-through' ? 'strikethrough' : s.toLowerCase())));
    return FONT_STYLES.filter((s) => parts.has(s)).join(' ');
}

function fontStyleBits(bits: number): string {
    return FONT_STYLES.filter((_, i) => bits & (1 << i)).join(' ');
}

/** Monaco styles semantic tokens by rules named after their type and modifiers, so simple `semanticTokenColors` keys map onto rules. */
function semanticRules(semantic: ColorThemeData['semanticTokenColors']): monaco.editor.ITokenThemeRule[] {
    const rules: monaco.editor.ITokenThemeRule[] = [];
    for (const [selector, value] of Object.entries(semantic ?? {})) {
        const token = semanticTokenRule(selector);
        if (!token) continue;
        const style = typeof value === 'string' ? { foreground: value } : value;
        const fontStyle = style.fontStyle ?? [style.bold && 'bold', style.italic && 'italic', style.underline && 'underline', style.strikethrough && 'strikethrough'].filter(Boolean).join(' ');
        rules.push({ token, foreground: normalizeColor(style.foreground), fontStyle: normalizeFontStyle(fontStyle) });
    }
    return rules;
}

/** Converts a VS Code TextMate theme into a Monaco theme. */
function toMonacoTheme(theme: ThemeRegistrationResolved, base?: monaco.editor.BuiltinTheme, extraRules: monaco.editor.ITokenThemeRule[] = []): monaco.editor.IStandaloneThemeData {
    const rules: monaco.editor.ITokenThemeRule[] = [];
    for (const { scope, settings } of theme.settings ?? theme.tokenColors ?? []) {
        if (!settings?.foreground && !settings?.background && !settings?.fontStyle) continue;
        const scopes = Array.isArray(scope) ? scope : scope ? [scope] : [];
        for (const token of scopes) {
            rules.push({ token, foreground: normalizeColor(settings.foreground), background: normalizeColor(settings.background), fontStyle: normalizeFontStyle(settings.fontStyle) });
        }
    }
    const colors: Record<string, string> = {};
    for (const [key, value] of Object.entries(theme.colors ?? {})) {
        const hex = normalizeColor(value);
        if (hex && /^[0-9a-f]{6}([0-9a-f]{2})?$/.test(hex)) colors[key] = `#${hex}`;
    }
    return { base: base ?? (theme.type === 'light' ? 'vs' : 'vs-dark'), inherit: false, colors, rules: [...rules, ...extraRules] };
}

/** Loads both syntax themes and defines them in Monaco. */
export async function initHighlighting(themeId: string): Promise<void> {
    const shiki = await createHighlighter({ themes: THEMES, langs: [] });
    highlighter = shiki;
    for (const id of THEMES) monaco.editor.defineTheme(id, toMonacoTheme(shiki.getTheme(id)));
    setSyntaxTheme(themeId);
}

/** Switches the syntax theme and rebuilds the color to scope lookup the tokenizers rely on. */
export function setSyntaxTheme(themeId: string): void {
    if (!highlighter?.getLoadedThemes().includes(themeId)) return;
    const { colorMap: colors } = highlighter.setTheme(themeId);
    colorMap.length = 0;
    colorMap.push(...colors);
    scopeByColor.clear();
    for (const rule of toMonacoTheme(highlighter.getTheme(themeId)).rules) {
        const color = normalizeColor(rule.foreground);
        if (!color) continue;
        const key = `${color}|${rule.fontStyle ?? ''}`;
        if (!scopeByColor.has(key)) scopeByColor.set(key, rule.token);
    }
    monaco.editor.setTheme(themeId);
}

const MONACO_BASES: Record<string, monaco.editor.BuiltinTheme> = { 'vs-dark': 'vs-dark', vs: 'vs', 'hc-black': 'hc-black', 'hc-light': 'hc-light' };

/** Loads an extension theme's token colors into shiki and defines it in Monaco. */
async function defineSyntaxTheme(theme: ThemeDefinition): Promise<void> {
    const shiki = highlighter;
    const data = theme.tokenTheme;
    if (!shiki || !data || shiki.getLoadedThemes().includes(theme.syntax)) return;
    const registration: ThemeRegistration = {
        name: theme.syntax,
        type: theme.kind,
        colors: theme.colors,
        tokenColors: data.tokenColors ?? [],
        semanticHighlighting: data.semanticHighlighting,
    };
    await shiki.loadTheme(registration);
    monaco.editor.defineTheme(theme.syntax, toMonacoTheme(shiki.getTheme(theme.syntax), MONACO_BASES[theme.uiTheme], semanticRules(data.semanticTokenColors)));
}

let themeRequest = 0;

/**
 * Applies a color theme by its `workbench.colorTheme` name, covering workbench colors, syntax colors and the
 * Monaco theme. Extension themes load first, and only the newest request applies when several overlap.
 */
export async function applyColorTheme(name: string): Promise<void> {
    const request = ++themeRequest;
    try {
        await defineSyntaxTheme(await loadColorTheme(name));
    } catch (err) {
        notify.error(`Cannot load color theme '${name}': ${errorMessage(err)}`);
    }
    if (request === themeRequest) setSyntaxTheme(applyTheme(name).syntax);
}

/** Every `include` of another grammar's scope, like `source.js` or `text.html.basic#tags`. */
function externalScopes(grammar: unknown, out = new Set<string>()): Set<string> {
    if (Array.isArray(grammar)) {
        for (const item of grammar) externalScopes(item, out);
    } else if (grammar && typeof grammar === 'object') {
        for (const [key, value] of Object.entries(grammar)) {
            if (key === 'include' && typeof value === 'string' && !value.startsWith('#') && !value.startsWith('$')) out.add(value.split('#')[0]);
            else if (typeof value === 'object') externalScopes(value, out);
        }
    }
    return out;
}

/** Bundled grammar ids that may hold `scope`, like `js` for `source.js` and `html` for `text.html.basic`. */
function bundledCandidates(scope: string): BundledLanguage[] {
    const parts = scope.split('.').slice(1);
    const names: string[] = [];
    for (let length = parts.length; length > 0; length--) names.push(parts.slice(0, length).join('.'));
    names.push(...parts.slice(1).toReversed());
    return [...new Set(names)].filter((name): name is BundledLanguage => name in bundledLanguages);
}

async function loadBundledScope(shiki: Highlighter, scope: string): Promise<string | undefined> {
    for (const candidate of bundledCandidates(scope)) {
        const languages = (await bundledLanguages[candidate]()).default;
        const match = languages.find((language) => language.scopeName === scope);
        if (!match) continue;
        await shiki.loadLanguage(...languages);
        return match.name;
    }
    return undefined;
}

async function loadContributedScope(shiki: Highlighter, scope: string, stack: Set<string>): Promise<string | undefined> {
    const entry = grammarsByScope.get(scope);
    if (!entry) return undefined;
    const { languageId, registration } = entry;
    const json = await registration.load();
    const scopes = new Set(externalScopes(json));
    const bundled = new Set<BundledLanguage>();
    for (const language of Object.values(registration.embeddedLanguages ?? {})) {
        const contributed = grammarsByLanguage.get(language)?.scopeName;
        const id = contributed ? undefined : bundledGrammarId(language);
        if (contributed) scopes.add(contributed);
        else if (id) bundled.add(id);
    }
    for (const [other, { registration: injector }] of grammarsByScope) if (injector.injectTo?.includes(scope)) scopes.add(other);
    const next = new Set([...stack, scope]);
    const pending = [...scopes].filter((dependency) => !next.has(dependency)).map((dependency) => loadScope(shiki, dependency, next));
    await Promise.all([...pending, ...[...bundled].map((id) => shiki.loadLanguage(id).catch(() => undefined))]);
    const name = languageId ?? scope;
    const language: LanguageRegistration = {
        repository: {},
        patterns: [],
        ...json,
        name,
        scopeName: scope,
        injectTo: registration.injectTo,
        balancedBracketSelectors: registration.balancedBracketScopes,
        unbalancedBracketSelectors: registration.unbalancedBracketScopes,
    };
    await shiki.loadLanguage(language);
    return name;
}

/** Loads the grammar for a scope, a contributed one first and shiki's bundled one otherwise. */
function loadScope(shiki: Highlighter, scope: string, stack = new Set<string>()): Promise<string | undefined> {
    const existing = loadedScopes.get(scope);
    if (existing) return existing;
    const loading = (async () => (grammarsByScope.has(scope) ? loadContributedScope(shiki, scope, stack) : loadBundledScope(shiki, scope)))().catch((err: unknown) => {
        console.warn(`cannot load TextMate grammar ${scope}`, err);
        return undefined;
    });
    loadedScopes.set(scope, loading);
    return loading;
}

function bundledGrammarId(languageId: string): BundledLanguage | undefined {
    const grammar = SHIKI_IDS[languageId] === undefined ? languageId : SHIKI_IDS[languageId];
    return grammar && grammar in bundledLanguages ? (grammar as BundledLanguage) : undefined;
}

/** Loads the grammar of a language and returns the name shiki knows it by. */
async function languageGrammar(shiki: Highlighter, languageId: string): Promise<string | undefined> {
    const contributed = grammarsByLanguage.get(languageId);
    if (contributed) return loadScope(shiki, contributed.scopeName);
    const bundled = bundledGrammarId(languageId);
    if (!bundled) return undefined;
    await shiki.loadLanguage(bundled);
    return bundled;
}

/**
 * Registers a TextMate grammar. With a language id it highlights that language, without one it only
 * serves other grammars that include or receive injections from its scope. The disposer removes it, and
 * open documents of the language fall back to the bundled grammar, if any. A bundled grammar with the
 * same scope name stays shadowed until the window reloads, because the TextMate registry caches by scope.
 */
export function registerGrammar(languageId: string | undefined, registration: GrammarRegistration): Disposer {
    const entry = { languageId, registration };
    grammarsByScope.set(registration.scopeName, entry);
    loadedScopes.delete(registration.scopeName);
    if (languageId) {
        grammarsByLanguage.set(languageId, registration);
        rehighlight(languageId);
    }
    return () => {
        if (grammarsByScope.get(registration.scopeName) === entry) {
            grammarsByScope.delete(registration.scopeName);
            loadedScopes.delete(registration.scopeName);
        }
        if (languageId && grammarsByLanguage.get(languageId) === registration) {
            grammarsByLanguage.delete(languageId);
            rehighlight(languageId);
        }
    };
}

/** Drops the tokenizer of a language in use whose grammar changed, and installs the current one. */
function rehighlight(languageId: string) {
    if (!registered.delete(languageId)) return;
    tokenizers.get(languageId)?.dispose();
    tokenizers.delete(languageId);
    void ensureHighlighting(languageId);
}

function installTokenizer(languageId: string, shiki: Highlighter, grammarName: string) {
    const language = shiki.getLanguage(grammarName);
    tokenizers.get(languageId)?.dispose();
    const provider = monaco.languages.setTokensProvider(languageId, {
        getInitialState: () => new TokenizerState(INITIAL),
        tokenize(line, state) {
            const current = state as TokenizerState;
            if (line.length > 20_000) return { endState: current, tokens: [{ startIndex: 0, scopes: '' }] };
            const result = language.tokenizeLine2(line, current.stack, 500);
            const tokens: monaco.languages.IToken[] = [];
            for (let i = 0; i < result.tokens.length; i += 2) {
                const metadata = result.tokens[i + 1];
                const color = normalizeColor(colorMap[EncodedTokenMetadata.getForeground(metadata)]);
                const scope = color ? (scopeByColor.get(`${color}|${fontStyleBits(EncodedTokenMetadata.getFontStyle(metadata))}`) ?? '') : '';
                tokens.push({ startIndex: result.tokens[i], scopes: scope });
            }
            return { endState: new TokenizerState(result.ruleStack), tokens };
        },
    });
    tokenizers.set(languageId, provider);
}

/**
 * Replaces Monaco's tokenizer for `languageId` with the VS Code TextMate grammar. Languages without
 * a grammar keep Monaco's Monarch tokenizer.
 */
export function ensureHighlighting(languageId: string): Promise<void> {
    const existing = registered.get(languageId);
    if (existing) return existing;
    const shiki = highlighter;
    if (!shiki) return Promise.resolve();
    const loading: Promise<void> = languageGrammar(shiki, languageId)
        .then((name) => {
            // A grammar registered or removed meanwhile started a newer load, which installs its own tokenizer.
            if (name && registered.get(languageId) === loading) installTokenizer(languageId, shiki, name);
        })
        .catch((err: unknown) => console.warn(`no TextMate grammar for ${languageId}`, err));
    registered.set(languageId, loading);
    return loading;
}

/** Highlights a snippet to HTML for hovers, previews and commit diffs. Empty when no grammar exists. */
export async function highlightToHtml(code: string, languageId: string, themeId: string): Promise<string> {
    const shiki = highlighter;
    if (!shiki) return '';
    const name = await languageGrammar(shiki, languageId).catch(() => undefined);
    return name ? shiki.codeToHtml(code, { lang: name, theme: themeId }) : '';
}
