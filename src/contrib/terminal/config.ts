import type { ISearchDecorationOptions } from '@xterm/addon-search';
import type { ITerminalOptions, ITheme } from '@xterm/xterm';
import { appInfo } from '../../lib/platform';
import { setting } from '../../lib/settings';
import { currentTheme } from '../../theme/theme';

type AnsiKey = 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white';
type BrightKey = `bright${Capitalize<AnsiKey>}`;

const ANSI: [AnsiKey, BrightKey, string][] = [
    ['black', 'brightBlack', 'Black'],
    ['red', 'brightRed', 'Red'],
    ['green', 'brightGreen', 'Green'],
    ['yellow', 'brightYellow', 'Yellow'],
    ['blue', 'brightBlue', 'Blue'],
    ['magenta', 'brightMagenta', 'Magenta'],
    ['cyan', 'brightCyan', 'Cyan'],
    ['white', 'brightWhite', 'White'],
];

function cssColor(style: CSSStyleDeclaration, key: string): string | undefined {
    return style.getPropertyValue(`--vscode-${key.replaceAll('.', '-')}`).trim() || undefined;
}

/** Terminal colors from the `--vscode-terminal*` CSS variables of the current theme. */
export function xtermTheme(): ITheme {
    const style = getComputedStyle(document.documentElement);
    const background = cssColor(style, 'terminal.background') ?? cssColor(style, 'panel.background');
    const theme: ITheme = {
        background,
        foreground: cssColor(style, 'terminal.foreground'),
        cursor: cssColor(style, 'terminalCursor.foreground'),
        cursorAccent: cssColor(style, 'terminalCursor.background') ?? background,
        selectionBackground: cssColor(style, 'terminal.selectionBackground'),
        selectionInactiveBackground: cssColor(style, 'terminal.inactiveSelectionBackground'),
        scrollbarSliderBackground: cssColor(style, 'scrollbarSlider.background'),
        scrollbarSliderHoverBackground: cssColor(style, 'scrollbarSlider.hoverBackground'),
        scrollbarSliderActiveBackground: cssColor(style, 'scrollbarSlider.activeBackground'),
        overviewRulerBorder: cssColor(style, 'editorOverviewRuler.border'),
    };
    for (const [normal, bright, name] of ANSI) {
        theme[normal] = cssColor(style, `terminal.ansi${name}`);
        theme[bright] = cssColor(style, `terminal.ansiBright${name}`);
    }
    return theme;
}

function cursorStyle(): ITerminalOptions['cursorStyle'] {
    const style = setting<string>('terminal.integrated.cursorStyle');
    if (style === 'line') return 'bar';
    return style === 'underline' ? 'underline' : 'block';
}

/** A missing font would fall back to a proportional font, which breaks the cell grid. */
function withMonospaceFallback(family: string): string {
    return /\bmonospace\b/.test(family) ? family : `${family}, monospace`;
}

/** xterm options from the `terminal.integrated.*` settings. Reactive. */
export function terminalOptions(): ITerminalOptions {
    return {
        fontFamily: withMonospaceFallback(setting<string>('terminal.integrated.fontFamily') || setting<string>('editor.fontFamily')),
        fontSize: setting<number>('terminal.integrated.fontSize'),
        lineHeight: Math.max(1, setting<number>('terminal.integrated.lineHeight')),
        cursorStyle: cursorStyle(),
        cursorBlink: setting<boolean>('terminal.integrated.cursorBlinking'),
        scrollback: setting<number>('terminal.integrated.scrollback'),
        cursorInactiveStyle: 'outline',
        drawBoldTextInBrightColors: true,
        minimumContrastRatio: 4.5,
        macOptionClickForcesSelection: true,
        rightClickSelectsWord: appInfo().platform === 'macos',
        theme: xtermTheme(),
        // Command marks and find matches show here, also while the buffer fits without scrolling.
        overviewRuler: { width: 10, showTopBorder: true },
    };
}

/** Shell configured for this platform, or undefined to let the core pick the login shell. */
export function configuredShell(): string | undefined {
    const platform = appInfo().platform;
    const key = platform === 'macos' ? 'osx' : platform;
    return setting<string>(`terminal.integrated.defaultProfile.${key}`) || undefined;
}

/** Match highlight colors for the find widget. The search addon only takes #RRGGBB colors. */
export function searchDecorations(): ISearchDecorationOptions {
    const style = getComputedStyle(document.documentElement);
    const dark = currentTheme().kind === 'dark';
    const solid = (key: string, fallback: string) => {
        const value = cssColor(style, key);
        return value && /^#[\da-f]{6}$/i.test(value) ? value : fallback;
    };
    return {
        matchBackground: solid('terminal.findMatchHighlightBackground', dark ? '#623314' : '#F8C9AA'),
        activeMatchBackground: solid('terminal.findMatchBackground', dark ? '#515C6A' : '#A8AC94'),
        activeMatchBorder: solid('terminal.findMatchBorder', dark ? '#74879F' : '#A8AC94'),
        matchOverviewRuler: solid('editorOverviewRuler.findMatchForeground', '#D18616'),
        activeMatchColorOverviewRuler: solid('editorOverviewRuler.findMatchForeground', '#D18616'),
    };
}
