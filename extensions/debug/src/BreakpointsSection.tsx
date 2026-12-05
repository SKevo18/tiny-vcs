import { createMemo, For, Show } from 'solid-js';
import { openFile } from '@/editor/editors';
import { basename, dirname, relative } from '@/lib/paths';
import { showContextMenu } from '@/workbench/contextmenu';
import { Codicon, ViewSection } from '@/workbench/ui';
import { workspaceRoot } from '@/workspace';
import { editBreakpoint } from './breakpointInput';
import {
    type Breakpoint,
    breakpointIcon,
    breakpointStatus,
    breakpoints,
    breakpointsActive,
    exceptions,
    removeAllBreakpoints,
    removeBreakpoints,
    setAllEnabled,
    setBreakpointsActive,
    toggleExceptionFilter,
    updateBreakpoint,
} from './breakpoints';
import { focusedSession, sessions } from './manager';

function ExceptionRows() {
    const groups = createMemo(() => {
        const state = exceptions();
        const focusedKey = focusedSession()?.exceptionKey;
        const keys = focusedKey && state.filters[focusedKey] ? [focusedKey] : Object.keys(state.filters);
        return keys.flatMap((key) => (state.filters[key] ?? []).map((filter) => ({ key, filter, enabled: (state.enabled[key] ?? []).includes(filter.filter), multiple: keys.length > 1 })));
    });
    return (
        <For each={groups()}>
            {(row) => (
                <label class="tree-row debug-breakpoint-row" title={row.filter.description ?? row.filter.label}>
                    <input type="checkbox" class="debug-checkbox" checked={row.enabled} onChange={(e) => toggleExceptionFilter(row.key, row.filter.filter, e.currentTarget.checked)} />
                    <span class="debug-breakpoint-label">{row.filter.label}</span>
                    <Show when={row.multiple}>
                        <span class="debug-breakpoint-description">{row.key}</span>
                    </Show>
                </label>
            )}
        </For>
    );
}

function BreakpointRow(props: { breakpoint: Breakpoint }) {
    const icon = () => breakpointIcon(props.breakpoint, sessions().length > 0);
    const status = () => breakpointStatus().get(props.breakpoint.id);
    const root = workspaceRoot();
    const folder = () => (root ? relative(root, dirname(props.breakpoint.path)) : dirname(props.breakpoint.path)) ?? dirname(props.breakpoint.path);
    const detail = () => props.breakpoint.logMessage ?? props.breakpoint.condition ?? (props.breakpoint.hitCondition ? `Hit count ${props.breakpoint.hitCondition}` : undefined);
    const open = () => void openFile(props.breakpoint.path, { selection: { line: props.breakpoint.line }, preview: true });
    return (
        <div
            class="tree-row debug-breakpoint-row"
            title={status()?.message ?? `${props.breakpoint.path}:${props.breakpoint.line}`}
            onClick={open}
            onContextMenu={(e) =>
                showContextMenu(e, [
                    { label: 'Edit Condition...', run: () => editBreakpoint(props.breakpoint.path, props.breakpoint.line, 'condition') },
                    { label: 'Edit Hit Count...', run: () => editBreakpoint(props.breakpoint.path, props.breakpoint.line, 'hitCondition') },
                    { label: 'Edit Log Message...', run: () => editBreakpoint(props.breakpoint.path, props.breakpoint.line, 'logMessage') },
                    { label: props.breakpoint.enabled ? 'Disable Breakpoint' : 'Enable Breakpoint', run: () => updateBreakpoint(props.breakpoint.id, { enabled: !props.breakpoint.enabled }) },
                    { separator: true },
                    { label: 'Remove Breakpoint', run: () => removeBreakpoints([props.breakpoint]) },
                    { label: 'Remove All Breakpoints', run: removeAllBreakpoints },
                ])
            }
        >
            <input type="checkbox" class="debug-checkbox" checked={props.breakpoint.enabled} onClick={(e) => e.stopPropagation()} onChange={(e) => updateBreakpoint(props.breakpoint.id, { enabled: e.currentTarget.checked })} />
            <Codicon name={icon().icon} class={`debug-breakpoint-icon${icon().unverified ? ' unverified' : ''}${props.breakpoint.enabled && breakpointsActive() ? '' : ' disabled'}`} />
            <span class="debug-breakpoint-label">{basename(props.breakpoint.path)}</span>
            <span class="debug-breakpoint-description">{detail() ?? folder()}</span>
            <span class="debug-breakpoint-line">{props.breakpoint.line}</span>
            <span class="debug-row-actions">
                <button type="button" class="action-button" title="Remove Breakpoint" onClick={(e) => (e.stopPropagation(), removeBreakpoints([props.breakpoint]))}>
                    <Codicon name="close" />
                </button>
            </span>
        </div>
    );
}

export function BreakpointsSection() {
    const sorted = createMemo(() => breakpoints().toSorted((a, b) => a.path.localeCompare(b.path) || a.line - b.line));
    return (
        <ViewSection
            title="Breakpoints"
            badge={breakpoints().length || undefined}
            actions={[
                { icon: 'activate-breakpoints', title: 'Toggle Activate Breakpoints', checked: () => !breakpointsActive(), run: () => setBreakpointsActive(!breakpointsActive()) },
                { icon: 'check-all', title: 'Enable/Disable All Breakpoints', run: () => setAllEnabled(!breakpoints().every((b) => b.enabled)) },
                { icon: 'close-all', title: 'Remove All Breakpoints', run: removeAllBreakpoints },
            ]}
        >
            <div class="debug-tree">
                <ExceptionRows />
                <For each={sorted()}>{(breakpoint) => <BreakpointRow breakpoint={breakpoint} />}</For>
            </div>
        </ViewSection>
    );
}
