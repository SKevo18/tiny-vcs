import { createResource, For, Show } from 'solid-js';
import { showContextMenu } from '@/workbench/contextmenu';
import { showInputBox } from '@/workbench/quickinput';
import { Codicon, ViewSection } from '@/workbench/ui';
import { addWatch, editWatch, removeAllWatches, removeWatch, watchExpressions } from './launch';
import { debugVersion, evaluate, focus, focusedFrame } from './manager';
import { VariableNode, type VariableLike } from './variables';
import type { DebugSession } from './session';

async function promptWatch(index?: number) {
    const current = index === undefined ? '' : watchExpressions()[index];
    const value = await showInputBox({ title: index === undefined ? 'Add Watch Expression' : 'Edit Watch Expression', placeholder: 'Expression to watch', value: current });
    if (value === undefined) return;
    if (index === undefined) addWatch(value);
    else editWatch(index, value);
}

function WatchRow(props: { expression: string; index: number }) {
    const [result] = createResource(
        () => {
            const current = focus();
            const frame = focusedFrame();
            return current && frame && current.session.state() === 'stopped' ? { session: current.session, frameId: frame.id, expression: props.expression, version: debugVersion() } : undefined;
        },
        async ({ session, expression }): Promise<{ session: DebugSession; variable: VariableLike }> => {
            try {
                const value = await evaluate(expression, 'watch', session);
                return { session, variable: { name: expression, value: value.result, type: value.type, variablesReference: value.variablesReference, evaluateName: expression } };
            } catch (err) {
                return { session, variable: { name: expression, value: err instanceof Error ? err.message : String(err), variablesReference: 0, error: true } };
            }
        },
    );
    const actions = (
        <>
            <button type="button" class="action-button" title="Edit Expression" onClick={(e) => (e.stopPropagation(), void promptWatch(props.index))}>
                <Codicon name="edit" />
            </button>
            <button type="button" class="action-button" title="Remove Expression" onClick={(e) => (e.stopPropagation(), removeWatch(props.index))}>
                <Codicon name="close" />
            </button>
        </>
    );
    return (
        <Show
            when={focusedFrame() && result()}
            fallback={
                <div class="tree-row debug-variable" style={{ 'padding-left': '4px' }} onDblClick={() => void promptWatch(props.index)}>
                    <span class="twistie" />
                    <span class="debug-var-name">{props.expression}</span>
                    <span class="debug-var-separator">:</span>
                    <span class="debug-var-value value">not available</span>
                    <span class="debug-row-actions">{actions}</span>
                </div>
            }
        >
            {(data) => (
                <div onContextMenu={(e) => showContextMenu(e, [{ label: 'Edit Expression', run: () => promptWatch(props.index) }, { label: 'Remove Expression', run: () => removeWatch(props.index) }])}>
                    <VariableNode session={data().session} variable={data().variable} path={`watch:${props.expression}`} depth={0} actions={actions} onDblClick={() => void promptWatch(props.index)} />
                </div>
            )}
        </Show>
    );
}

export function WatchSection() {
    return (
        <ViewSection
            title="Watch"
            actions={[
                { icon: 'add', title: 'Add Expression', run: () => void promptWatch() },
                { icon: 'close-all', title: 'Remove All Expressions', run: removeAllWatches },
            ]}
        >
            <div class="debug-tree">
                <For each={watchExpressions()}>{(expression, index) => <WatchRow expression={expression} index={index()} />}</For>
            </div>
        </ViewSection>
    );
}
