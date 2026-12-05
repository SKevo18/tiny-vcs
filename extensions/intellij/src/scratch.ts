import * as monaco from 'monaco-editor';
import { openFile } from '@/editor/editors';
import { allLanguages } from '@/editor/languages';
import { registerCommands } from '@/lib/commands';
import { registerDefaultKeybindings } from '@/lib/keybindings';
import { join } from '@/lib/paths';
import { appInfo } from '@/lib/platform';
import { call, RpcError } from '@/lib/rpc';
import { loadState, saveState } from '@/lib/storage';
import { showQuickPick } from '@/workbench/quickinput';

interface DirEntry {
    name: string;
    kind: 'file' | 'dir' | 'other';
}

const SCRATCH_NAME = /^scratch_(\d+)\./;
const LAST_LANGUAGE_KEY = 'scratch.lastLanguage';

function scratchDir(): string {
    return join(appInfo().dataDir, 'scratches');
}

async function scratchFiles(): Promise<{ name: string; index: number }[]> {
    try {
        const entries = await call<DirEntry[]>('fs.readDir', { path: scratchDir() });
        return entries
            .flatMap((entry) => {
                const match = entry.kind === 'file' ? SCRATCH_NAME.exec(entry.name) : null;
                return match ? [{ name: entry.name, index: Number(match[1]) }] : [];
            })
            .toSorted((a, b) => b.index - a.index);
    } catch (err) {
        if (err instanceof RpcError && err.code === 'notFound') return [];
        throw err;
    }
}

function extensionFor(languageId: string): string {
    const language = monaco.languages.getLanguages().find((l) => l.id === languageId);
    return language?.extensions?.find((ext) => /^\.\w+$/.test(ext)) ?? '.txt';
}

async function newScratch() {
    const last = await loadState<string>(LAST_LANGUAGE_KEY, 'plaintext');
    const languages = allLanguages();
    const picked = await showQuickPick({
        title: 'New Scratch File',
        placeholder: 'Select the language of the scratch file',
        items: languages.map((l) => ({ label: l.name, description: l.id, id: l.id, fileIcon: `scratch${extensionFor(l.id)}` })),
        activeIndex: Math.max(0, languages.findIndex((l) => l.id === last)),
        matchOnDescription: true,
    });
    if (!picked) return;
    saveState(LAST_LANGUAGE_KEY, picked.id);
    const dir = scratchDir();
    await call('fs.createDir', { path: dir });
    const next = ((await scratchFiles())[0]?.index ?? 0) + 1;
    const path = join(dir, `scratch_${next}${extensionFor(picked.id)}`);
    await call('fs.createFile', { path });
    await openFile(path);
}

async function listScratches() {
    const dir = scratchDir();
    const files = await scratchFiles();
    const picked = await showQuickPick({
        title: 'Scratch Files',
        placeholder: files.length > 0 ? 'Open a scratch file' : 'No scratch files yet. Create one with New Scratch File',
        items: [...files.map((file) => ({ label: file.name, fileIcon: file.name, path: join(dir, file.name) })), { label: 'New Scratch File...', icon: 'new-file', alwaysShow: true, path: '' }],
    });
    if (!picked) return;
    if (picked.path) await openFile(picked.path);
    else await newScratch();
}

/** IntelliJ scratch files that live in the app data directory, outside any project. */
export function registerScratchFiles(): void {
    registerCommands([
        { id: 'scratch.new', title: 'New Scratch File...', category: 'File', icon: 'new-file', run: newScratch },
        { id: 'scratch.list', title: 'Open Scratch File...', category: 'File', run: listScratches },
    ]);
    registerDefaultKeybindings([{ key: 'mod+shift+alt+n', command: 'scratch.new' }]);
}
