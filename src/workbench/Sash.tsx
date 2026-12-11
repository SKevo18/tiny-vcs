import type { JSX } from 'solid-js';

/** Draggable divider. Reports pointer deltas while dragging. */
export function Sash(props: {
    orientation: 'vertical' | 'horizontal';
    class?: string;
    style?: JSX.CSSProperties;
    onStart?: () => void;
    onDrag: (delta: number) => void;
    onReset?: () => void;
}) {
    const onPointerDown = (event: PointerEvent) => {
        event.preventDefault();
        event.stopPropagation();
        const target = event.currentTarget as HTMLElement;
        target.setPointerCapture(event.pointerId);
        const vertical = props.orientation === 'vertical';
        const start = vertical ? event.clientX : event.clientY;
        props.onStart?.();
        document.body.classList.add(vertical ? 'sash-dragging-v' : 'sash-dragging-h');
        const onMove = (e: PointerEvent) => props.onDrag((vertical ? e.clientX : e.clientY) - start);
        const onUp = () => {
            target.removeEventListener('pointermove', onMove);
            target.removeEventListener('pointerup', onUp);
            document.body.classList.remove('sash-dragging-v', 'sash-dragging-h');
        };
        target.addEventListener('pointermove', onMove);
        target.addEventListener('pointerup', onUp);
    };
    return (
        <div
            class={`sash sash-${props.orientation}${props.class ? ` ${props.class}` : ''}`}
            style={props.style}
            onPointerDown={onPointerDown}
            onClick={(e) => e.stopPropagation()}
            onDblClick={(e) => {
                e.stopPropagation();
                props.onReset?.();
            }}
        />
    );
}
