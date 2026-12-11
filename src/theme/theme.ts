import { createSignal } from 'solid-js';
import type { Disposer } from '../lib/emitter';
import darkVs from './vscode/dark_vs.json';
import lightVs from './vscode/light_vs.json';

export type ThemeKind = 'dark' | 'light';

/** VS Code color registry defaults for the colors the workbench uses, as [dark, light]. */
const REGISTRY: Record<string, [string, string]> = {
    foreground: ['#CCCCCC', '#616161'],
    descriptionForeground: ['#CCCCCCB3', '#717171'],
    errorForeground: ['#F48771', '#A1260D'],
    focusBorder: ['#007FD4', '#0090F1'],
    'widget.shadow': ['#0000005C', '#00000029'],
    'icon.foreground': ['#C5C5C5', '#424242'],
    'titleBar.activeBackground': ['#3C3C3C', '#DDDDDD'],
    'titleBar.activeForeground': ['#CCCCCC', '#333333'],
    'titleBar.inactiveBackground': ['#3C3C3C99', '#DDDDDD99'],
    'titleBar.inactiveForeground': ['#CCCCCC99', '#33333399'],
    'activityBar.background': ['#333333', '#2C2C2C'],
    'activityBar.foreground': ['#FFFFFF', '#FFFFFF'],
    'activityBar.inactiveForeground': ['#FFFFFF66', '#FFFFFF66'],
    'activityBarBadge.background': ['#007ACC', '#007ACC'],
    'activityBarBadge.foreground': ['#FFFFFF', '#FFFFFF'],
    'activityBarTop.foreground': ['#E7E7E7', '#424242'],
    'activityBarTop.inactiveForeground': ['#E7E7E799', '#424242BF'],
    'activityBarTop.activeBorder': ['#E7E7E7', '#424242'],
    'sideBar.background': ['#252526', '#F3F3F3'],
    'sideBar.foreground': ['#CCCCCC', '#616161'],
    'sideBarTitle.foreground': ['#BBBBBB', '#6F6F6F'],
    'sideBarSectionHeader.background': ['#00000000', '#00000000'],
    'sideBarSectionHeader.border': ['#CCCCCC33', '#61616133'],
    'editor.background': ['#1E1E1E', '#FFFFFF'],
    'editor.foreground': ['#D4D4D4', '#000000'],
    'editorGroupHeader.tabsBackground': ['#252526', '#F3F3F3'],
    'editorGroup.border': ['#444444', '#E7E7E7'],
    'editorGroup.dropBackground': ['#53595D80', '#2677CB2D'],
    'tab.activeBackground': ['#1E1E1E', '#FFFFFF'],
    'tab.inactiveBackground': ['#2D2D2D', '#ECECEC'],
    'tab.activeForeground': ['#FFFFFF', '#333333'],
    'tab.inactiveForeground': ['#FFFFFF80', '#33333380'],
    'tab.border': ['#252526', '#F3F3F3'],
    'tab.hoverBackground': ['#2D2D2D', '#ECECEC'],
    'panel.background': ['#1E1E1E', '#FFFFFF'],
    'panel.border': ['#80808059', '#80808059'],
    'panelTitle.activeForeground': ['#E7E7E7', '#424242'],
    'panelTitle.inactiveForeground': ['#E7E7E799', '#424242BF'],
    'panelTitle.activeBorder': ['#E7E7E7', '#424242'],
    'statusBar.background': ['#007ACC', '#007ACC'],
    'statusBar.foreground': ['#FFFFFF', '#FFFFFF'],
    'statusBar.noFolderBackground': ['#68217A', '#68217A'],
    'statusBarItem.hoverBackground': ['#FFFFFF1F', '#FFFFFF1F'],
    'statusBarItem.errorBackground': ['#C72E0F', '#C72E0F'],
    'statusBarItem.warningBackground': ['#7A6400', '#7A6400'],
    'list.activeSelectionBackground': ['#04395E', '#0060C0'],
    'list.activeSelectionForeground': ['#FFFFFF', '#FFFFFF'],
    'list.inactiveSelectionBackground': ['#37373D', '#E4E6F1'],
    'list.hoverBackground': ['#2A2D2E', '#E8E8E8'],
    'list.highlightForeground': ['#2AAAFF', '#0066BF'],
    'list.errorForeground': ['#F88070', '#B01011'],
    'list.warningForeground': ['#CCA700', '#855F00'],
    'list.dropBackground': ['#383B3D', '#D6EBFF'],
    'tree.indentGuidesStroke': ['#585858', '#A9A9A9'],
    'input.background': ['#3C3C3C', '#FFFFFF'],
    'input.foreground': ['#CCCCCC', '#616161'],
    'input.border': ['#00000000', '#CECECE'],
    'input.placeholderForeground': ['#A6A6A6', '#767676'],
    'inputOption.activeBorder': ['#007ACC', '#007ACC'],
    'inputOption.activeBackground': ['#007FD466', '#0090F133'],
    'inputOption.activeForeground': ['#FFFFFF', '#000000'],
    'editor.findMatchHighlightBackground': ['#EA5C0055', '#EA5C0055'],
    'inputValidation.errorBorder': ['#BE1100', '#BE1100'],
    'inputValidation.errorBackground': ['#5A1D1D', '#F2DEDE'],
    'button.background': ['#0E639C', '#007ACC'],
    'button.foreground': ['#FFFFFF', '#FFFFFF'],
    'button.hoverBackground': ['#1177BB', '#0062A3'],
    'button.secondaryBackground': ['#3A3D41', '#5F6A79'],
    'button.secondaryForeground': ['#FFFFFF', '#FFFFFF'],
    'button.secondaryHoverBackground': ['#45494E', '#4C5561'],
    'badge.background': ['#4D4D4D', '#C4C4C4'],
    'badge.foreground': ['#FFFFFF', '#333333'],
    'scrollbarSlider.background': ['#79797966', '#64646466'],
    'scrollbarSlider.hoverBackground': ['#646464B3', '#646464B3'],
    'scrollbarSlider.activeBackground': ['#BFBFBF66', '#00000099'],
    'editorWidget.background': ['#252526', '#F3F3F3'],
    'editorWidget.border': ['#454545', '#C8C8C8'],
    'quickInput.background': ['#252526', '#F3F3F3'],
    'quickInputList.focusBackground': ['#04395E', '#0060C0'],
    'pickerGroup.foreground': ['#3794FF', '#0066BF'],
    'pickerGroup.border': ['#3F3F46', '#CCCEDB'],
    'menu.background': ['#252526', '#FFFFFF'],
    'menu.foreground': ['#CCCCCC', '#616161'],
    'menu.selectionBackground': ['#0078D4', '#0060C0'],
    'menu.selectionForeground': ['#FFFFFF', '#FFFFFF'],
    'menu.separatorBackground': ['#454545', '#D4D4D4'],
    'menu.border': ['#454545', '#D4D4D4'],
    'textLink.foreground': ['#3794FF', '#006AB1'],
    'textLink.activeForeground': ['#3794FF', '#006AB1'],
    'textCodeBlock.background': ['#0A0A0A66', '#DCDCDC66'],
    'textPreformat.foreground': ['#D7BA7D', '#A31515'],
    'textBlockQuote.background': ['#222222', '#F2F2F2'],
    'textBlockQuote.border': ['#007ACC80', '#0063A5C0'],
    'progressBar.background': ['#0E70C0', '#0E70C0'],
    'toolbar.hoverBackground': ['#5A5D5E50', '#B8B8B850'],
    'checkbox.background': ['#3C3C3C', '#FFFFFF'],
    'checkbox.border': ['#6B6B6B', '#919191'],
    'dropdown.background': ['#3C3C3C', '#FFFFFF'],
    'dropdown.border': ['#3C3C3C', '#CECECE'],
    'gitDecoration.addedResourceForeground': ['#81B88B', '#587C0C'],
    'gitDecoration.modifiedResourceForeground': ['#E2C08D', '#895503'],
    'gitDecoration.deletedResourceForeground': ['#C74E39', '#AD0707'],
    'gitDecoration.renamedResourceForeground': ['#73C991', '#007100'],
    'gitDecoration.untrackedResourceForeground': ['#73C991', '#007100'],
    'gitDecoration.ignoredResourceForeground': ['#8C8C8C', '#8E8E90'],
    'gitDecoration.conflictingResourceForeground': ['#E4676B', '#AD0707'],
    'gitDecoration.submoduleResourceForeground': ['#8DB9E2', '#1258A7'],
    'editorGutter.modifiedBackground': ['#1B81A8', '#2090D3'],
    'editorGutter.addedBackground': ['#487E02', '#48985D'],
    'editorGutter.deletedBackground': ['#F14C4C', '#E51400'],
    'editorError.foreground': ['#F14C4C', '#E51400'],
    'editorWarning.foreground': ['#CCA700', '#BF8803'],
    'editorInfo.foreground': ['#3794FF', '#1A85FF'],
    'editorLineNumber.foreground': ['#858585', '#237893'],
    'diffEditor.insertedTextBackground': ['#9CCC2C33', '#9CCC2C40'],
    'diffEditor.removedTextBackground': ['#FF000033', '#FF000033'],
    'breadcrumb.foreground': ['#CCCCCCCC', '#616161CC'],
    'breadcrumb.focusForeground': ['#E0E0E0', '#4E4E4E'],
    'keybindingLabel.background': ['#8080802B', '#DDDDDD66'],
    'keybindingLabel.foreground': ['#CCCCCC', '#555555'],
    'keybindingLabel.border': ['#33333399', '#CCCCCC66'],
    'keybindingLabel.bottomBorder': ['#44444499', '#BBBBBB66'],
    'notifications.background': ['#252526', '#F3F3F3'],
    'notifications.border': ['#303031', '#E8E8E8'],
    'charts.foreground': ['#CCCCCC', '#616161'],
    'charts.lines': ['#CCCCCC80', '#61616180'],
    'charts.red': ['#F14C4C', '#E51400'],
    'charts.blue': ['#3794FF', '#1A85FF'],
    'charts.yellow': ['#CCA700', '#BF8803'],
    'charts.orange': ['#D18616', '#D18616'],
    'charts.green': ['#89D185', '#388A34'],
    'charts.purple': ['#B180D7', '#652D90'],
    'terminal.foreground': ['#CCCCCC', '#333333'],
    'terminal.ansiBlack': ['#000000', '#000000'],
    'terminal.ansiRed': ['#CD3131', '#CD3131'],
    'terminal.ansiGreen': ['#0DBC79', '#00BC00'],
    'terminal.ansiYellow': ['#E5E510', '#949800'],
    'terminal.ansiBlue': ['#2472C8', '#0451A5'],
    'terminal.ansiMagenta': ['#BC3FBC', '#BC05BC'],
    'terminal.ansiCyan': ['#11A8CD', '#0598BC'],
    'terminal.ansiWhite': ['#E5E5E5', '#555555'],
    'terminal.ansiBrightBlack': ['#666666', '#666666'],
    'terminal.ansiBrightRed': ['#F14C4C', '#CD3131'],
    'terminal.ansiBrightGreen': ['#23D18B', '#14CE14'],
    'terminal.ansiBrightYellow': ['#F5F543', '#B5BA00'],
    'terminal.ansiBrightBlue': ['#3B8EEA', '#0451A5'],
    'terminal.ansiBrightMagenta': ['#D670D6', '#BC05BC'],
    'terminal.ansiBrightCyan': ['#29B8DB', '#0598BC'],
    'terminal.ansiBrightWhite': ['#E5E5E5', '#A5A5A5'],
    'terminalCursor.foreground': ['#FFFFFF', '#000000'],
    'terminal.selectionBackground': ['#264F78', '#ADD6FF'],
    'terminalCommandDecoration.successBackground': ['#2EA043', '#48985D'],
    'terminalCommandDecoration.errorBackground': ['#F14C4C', '#E51400'],
    'editorOverviewRuler.border': ['#7F7F7F4D', '#7F7F7F4D'],
};

/** One `tokenColors` rule of a TextMate theme. */
export interface TokenColorRule {
    name?: string;
    scope?: string | string[];
    settings: { foreground?: string; background?: string; fontStyle?: string };
}

export type SemanticTokenStyle = string | { foreground?: string; fontStyle?: string; bold?: boolean; italic?: boolean; underline?: boolean; strikethrough?: boolean };

/** A VS Code color theme file after its `include` chain is resolved. */
export interface ColorThemeData {
    colors?: Record<string, string>;
    tokenColors?: TokenColorRule[];
    semanticHighlighting?: boolean;
    semanticTokenColors?: Record<string, SemanticTokenStyle>;
}

export interface ThemeDefinition {
    kind: ThemeKind;
    /** VS Code base theme, `vs`, `vs-dark`, `hc-black` or `hc-light`. */
    uiTheme: string;
    /** Shiki theme id used for syntax highlighting. */
    syntax: string;
    colors: Record<string, string>;
    /** Token colors of an extension theme, loaded into shiki under `syntax`. */
    tokenTheme?: ColorThemeData;
}

/** A theme from an extension's `contributes.themes`. */
export interface ColorThemeContribution {
    label: string;
    uiTheme: string;
    extensionId: string;
    load: () => Promise<ColorThemeData>;
}

function build(kind: ThemeKind, ...layers: { colors?: Record<string, string> | null }[]): ThemeDefinition {
    const index = kind === 'dark' ? 0 : 1;
    const colors: Record<string, string> = {};
    for (const [key, values] of Object.entries(REGISTRY)) colors[key] = values[index];
    for (const layer of layers) {
        for (const [key, value] of Object.entries(layer.colors ?? {})) if (typeof value === 'string' && key !== '__proto__') colors[key] = value;
    }
    return { kind, uiTheme: kind === 'dark' ? 'vs-dark' : 'vs', syntax: kind === 'dark' ? 'dark-plus' : 'light-plus', colors };
}

const BUILTIN_THEMES: Record<string, ThemeDefinition> = {
    'Dark+': build('dark', darkVs),
    'Light+': build('light', lightVs),
};

const loadedThemes = new Map<string, ThemeDefinition>(Object.entries(BUILTIN_THEMES));
const [contributedThemes, setContributedThemes] = createSignal<ColorThemeContribution[]>([]);
const [current, setCurrent] = createSignal<ThemeDefinition>(BUILTIN_THEMES['Dark+']);
export { current as currentTheme };

function kindOf(uiTheme: string): ThemeKind {
    return uiTheme === 'vs' || uiTheme === 'hc-light' ? 'light' : 'dark';
}

/** Makes an extension theme selectable by its label. The disposer removes it from the list again. */
export function registerColorTheme(theme: ColorThemeContribution): Disposer {
    setContributedThemes([...contributedThemes().filter((t) => t.label !== theme.label), theme]);
    loadedThemes.delete(theme.label);
    return () => {
        if (!contributedThemes().includes(theme)) return;
        setContributedThemes(contributedThemes().filter((t) => t !== theme));
        loadedThemes.delete(theme.label);
    };
}

/** Names of every color theme, built-in first. Reactive. */
export function colorThemes(): { name: string; kind: ThemeKind; extensionId?: string }[] {
    const builtins = Object.entries(BUILTIN_THEMES).map(([name, theme]) => ({ name, kind: theme.kind }));
    return [...builtins, ...contributedThemes().map((t) => ({ name: t.label, kind: kindOf(t.uiTheme), extensionId: t.extensionId }))];
}

/** Resolves a theme by name, loading an extension theme's file the first time. Unknown names give Dark+. */
export async function loadColorTheme(name: string): Promise<ThemeDefinition> {
    const loaded = loadedThemes.get(name);
    if (loaded) return loaded;
    const contribution = contributedThemes().find((t) => t.label === name);
    if (!contribution) return BUILTIN_THEMES['Dark+'];
    const data = await contribution.load();
    const kind = kindOf(contribution.uiTheme);
    // Monaco accepts only letters, digits and dashes in theme names.
    const syntax = `ext-${contribution.extensionId}-${name}`.replaceAll(/[^a-z0-9-]+/gi, '-');
    const theme: ThemeDefinition = { ...build(kind, data), uiTheme: contribution.uiTheme, syntax, tokenTheme: data };
    loadedThemes.set(name, theme);
    return theme;
}

export function themeColor(key: string): string {
    return current().colors[key] ?? '';
}

let publishedKeys: string[] = [];

/**
 * Publishes every theme color as a `--vscode-<key>` CSS variable, like VS Code does for webviews. A theme
 * that has not loaded yet falls back to the built-in theme of its kind.
 */
export function applyTheme(name: string): ThemeDefinition {
    const contribution = contributedThemes().find((t) => t.label === name);
    const fallback = contribution && kindOf(contribution.uiTheme) === 'light' ? 'Light+' : 'Dark+';
    const theme = loadedThemes.get(name) ?? BUILTIN_THEMES[fallback];
    const style = document.documentElement.style;
    for (const key of publishedKeys) if (!(key in theme.colors)) style.removeProperty(`--vscode-${key.replaceAll('.', '-')}`);
    for (const [key, value] of Object.entries(theme.colors)) style.setProperty(`--vscode-${key.replaceAll('.', '-')}`, value);
    publishedKeys = Object.keys(theme.colors);
    document.body.classList.toggle('vs-dark', theme.kind === 'dark');
    document.body.classList.toggle('vs', theme.kind === 'light');
    document.body.classList.toggle('hc-black', theme.uiTheme === 'hc-black');
    document.body.classList.toggle('hc-light', theme.uiTheme === 'hc-light');
    document.documentElement.style.colorScheme = theme.kind;
    setCurrent(theme);
    return theme;
}
