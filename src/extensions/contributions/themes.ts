import { applyColorTheme } from '../../editor/highlight';
import { type Disposer, DisposerBag } from '../../lib/emitter';
import { setting } from '../../lib/settings';
import { registerSettings, SETTINGS } from '../../lib/settings-schema';
import { type ColorThemeData, colorThemes, registerColorTheme, type SemanticTokenStyle, type TokenColorRule } from '../../theme/theme';
import type { ExtensionDescription } from '../registry';
import { isRecord } from './parse';
import { extensionFile, readStructuredFile } from './resources';

/** Global settings of a `.tmTheme` file, the first rule without a scope, mapped onto workbench colors. */
const TMTHEME_COLORS: Record<string, string> = {
    background: 'editor.background',
    foreground: 'editor.foreground',
    caret: 'editorCursor.foreground',
    lineHighlight: 'editor.lineHighlightBackground',
    selection: 'editor.selectionBackground',
    invisibles: 'editorWhitespace.foreground',
};

function siblingPath(file: string, relative: string): string {
    return `${file.slice(0, file.lastIndexOf('/'))}/${relative}`;
}

function tokenRules(value: unknown): TokenColorRule[] {
    if (!Array.isArray(value)) return [];
    return value.filter((rule): rule is TokenColorRule => isRecord(rule) && isRecord(rule.settings));
}

function stringColors(value: unknown): Record<string, string> {
    if (!isRecord(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/** Splits a `.tmTheme` settings list into token rules and the workbench colors of its global entry. */
function fromTmTheme(settings: unknown): ColorThemeData {
    const rules = tokenRules(settings);
    const global = rules.find((rule) => rule.scope === undefined);
    const colors: Record<string, string> = {};
    for (const [key, value] of Object.entries(global?.settings ?? {})) {
        const target = TMTHEME_COLORS[key];
        if (target && typeof value === 'string') colors[target] = value;
    }
    return { colors, tokenColors: rules.filter((rule) => rule !== global) };
}

async function loadTokenColors(extension: ExtensionDescription, path: string): Promise<ColorThemeData> {
    const json = await readStructuredFile(extension, path);
    if (Array.isArray(json)) return { tokenColors: tokenRules(json) };
    return isRecord(json) ? fromTmTheme(json.settings ?? json.tokenColors) : {};
}

/** Reads a color theme file and the themes it includes, the included one underneath. */
async function loadThemeFile(extension: ExtensionDescription, path: string, depth = 0): Promise<ColorThemeData> {
    if (depth > 8) throw new Error(`theme includes nest too deep at ${path}`);
    const json = await readStructuredFile(extension, path);
    if (!isRecord(json)) throw new Error(`${path} is not a color theme`);
    if (Array.isArray(json.settings)) return fromTmTheme(json.settings);
    const parent = typeof json.include === 'string' ? await loadThemeFile(extension, siblingPath(path, json.include), depth + 1) : {};
    const own = typeof json.tokenColors === 'string' ? await loadTokenColors(extension, siblingPath(path, json.tokenColors)) : { tokenColors: tokenRules(json.tokenColors) };
    const semantic = isRecord(json.semanticTokenColors) ? (json.semanticTokenColors as Record<string, SemanticTokenStyle>) : {};
    return {
        colors: { ...parent.colors, ...own.colors, ...stringColors(json.colors) },
        tokenColors: [...(parent.tokenColors ?? []), ...(own.tokenColors ?? [])],
        semanticHighlighting: typeof json.semanticHighlighting === 'boolean' ? json.semanticHighlighting : parent.semanticHighlighting,
        semanticTokenColors: { ...parent.semanticTokenColors, ...semantic },
    };
}

let disposeThemeChoices: Disposer | undefined;

/** Replaces the list of themes the setting offers, so registrations do not pile up as themes come and go. */
function updateThemeChoices() {
    disposeThemeChoices?.();
    disposeThemeChoices = registerSettings({ 'workbench.colorTheme': { ...SETTINGS['workbench.colorTheme'], enum: colorThemes().map((theme) => theme.name) } });
}

/**
 * `contributes.themes`. Each theme becomes selectable as `workbench.colorTheme` by its label. When the
 * active theme goes away with its extension, the window falls back to the default theme like VS Code.
 */
export function applyThemes(extension: ExtensionDescription, value: unknown): Disposer | undefined {
    if (!Array.isArray(value)) return undefined;
    const bag = new DisposerBag();
    const labels: string[] = [];
    for (const entry of value) {
        if (!isRecord(entry) || typeof entry.path !== 'string') continue;
        const label = typeof entry.label === 'string' ? entry.label : typeof entry.id === 'string' ? entry.id : undefined;
        if (!label) continue;
        const path = extensionFile(extension, entry.path);
        bag.add(registerColorTheme({ label, uiTheme: typeof entry.uiTheme === 'string' ? entry.uiTheme : 'vs-dark', extensionId: extension.id, load: () => loadThemeFile(extension, path) }));
        labels.push(label);
        if (setting<string>('workbench.colorTheme') === label) void applyColorTheme(label);
    }
    updateThemeChoices();
    return () => {
        bag.dispose();
        updateThemeChoices();
        const active = setting<string>('workbench.colorTheme');
        if (labels.includes(active)) void applyColorTheme(active);
    };
}
