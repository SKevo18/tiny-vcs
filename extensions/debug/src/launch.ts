import { createSignal } from 'solid-js';
import { activeCodeEditor } from '@/editor/editors';
import { loadState, saveState } from '@/lib/storage';
import { showQuickPick } from '@/workbench/quickinput';
import { workspaceRoot } from '@/workspace';
import { addConfiguration, dynamicConfigurations, type LaunchConfig, type LaunchFile, readLaunchFile } from './config';

const [launchFile, setLaunchFile] = createSignal<LaunchFile | undefined>();
const [selectedName, setSelectedName] = createSignal<string | undefined>();
const [watchExpressions, setWatchSignal] = createSignal<string[]>([]);
export { launchFile, selectedName, watchExpressions };

/** Reads launch.json again and restores the selected configuration and watches of the folder. */
export async function reloadLaunchFile(): Promise<void> {
    const root = workspaceRoot();
    setLaunchFile(root ? await readLaunchFile(root) : undefined);
}

export async function loadWorkspaceDebugState(root: string | undefined): Promise<void> {
    setSelectedName(root ? await loadState<string | undefined>(`debug.selected:${root}`, undefined) : undefined);
    setWatchSignal(root ? await loadState<string[]>(`debug.watch:${root}`, []) : []);
    await reloadLaunchFile();
}

/** Configurations from launch.json, or dynamic ones for the active file when launch.json has none. */
export function availableConfigs(): LaunchConfig[] {
    const saved = launchFile()?.configurations ?? [];
    if (saved.length > 0) return saved;
    return dynamicConfigurations(activeCodeEditor()?.getModel()?.getLanguageId());
}

export function selectedConfig(): LaunchConfig | undefined {
    const list = availableConfigs();
    return list.find((c) => c.name === selectedName()) ?? list[0];
}

export function selectConfig(name: string): void {
    setSelectedName(name);
    const root = workspaceRoot();
    if (root) saveState(`debug.selected:${root}`, name);
}

/** Lets the user pick a configuration, or add one. Returns the picked configuration. */
export async function pickConfig(placeholder = 'Select a launch configuration'): Promise<LaunchConfig | undefined> {
    await reloadLaunchFile();
    const fromFile = launchFile()?.configurations ?? [];
    const dynamic = fromFile.length > 0 ? [] : availableConfigs();
    const items = [
        ...fromFile.map((config, i) => ({ label: config.name, description: config.type, config, icon: 'debug-alt', separator: i === 0 ? 'launch.json' : undefined })),
        ...dynamic.map((config, i) => ({ label: config.name, description: config.type, config, icon: 'debug-alt', separator: i === 0 ? 'Dynamic configurations' : undefined })),
        { label: 'Add Configuration...', icon: 'add', config: undefined, alwaysShow: true, separator: '' },
    ];
    const picked = await showQuickPick({ placeholder, items, matchOnDescription: true });
    if (!picked) return undefined;
    if (!picked.config) {
        await addConfiguration();
        await reloadLaunchFile();
        return undefined;
    }
    selectConfig(picked.config.name);
    return picked.config;
}

function persistWatches(list: string[]) {
    setWatchSignal(list);
    const root = workspaceRoot();
    if (root) saveState(`debug.watch:${root}`, list);
}

export function addWatch(expression: string): void {
    const text = expression.trim();
    if (text) persistWatches([...watchExpressions(), text]);
}

export function editWatch(index: number, expression: string): void {
    const text = expression.trim();
    persistWatches(text ? watchExpressions().with(index, text) : watchExpressions().toSpliced(index, 1));
}

export function removeWatch(index: number): void {
    persistWatches(watchExpressions().toSpliced(index, 1));
}

export function removeAllWatches(): void {
    persistWatches([]);
}
