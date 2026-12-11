import * as monaco from 'monaco-editor';
import type { BlameCommit } from '@ext/git/src/api';
import { executeCommand } from '@/lib/commands';
import type { Disposer } from '@/lib/emitter';
import { formatDate, fromNow } from '@/lib/format';
import { type FileRef, openCommitFileDiff, shortSha } from './shared';

export interface BlameHoverData {
    ref: FileRef;
    commit: BlameCommit;
    you: boolean;
    /** Resolves the full commit message. */
    message: () => Promise<string>;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function codicon(name: string): HTMLElement {
    return element('i', `codicon codicon-${name}`);
}

function link(icon: string, label: string, run: () => unknown): HTMLElement {
    const anchor = element('a', 'gitlens-blame-hover-link');
    anchor.href = '#';
    anchor.append(codicon(icon), ` ${label}`);
    anchor.addEventListener('click', (event) => {
        event.preventDefault();
        void run();
    });
    return anchor;
}

/** The hover content, built from DOM nodes so commit text is never parsed as markup. */
function renderHover(node: HTMLElement, data: BlameHoverData): void {
    const { ref, commit, you } = data;
    node.replaceChildren();
    if (commit.uncommitted) {
        node.append(element('div', 'gitlens-blame-hover-header', 'You, Uncommitted changes'));
        return;
    }
    const header = element('div', 'gitlens-blame-hover-header');
    header.append(codicon('account'), ' ', element('strong', '', you ? `${commit.author} (You)` : commit.author), ` <${commit.email}>, ${fromNow(commit.time)} (${formatDate(commit.time)})`);
    const message = element('div', 'gitlens-blame-hover-message', commit.summary);
    void data.message().then((text) => {
        if (text) message.textContent = text;
    });
    const footer = element('div', 'gitlens-blame-hover-footer');
    footer.append(
        codicon('git-commit'),
        element('code', '', shortSha(commit.hash)),
        link('git-commit', 'Open Commit', () => executeCommand('git.showCommit', ref.repo.root, commit.hash)),
        link('diff', 'Open Changes', () => openCommitFileDiff(ref.repo.root, commit.hash, ref.rel, ref.rel, ref.path)),
        link('history', 'File History', () => executeCommand('git.fileHistory', ref.path)),
    );
    node.append(header, message, footer);
}

/**
 * The blame hover of the inline blame label. It shows only while the mouse is over the label or
 * the hover itself, never over the line's own text.
 */
export function blameHoverController(editor: monaco.editor.ICodeEditor, current: () => { line: number; data: BlameHoverData } | undefined): Disposer {
    const node = element('div', 'gitlens-blame-hover');
    let position: monaco.IPosition | undefined;
    let shownFor: BlameHoverData | undefined;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const widget: monaco.editor.IContentWidget = {
        allowEditorOverflow: true,
        getId: () => 'gitlens.blameHover',
        getDomNode: () => node,
        getPosition: () => (position ? { position, preference: [monaco.editor.ContentWidgetPositionPreference.ABOVE, monaco.editor.ContentWidgetPositionPreference.BELOW] } : null),
    };
    editor.addContentWidget(widget);
    const hide = () => {
        clearTimeout(hideTimer);
        if (!position) return;
        position = undefined;
        shownFor = undefined;
        editor.layoutContentWidget(widget);
    };
    const scheduleHide = () => {
        clearTimeout(hideTimer);
        if (position) hideTimer = setTimeout(hide, 300);
    };
    const show = (line: number, column: number, data: BlameHoverData) => {
        clearTimeout(hideTimer);
        if (shownFor !== data) renderHover(node, data);
        shownFor = data;
        position = { lineNumber: line, column };
        editor.layoutContentWidget(widget);
    };
    node.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    node.addEventListener('mouseleave', scheduleHide);
    const subscriptions = [
        editor.onMouseMove((e) => {
            const target = e.target;
            if (target.type === monaco.editor.MouseTargetType.CONTENT_WIDGET && target.detail === widget.getId()) return clearTimeout(hideTimer);
            const shown = current();
            const overLabel = target.element?.closest('.gitlens-inline-blame') && target.position?.lineNumber === shown?.line;
            if (shown && overLabel) show(shown.line, target.position?.column ?? 1, shown.data);
            else scheduleHide();
        }),
        editor.onMouseLeave(scheduleHide),
        editor.onDidChangeModel(hide),
        editor.onDidChangeCursorPosition(hide),
    ];
    return () => {
        clearTimeout(hideTimer);
        for (const s of subscriptions) s.dispose();
        editor.removeContentWidget(widget);
    };
}
