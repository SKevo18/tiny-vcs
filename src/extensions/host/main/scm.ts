import type { ExternalCommand, ExternalGroup, ScmApi } from '@ext/scm/src/api';
import { createSignal } from 'solid-js';
import { openFile } from '../../../editor/editors';
import { whenExtensionActive } from '../../registry';
import type { ScmStateDto } from '../runtime/scm';
import type { HostConnection } from './connection';
import { appendHostLog } from './log';

interface Mirror {
    update(state: ScmStateDto): void;
    dispose(): void;
}

const EMPTY: ScmStateDto = { inputValue: '', inputPlaceholder: '', inputVisible: true, inputEnabled: true, statusBarCommands: [], groups: [] };

function logFailure(what: string) {
    return (err: unknown) => appendHostLog(`[scm] ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
}

/** Shows one source control of an extension in Tiny VSC's Source Control view and sends the user's actions back. */
function mirror(scm: ScmApi, connection: HostConnection, handle: number, id: string, label: string, rootUri?: string, rootPath?: string): Mirror {
    const [state, setState] = createSignal<ScmStateDto>(EMPTY);
    const groups = () => state().groups.map((g): ExternalGroup => ({ ...g, resources: g.resources.map((r, index) => ({ ...r, index })) }));
    const command = (c: ExternalCommand | undefined) => c && { title: c.title, tooltip: c.tooltip };
    const remove = scm.registerSourceControl({
        key: `${connection.id}:${handle}`,
        id,
        label,
        rootUri,
        rootPath,
        groups,
        count: () => state().count,
        inputValue: () => state().inputValue,
        inputPlaceholder: () => state().inputPlaceholder,
        inputVisible: () => state().inputVisible,
        inputEnabled: () => state().inputEnabled,
        acceptInputCommand: () => command(state().acceptInputCommand),
        statusBarCommands: () => state().statusBarCommands,
        setInputValue: (value) => {
            setState((s) => ({ ...s, inputValue: value }));
            connection.rpc.notify('$scmSetInput', handle, value);
        },
        acceptInput: () => void connection.rpc.request('$scmAcceptInput', handle).catch(logFailure('accept input')),
        openResource: (group, index) => {
            const resource = state().groups.find((g) => g.handle === group)?.resources[index];
            if (resource?.hasCommand) void connection.rpc.request('$scmOpenResource', handle, group, index).catch(logFailure('open resource'));
            else if (resource?.path) void openFile(resource.path);
        },
        runStatusBarCommand: (index) => void connection.rpc.request('$scmStatusBarCommand', handle, index).catch(logFailure('status bar command')),
        runMenuCommand: (menuCommand, target) => void connection.rpc.request('$scmMenuCommand', handle, menuCommand, target.group, target.resources).catch(logFailure(menuCommand)),
    });
    return {
        update: setState,
        dispose: remove,
    };
}

export function installScm(connection: HostConnection): void {
    const mirrors = new Map<number, Mirror>();
    const pending = new Map<number, ScmStateDto>();
    connection.rpc.handle('$scmRegister', (handle: number, id: string, label: string, rootUri?: string, rootPath?: string) => {
        whenExtensionActive<ScmApi>('tiny-vsc.scm', (scm) => {
            if (connection.exited) return;
            const created = mirror(scm, connection, handle, id, label, rootUri, rootPath);
            mirrors.set(handle, created);
            const state = pending.get(handle);
            if (state) created.update(state);
            pending.delete(handle);
        });
    });
    connection.rpc.handle('$scmUpdate', (handle: number, state: ScmStateDto) => {
        const target = mirrors.get(handle);
        if (target) target.update(state);
        else pending.set(handle, state);
    });
    connection.rpc.handle('$scmDispose', (handle: number) => {
        mirrors.get(handle)?.dispose();
        mirrors.delete(handle);
        pending.delete(handle);
    });
    connection.onDispose(() => {
        for (const target of mirrors.values()) target.dispose();
        mirrors.clear();
    });
}
