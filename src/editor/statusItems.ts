import { activeCodeEditor } from './editors';
import { cursorInfo } from './contributions';
import { languageName } from './languages';
import { executeCommand } from '../lib/commands';
import { notificationHistory } from '../workbench/notifications';
import { showQuickPick } from '../workbench/quickinput';
import { registerStatusItem } from '../workbench/statusbar';

async function pickIndentation() {
    const editor = activeCodeEditor();
    const model = editor?.getModel();
    if (!editor || !model) return;
    const choice = await showQuickPick({
        placeholder: 'Select Action',
        items: [
            { label: 'Indent Using Spaces', id: 'spaces' },
            { label: 'Indent Using Tabs', id: 'tabs' },
            { label: 'Change Tab Display Size', id: 'size' },
            { label: 'Convert Indentation to Spaces', id: 'toSpaces' },
            { label: 'Convert Indentation to Tabs', id: 'toTabs' },
            { label: 'Detect Indentation from Content', id: 'detect' },
        ],
    });
    if (!choice) return;
    if (choice.id === 'detect') {
        model.detectIndentation(model.getOptions().insertSpaces, model.getOptions().tabSize);
        return;
    }
    if (choice.id === 'toSpaces' || choice.id === 'toTabs') {
        editor.trigger('statusbar', choice.id === 'toSpaces' ? 'editor.action.indentationToSpaces' : 'editor.action.indentationToTabs', null);
        return;
    }
    const size = await showQuickPick({ placeholder: 'Select Tab Size', items: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ label: String(n), n })), activeIndex: model.getOptions().tabSize - 1 });
    if (!size) return;
    model.updateOptions({ tabSize: size.n, indentSize: size.n, ...(choice.id === 'size' ? {} : { insertSpaces: choice.id === 'spaces' }) });
}

async function pickEol() {
    const model = activeCodeEditor()?.getModel();
    if (!model) return;
    const choice = await showQuickPick({ placeholder: 'Select End of Line Sequence', items: [{ label: 'LF' }, { label: 'CRLF' }] });
    if (choice) model.pushEOL(choice.label === 'LF' ? 0 : 1);
}

export function registerEditorStatusItems(): void {
    registerStatusItem({
        id: 'editor.selection',
        alignment: 'right',
        priority: 100,
        text: () => {
            const info = cursorInfo();
            if (!info || !activeCodeEditor()) return '';
            const selection = info.selections > 1 ? ` (${info.selections} selections)` : info.selectedChars > 0 ? ` (${info.selectedChars} selected)` : '';
            return `Ln ${info.line}, Col ${info.column}${selection}`;
        },
        tooltip: () => 'Go to Line/Column',
        command: 'workbench.action.gotoLine',
    });
    registerStatusItem({
        id: 'editor.indentation',
        alignment: 'right',
        priority: 99,
        text: () => {
            const info = cursorInfo();
            return info && activeCodeEditor() ? `${info.insertSpaces ? 'Spaces' : 'Tab Size'}: ${info.tabSize}` : '';
        },
        tooltip: () => 'Select Indentation',
        command: pickIndentation,
    });
    registerStatusItem({
        id: 'editor.encoding',
        alignment: 'right',
        priority: 98,
        text: () => (cursorInfo() && activeCodeEditor() ? (cursorInfo()?.encoding ?? 'utf-8').toUpperCase() : ''),
        tooltip: () => 'Encoding',
    });
    registerStatusItem({
        id: 'editor.eol',
        alignment: 'right',
        priority: 97,
        text: () => (cursorInfo() && activeCodeEditor() ? (cursorInfo()?.eol ?? 'LF') : ''),
        tooltip: () => 'Select End of Line Sequence',
        command: pickEol,
    });
    registerStatusItem({
        id: 'editor.language',
        alignment: 'right',
        priority: 96,
        text: () => {
            const info = cursorInfo();
            return info && activeCodeEditor() ? languageName(info.languageId) : '';
        },
        tooltip: () => 'Select Language Mode',
        command: 'workbench.action.editor.changeLanguageMode',
    });
    registerStatusItem({
        id: 'notifications',
        alignment: 'right',
        priority: -100,
        text: () => (notificationHistory().length > 0 ? '$(bell-dot)' : '$(bell)'),
        tooltip: () => `${notificationHistory().length} notifications`,
        command: () => void executeCommand('notifications.showList'),
    });
}
