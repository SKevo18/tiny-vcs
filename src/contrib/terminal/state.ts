import { batch, createMemo, createRoot, createSignal } from 'solid-js';
import { basename } from '../../lib/paths';
import { appInfo } from '../../lib/platform';
import { call } from '../../lib/rpc';
import { isViewVisible, showPanelView, showView } from '../../workbench/layout';
import { workspaceRoot } from '../../workspace';
import { configuredShell } from './config';
import { type PseudoBackend, TerminalInstance } from './instance';

export interface TerminalGroup {
    id: number;
    terminals: TerminalInstance[];
}

export interface CreateOptions {
    cwd?: string;
    name?: string;
    command?: string;
    /** Runs this program instead of the configured shell. */
    shell?: string;
    args?: string[];
    env?: Record<string, string>;
    pseudo?: PseudoBackend;
    /** Adds the terminal to the group of this one, side by side. */
    splitFrom?: TerminalInstance;
}

const [groups, setGroups] = createSignal<TerminalGroup[]>([]);
const [activeKey, setActiveKey] = createSignal<number | undefined>();
let nextGroupId = 1;
let loginShell = '';

export { groups };

const derived = createRoot(() => {
    const all = createMemo(() => groups().flatMap((g) => g.terminals));
    const active = createMemo(() => all().find((t) => t.key === activeKey()));
    const group = createMemo(() => groups().find((g) => g.terminals.some((t) => t.key === activeKey())));
    return { all, active, group };
});

/** Every terminal in tab order. Reactive. */
export const allTerminals = derived.all;
/** The terminal that commands act on. Reactive. */
export const activeTerminal = derived.active;
/** Group of the active terminal, shown in the panel. Reactive. */
export const activeGroup = derived.group;

/** Loads the login shell name used for terminal titles. */
export async function loadShellName(): Promise<void> {
    const env = await call<Record<string, string>>('proc.env');
    loginShell = env.SHELL ?? { macos: 'zsh', linux: 'bash', windows: 'powershell' }[appInfo().platform];
}

function defaultName(): string {
    const shell = configuredShell() ?? loginShell;
    return shell ? basename(shell).replace(/\.exe$/i, '') : 'terminal';
}

/** The shell a terminal runs, which decides how text typed into it is quoted. */
export function shellOf(instance: TerminalInstance): string {
    return instance.launch.shell ?? loginShell;
}

export function setActiveTerminal(instance: TerminalInstance): void {
    setActiveKey(instance.key);
}

export function createTerminal(options: CreateOptions = {}): TerminalInstance {
    const root = workspaceRoot();
    const cwd = options.cwd ?? options.splitFrom?.launch.cwd ?? root ?? '';
    const instance = new TerminalInstance(
        { cwd, name: options.name ?? defaultName(), shell: options.shell ?? configuredShell(), args: options.args, env: options.env, command: options.command, pseudo: options.pseudo, linkRoots: root ? [root] : [] },
        { onFocus: setActiveTerminal, onClose: (t) => killTerminal(t) },
    );
    const from = options.splitFrom;
    batch(() => {
        const target = from && groups().find((g) => g.terminals.includes(from));
        if (target) {
            const index = target.terminals.indexOf(from) + 1;
            setGroups((list) => list.map((g) => (g === target ? { ...g, terminals: g.terminals.toSpliced(index, 0, instance) } : g)));
        } else {
            setGroups((list) => [...list, { id: nextGroupId++, terminals: [instance] }]);
        }
        setActiveKey(instance.key);
    });
    return instance;
}

function neighbor(instance: TerminalInstance): TerminalInstance | undefined {
    const group = groups().find((g) => g.terminals.includes(instance));
    const inGroup = group?.terminals.filter((t) => t !== instance) ?? [];
    if (inGroup.length > 0) return inGroup[Math.max(0, (group?.terminals.indexOf(instance) ?? 0) - 1)];
    const others = groups().filter((g) => g !== group);
    const index = groups().indexOf(group as TerminalGroup);
    return (others[Math.max(0, index - 1)] ?? others[0])?.terminals[0];
}

/** Disposes a terminal. Killing the last one hides the panel, like VS Code. */
export function killTerminal(instance: TerminalInstance | undefined): void {
    if (!instance) return;
    const hadFocus = instance.hasFocus();
    const next = neighbor(instance);
    batch(() => {
        setGroups((list) => list.map((g) => ({ ...g, terminals: g.terminals.filter((t) => t !== instance) })).filter((g) => g.terminals.length > 0));
        if (activeKey() === instance.key) setActiveKey(next?.key);
    });
    instance.dispose();
    if (next && hadFocus) next.focus();
    if (groups().length === 0 && isViewVisible('terminal')) showView('terminal', true);
}

/** Shows the terminal panel with this terminal and focuses it. */
export function revealTerminal(instance: TerminalInstance, focus = true): void {
    setActiveKey(instance.key);
    showPanelView('terminal');
    if (focus) instance.focus();
}

/** Moves focus through all terminals in tab order. */
export function focusRelative(step: number): void {
    const list = allTerminals();
    if (list.length === 0) return;
    const index = list.findIndex((t) => t.key === activeKey());
    revealTerminal(list[(index + step + list.length) % list.length]);
}
