'use strict';
(() => {
    const config = JSON.parse(document.currentScript.dataset.config);
    const host = window.parent;
    const outbox = [];
    const inbox = [];
    const kinds = ['vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light'];
    let port;
    let loaded = false;
    let theme = config.theme;
    let themeVars = [];
    let state = config.state;
    let acquired = false;

    function send(message) {
        if (port) port.postMessage(message);
        else outbox.push(message);
    }

    function deliver(data) {
        window.dispatchEvent(new MessageEvent('message', { data }));
    }

    function applyBodyTheme() {
        const body = document.body;
        if (!body) return;
        body.classList.remove(...kinds);
        body.classList.add(theme.kind);
        if (theme.kind === 'vscode-high-contrast-light') body.classList.add('vscode-high-contrast');
        body.dataset.vscodeThemeKind = theme.kind;
        body.dataset.vscodeThemeName = theme.name;
        body.dataset.vscodeThemeId = theme.name;
    }

    function applyTheme(next) {
        theme = next;
        const style = document.documentElement.style;
        for (const name of themeVars) if (!(name in theme.vars)) style.removeProperty(name);
        for (const [name, value] of Object.entries(theme.vars)) style.setProperty(name, value);
        themeVars = Object.keys(theme.vars);
        style.colorScheme = theme.kind === 'vscode-light' || theme.kind === 'vscode-high-contrast-light' ? 'light' : 'dark';
        applyBodyTheme();
    }

    function onHostMessage(event) {
        const message = event.data;
        if (message.type === 'message') {
            if (loaded) deliver(message.data);
            else inbox.push(message.data);
        } else if (message.type === 'theme') {
            applyTheme(message.theme);
        } else if (message.type === 'focus') {
            window.focus();
            if (!document.activeElement || document.activeElement === document.body) document.body?.focus();
        }
    }

    function onKeydown(event) {
        if (event.defaultPrevented || event.isComposing) return;
        const mod = config.isMac ? event.metaKey : event.ctrlKey;
        const functionKey = /^F\d{1,2}$/.test(event.key);
        if (!mod && !functionKey && !(config.isMac && event.ctrlKey && !event.target.isContentEditable && !/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName))) return;
        if (mod && !event.altKey && ['a', 'c', 'v', 'x', 'z', 'y'].includes(event.key.toLowerCase())) return;
        event.preventDefault();
        const { key, code, metaKey, ctrlKey, shiftKey, altKey, repeat } = event;
        send({ type: 'keydown', init: { key, code, metaKey, ctrlKey, shiftKey, altKey, repeat } });
    }

    function onClick(event) {
        if (event.defaultPrevented || event.button > 1) return;
        const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
        if (!link) return;
        const href = link.getAttribute('href');
        if (!href || href.startsWith('#') || link.href.startsWith(`${location.href.split('#')[0]}#`)) return;
        event.preventDefault();
        send({ type: 'link', href: link.href });
    }

    function onLoaded() {
        if (loaded) return;
        loaded = true;
        applyBodyTheme();
        window.addEventListener('keydown', onKeydown);
        window.addEventListener('click', onClick);
        window.addEventListener('auxclick', onClick);
        for (const data of inbox.splice(0)) deliver(data);
    }

    window.acquireVsCodeApi = () => {
        if (acquired) throw new Error('An instance of the VS Code API has already been acquired');
        acquired = true;
        return Object.freeze({
            postMessage: (message) => send({ type: 'message', data: message }),
            setState: (value) => {
                state = value;
                send({ type: 'state', data: value });
                return value;
            },
            getState: () => state,
        });
    };

    window.open = (url) => {
        if (url) send({ type: 'link', href: new URL(String(url), location.href).href });
        return null;
    };

    window.addEventListener(
        'message',
        (event) => {
            if (event.source !== host || event.data?.__tinyVscWebview !== 'port') return;
            event.stopImmediatePropagation();
            port = event.ports[0];
            port.onmessage = onHostMessage;
            for (const message of outbox.splice(0)) port.postMessage(message);
        },
        true,
    );
    window.addEventListener('focus', () => send({ type: 'focus' }));
    applyTheme(theme);
    new MutationObserver((_, observer) => {
        if (!document.body) return;
        applyBodyTheme();
        observer.disconnect();
    }).observe(document.documentElement, { childList: true });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onLoaded);
    else onLoaded();
    host.postMessage({ __tinyVscWebview: 'ready', id: config.id }, '*');
})();
