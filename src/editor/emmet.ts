import { emmetCSS, emmetHTML, emmetJSX } from 'emmet-monaco-es';
import * as monaco from 'monaco-editor';
import { bus } from '../lib/bus';
import { setting } from '../lib/settings';

const MARKUP = ['html', 'php', 'vue', 'xml', 'handlebars', 'twig', 'svelte', 'astro', 'templ', 'blade', 'erb'];
const STYLESHEETS = ['css', 'scss', 'sass', 'less'];
const JSX = ['javascriptreact', 'typescriptreact'];

let disposers: (() => void)[] = [];

/** Languages per Emmet syntax, extended by `emmet.includeLanguages` like `{"templ": "html"}`. */
function languages(): Record<'html' | 'css' | 'jsx', string[]> {
    const groups = { html: [...MARKUP], css: [...STYLESHEETS], jsx: [...JSX] };
    for (const [language, syntax] of Object.entries(setting<Record<string, string>>('emmet.includeLanguages') ?? {})) {
        const group = syntax === 'css' || syntax === 'scss' || syntax === 'less' ? groups.css : syntax.endsWith('react') || syntax === 'jsx' ? groups.jsx : groups.html;
        if (!group.includes(language)) group.push(language);
    }
    return groups;
}

function apply() {
    for (const dispose of disposers) dispose();
    disposers = [];
    if (setting<string>('emmet.showExpandedAbbreviation') === 'never') return;
    const options = { tokenizer: 'standard' as const };
    const groups = languages();
    disposers = [emmetHTML(monaco, groups.html, options), emmetCSS(monaco, groups.css, options), emmetJSX(monaco, groups.jsx, options)];
}

/** Emmet abbreviations in the suggest widget for markup, stylesheets and JSX, like VS Code's built-in Emmet. */
export function installEmmet(): void {
    apply();
    bus.configChanged.on(apply);
}
