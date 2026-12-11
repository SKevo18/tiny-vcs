/** Height of the placeholder text, measured on a hidden copy so the field keeps its value and undo history. */
function placeholderHeight(textarea: HTMLTextAreaElement): number {
    const probe = textarea.cloneNode(false) as HTMLTextAreaElement;
    probe.value = textarea.placeholder;
    probe.style.cssText = `position: absolute; visibility: hidden; height: auto; width: ${textarea.offsetWidth}px`;
    textarea.after(probe);
    const height = probe.scrollHeight;
    probe.remove();
    return height;
}

/**
 * Fits a textarea to its text. While it is empty it fits the placeholder instead, because WebKit leaves a
 * wrapped placeholder out of `scrollHeight` and its second line would run into the bottom padding.
 */
export function fitTextarea(textarea: HTMLTextAreaElement): void {
    textarea.style.height = 'auto';
    const style = getComputedStyle(textarea);
    const border = Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.borderBottomWidth);
    const content = textarea.value === '' && textarea.placeholder ? placeholderHeight(textarea) : textarea.scrollHeight;
    textarea.style.height = `${content + border}px`;
}

/** Refits a textarea whenever its width changes, since the text wraps differently. Returns the disposer. */
export function refitOnResize(textarea: HTMLTextAreaElement): () => void {
    let width = 0;
    const observer = new ResizeObserver(() => {
        if (textarea.offsetWidth === width) return;
        width = textarea.offsetWidth;
        fitTextarea(textarea);
    });
    observer.observe(textarea);
    return () => observer.disconnect();
}
