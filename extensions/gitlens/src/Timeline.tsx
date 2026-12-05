import { createMemo, createResource, createSignal, For, onCleanup, Show } from 'solid-js';
import { isUntitled } from '@/editor/documents';
import { activeInput, diffInput, inputPath, openEditor } from '@/editor/editors';
import { bus } from '@/lib/bus';
import { executeCommand } from '@/lib/commands';
import { debounce } from '@/lib/emitter';
import { formatDate, fromNow } from '@/lib/format';
import { basename } from '@/lib/paths';
import { call } from '@/lib/rpc';
import { Codicon, ViewSection } from '@/workbench/ui';
import { type FileCommit, fileCommits, openFileCommitDiff } from './history';
import { fileRef, gitStateChanged, shortSha } from './shared';

interface LocalEntry {
    id: string;
    /** Unix milliseconds. */
    time: number;
    source: string;
}

type TimelineItem = { kind: 'commit'; time: number; commit: FileCommit } | { kind: 'local'; time: number; entry: LocalEntry };

const SOURCE_LABELS: Record<string, string> = { explicit: 'File Saved', auto: 'File Saved (auto save)' };

async function loadTimeline(path: string): Promise<TimelineItem[]> {
    const ref = fileRef(path);
    const [commits, local] = await Promise.all([
        ref ? fileCommits(ref, 100).catch(() => [] as FileCommit[]) : Promise.resolve([] as FileCommit[]),
        call<LocalEntry[]>('history.list', { path }).catch(() => [] as LocalEntry[]),
    ]);
    const items: TimelineItem[] = [...commits.map((commit) => ({ kind: 'commit' as const, time: commit.time, commit })), ...local.map((entry) => ({ kind: 'local' as const, time: entry.time / 1000, entry }))];
    return items.toSorted((a, b) => b.time - a.time);
}

function openItem(path: string, item: TimelineItem): void {
    if (item.kind === 'local') {
        void openEditor(diffInput(`${basename(path)} (${formatDate(item.time)} vs Current)`, { type: 'history', path, id: item.entry.id }, { type: 'file', path }, { path }));
        return;
    }
    const ref = fileRef(path);
    if (ref) void openFileCommitDiff(ref, item.commit);
}

function TimelineRow(props: { path: string; item: TimelineItem }) {
    const label = () => (props.item.kind === 'commit' ? props.item.commit.subject || '(no message)' : (SOURCE_LABELS[props.item.entry.source] ?? props.item.entry.source));
    const description = () => (props.item.kind === 'commit' ? `${props.item.commit.author}, ${fromNow(props.item.time)}` : fromNow(props.item.time));
    const tooltip = () =>
        props.item.kind === 'commit'
            ? `${props.item.commit.author}, ${formatDate(props.item.time)}\n\n${props.item.commit.subject}\n\n${shortSha(props.item.commit.hash)}`
            : `${label()}, ${formatDate(props.item.time)}`;
    return (
        <div class="list-row gitlens-timeline-row" title={tooltip()} onClick={() => openItem(props.path, props.item)}>
            <Codicon name={props.item.kind === 'commit' ? 'git-commit' : 'history'} />
            <span class="gitlens-timeline-label">{label()}</span>
            <span class="gitlens-timeline-description">{description()}</span>
        </div>
    );
}

/** TIMELINE section under the file tree with git commits and local history of the active file. */
export function TimelineSection() {
    const [open, setOpen] = createSignal(false);
    const [tick, setTick] = createSignal(0);
    const refresh = debounce(() => setTick((t) => t + 1), 300);
    const offGit = gitStateChanged.on(() => refresh());
    const offSaved = bus.fileSaved.on(() => refresh());
    onCleanup(() => {
        offGit();
        offSaved();
        refresh.cancel();
    });
    const path = createMemo(() => {
        const input = activeInput();
        const p = input ? inputPath(input) : undefined;
        return p && !isUntitled(p) ? p : undefined;
    });
    const [items] = createResource(
        () => (open() && path() ? { path: path() ?? '', tick: tick() } : undefined),
        (source) => loadTimeline(source.path),
    );
    return (
        <ViewSection
            title="Timeline"
            open={false}
            onToggle={setOpen}
            actions={[
                { icon: 'refresh', title: 'Refresh', run: () => setTick((t) => t + 1) },
                { icon: 'git-commit', title: 'Open File History', run: () => void executeCommand('git.fileHistory', path()) },
            ]}
        >
            <Show when={path()} fallback={<div class="gitlens-timeline-empty">The active editor cannot provide timeline information.</div>}>
                {(current) => (
                    <Show when={(items()?.length ?? 1) > 0} fallback={<div class="gitlens-timeline-empty">No timeline information was provided.</div>}>
                        <div class="list gitlens-timeline" tabIndex={0}>
                            <For each={items() ?? []}>{(item) => <TimelineRow path={current()} item={item} />}</For>
                        </div>
                    </Show>
                )}
            </Show>
        </ViewSection>
    );
}
