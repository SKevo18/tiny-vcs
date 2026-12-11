import { createEffect, createRoot, on } from 'solid-js';
import { type DebugBridge, notifyDebugHosts, setDebugBridge } from '@/extensions/host/main/debug';
import type { BreakpointDto, DebugConfigurationDto, StartDebuggingOptionsDto } from '@/extensions/host/runtime/debug-dto';
import type { Disposer } from '@/lib/emitter';
import { workspaceRoot } from '@/workspace';
import { type Breakpoint, type FunctionBreakpoint, addBreakpoint, addFunctionBreakpoint, breakpoints, functionBreakpoints, removeBreakpointsById } from './breakpoints';
import { readLaunchFile } from './config';
import { appendConsoleOutput } from './console';
import { focus, sessionById, sessionDto, sessions, stackItemDto, startDebugging, stopAllSessions, stopSession } from './manager';
import { completeConfig } from './resolve';

function toDto(breakpoint: Breakpoint | FunctionBreakpoint): BreakpointDto {
    const { id, enabled, condition, hitCondition } = breakpoint;
    if ('name' in breakpoint) return { kind: 'function', id, enabled, condition, hitCondition, functionName: breakpoint.name };
    return { kind: 'source', id, enabled, condition, hitCondition, logMessage: breakpoint.logMessage, path: breakpoint.path, line: breakpoint.line };
}

function session(id: string) {
    const found = sessionById(Number(id));
    if (!found) throw new Error(`The debug session ${id} has ended.`);
    return found;
}

async function start(folder: string | undefined, nameOrConfig: string | DebugConfigurationDto, options: StartDebuggingOptionsDto): Promise<boolean> {
    let config;
    if (typeof nameOrConfig === 'string') {
        const root = folder ?? workspaceRoot();
        const file = root ? await readLaunchFile(root) : undefined;
        config = file?.configurations.find((c) => c.name === nameOrConfig);
        if (!config) throw new Error(`There is no launch configuration named "${nameOrConfig}".`);
    } else {
        config = completeConfig(nameOrConfig);
    }
    const parent = options.parentSessionId ? sessionById(Number(options.parentSessionId)) : undefined;
    return startDebugging(config, options.noDebug === true, parent);
}

const bridge: DebugBridge = {
    start,
    stop: (id) => (id === undefined ? stopAllSessions() : stopSession(session(id))),
    customRequest: (id, command, args) => session(id).request(command, args),
    protocolBreakpoint: (id, breakpointId) => session(id).protocolBreakpoint(breakpointId),
    addBreakpoints: (list) => {
        for (const dto of list) {
            if (dto.kind === 'function') addFunctionBreakpoint({ id: dto.id, name: dto.functionName, enabled: dto.enabled, condition: dto.condition, hitCondition: dto.hitCondition });
            else addBreakpoint({ id: dto.id, path: dto.path, line: dto.line, enabled: dto.enabled, condition: dto.condition, hitCondition: dto.hitCondition, logMessage: dto.logMessage });
        }
    },
    removeBreakpoints: (ids) => removeBreakpointsById(new Set(ids)),
    appendConsole: (text) => appendConsoleOutput('console', text),
    snapshot: () => ({
        breakpoints: [...breakpoints(), ...functionBreakpoints()].map(toDto),
        sessions: sessions().map(sessionDto),
        activeSessionId: focus() ? String(focus()?.session.id) : undefined,
        stackItem: stackItemDto(focus()),
    }),
};

/** Tells extensions which breakpoints were added, removed or changed since the last list. */
function watchBreakpoints(): void {
    let previous = new Map<string, Breakpoint | FunctionBreakpoint>();
    createEffect(
        on([breakpoints, functionBreakpoints], ([sources, functions]) => {
            const list = [...sources, ...functions];
            const next = new Map(list.map((b) => [b.id, b]));
            const added = list.filter((b) => !previous.has(b.id));
            const removed = [...previous.values()].filter((b) => !next.has(b.id));
            const changed = list.filter((b) => previous.has(b.id) && JSON.stringify(previous.get(b.id)) !== JSON.stringify(b));
            previous = next;
            if (added.length || removed.length || changed.length) notifyDebugHosts('$debugBreakpoints', { added: added.map(toDto), removed: removed.map(toDto), changed: changed.map(toDto) });
        }),
    );
}

/** Serves `vscode.debug` of the extension hosts from this debugger. */
export function connectExtensionApi(): Disposer {
    const disposeRoot = createRoot((dispose) => {
        watchBreakpoints();
        return dispose;
    });
    const disconnect = setDebugBridge(bridge);
    return () => {
        disconnect();
        disposeRoot();
    };
}
