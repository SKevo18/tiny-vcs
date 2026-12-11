import { For } from 'solid-js';
import { Codicon } from '@/workbench/ui';
import type { Hunk, HunkKind } from './hunks';

export interface PeekProps {
    title: string;
    index: number;
    total: number;
    hunk: Hunk;
    kind: HunkKind;
    fontFamily: string;
    fontFeatureSettings: string;
    fontSize: number;
    lineHeight: number;
    canStage: boolean;
    onStage: () => void;
    onRevert: () => void;
    onPrevious: () => void;
    onNext: () => void;
    onClose: () => void;
}

export const PEEK_HEADER_HEIGHT = 24;
export const PEEK_MAX_LINES = 14;

function PeekButton(props: { icon: string; title: string; disabled?: boolean; run: () => void }) {
    return (
        <button
            type="button"
            class="action-button"
            title={props.title}
            aria-label={props.title}
            disabled={props.disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
                e.stopPropagation();
                props.run();
            }}
        >
            <Codicon name={props.icon} />
        </button>
    );
}

const KIND_LABEL: Record<HunkKind, string> = { added: 'Added', deleted: 'Deleted', modified: 'Modified' };

/** Inline peek below a changed range, showing the index version of the lines with stage and revert actions. */
export function PeekView(props: PeekProps) {
    const font = () => ({
        'font-family': props.fontFamily,
        'font-feature-settings': props.fontFeatureSettings,
        'font-size': `${props.fontSize}px`,
        'line-height': `${props.lineHeight}px`,
    });
    return (
        <div class={`gitlens-peek gitlens-peek-${props.kind}`}>
            <div class="gitlens-peek-header" style={{ height: `${PEEK_HEADER_HEIGHT}px` }}>
                <span class="gitlens-peek-title">{props.title}</span>
                <span class="gitlens-peek-description">
                    {KIND_LABEL[props.kind]}, {props.index + 1} of {props.total} {props.total === 1 ? 'change' : 'changes'}
                </span>
                <div class="toolbar gitlens-peek-actions">
                    <PeekButton icon="add" title="Stage Change" disabled={!props.canStage} run={props.onStage} />
                    <PeekButton icon="discard" title="Revert Change" run={props.onRevert} />
                    <PeekButton icon="arrow-up" title="Previous Change (Shift+Alt+F3)" run={props.onPrevious} />
                    <PeekButton icon="arrow-down" title="Next Change (Alt+F3)" run={props.onNext} />
                    <PeekButton icon="close" title="Close (Escape)" run={props.onClose} />
                </div>
            </div>
            <div class="gitlens-peek-body" style={font()}>
                <For each={props.hunk.oldLines}>
                    {(line, i) => (
                        <div class="gitlens-peek-line removed">
                            <span class="gitlens-peek-number">{props.hunk.oldStart + i()}</span>
                            <span class="gitlens-peek-sign">-</span>
                            <span class="gitlens-peek-text">{line}</span>
                        </div>
                    )}
                </For>
                <For each={props.hunk.newLines}>
                    {(line, i) => (
                        <div class="gitlens-peek-line inserted">
                            <span class="gitlens-peek-number">{props.hunk.newStart + i()}</span>
                            <span class="gitlens-peek-sign">+</span>
                            <span class="gitlens-peek-text">{line}</span>
                        </div>
                    )}
                </For>
            </div>
        </div>
    );
}
