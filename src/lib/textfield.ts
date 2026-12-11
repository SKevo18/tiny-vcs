const TEXT_TYPES = new Set(['text', 'search', 'url', 'tel', 'password', 'email', 'number']);

/** A text field the browser edits itself. Monaco and the terminal handle keys in their own fields. */
export function nativeTextField(target: EventTarget | null): HTMLElement | undefined {
    if (!(target instanceof HTMLElement) || target.closest('.monaco-editor, .xterm')) return undefined;
    if (target instanceof HTMLInputElement) return TEXT_TYPES.has(target.type) ? target : undefined;
    if (target instanceof HTMLTextAreaElement || target.isContentEditable) return target;
    return undefined;
}
