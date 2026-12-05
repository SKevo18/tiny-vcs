import { createSignal } from 'solid-js';

const VIEW_MIME = 'application/x-tiny-vsc-view';

const [draggedView, setDraggedView] = createSignal<string>();

/** Id of the view container or contained view being dragged, for drop targets that depend on what it is. */
export { draggedView };

export function hasViewData(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes(VIEW_MIME) ?? false;
}

/**
 * Starts dragging a view. The drag source can unmount when the drop moves the view, and then never gets
 * `dragend`, so the window clears the dragged view too.
 */
export function startViewDrag(event: DragEvent, id: string): void {
    event.dataTransfer?.setData(VIEW_MIME, id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    setDraggedView(id);
    const controller = new AbortController();
    const clear = () => {
        setDraggedView(undefined);
        controller.abort();
    };
    window.addEventListener('dragend', clear, { capture: true, signal: controller.signal });
    window.addEventListener('drop', () => queueMicrotask(clear), { capture: true, signal: controller.signal });
}

/** The view a drop carries, or undefined for other data. */
export function droppedView(event: DragEvent): string | undefined {
    return event.dataTransfer?.getData(VIEW_MIME) || undefined;
}
