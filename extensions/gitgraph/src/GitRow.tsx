import { type Accessor, createResource, createSignal, type JSX, Show } from 'solid-js';
import { openGitLog } from '@ext/git/src/repository';
import { errorMessage } from '@/lib/format';
import { Codicon, FileIcon, IconLabel, type ToolbarAction, Toolbar } from '@/workbench/ui';
import { gitViewTick } from './git';

export interface SectionContext {
    root: string;
    /** Bumps whenever refs, HEAD or the index change. */
    version: Accessor<number>;
}

/** Section data and the error of the last load. Both are reactive. */
export interface GitData<T> {
    readonly latest: T | undefined;
    readonly error: string | undefined;
}

/** Loads section data for the repository again whenever the repository changes. */
export function useGitData<T>(ctx: SectionContext, fetcher: (root: string) => Promise<T>): GitData<T> {
    const [error, setError] = createSignal<string>();
    const [data] = createResource(
        () => ({ root: ctx.root, version: ctx.version(), tick: gitViewTick() }),
        async ({ root }): Promise<T | undefined> => {
            try {
                const value = await fetcher(root);
                setError(undefined);
                return value;
            } catch (err) {
                setError(errorMessage(err));
                return undefined;
            }
        },
    );
    return {
        get latest() {
            return data.latest;
        },
        get error() {
            return error();
        },
    };
}

/** A row saying a section failed to load. Clicking it opens the Git log. */
export function SectionError(props: { data: GitData<unknown>; what: string }) {
    return (
        <Show when={props.data.error}>
            {(message) => <GitRow icon="error" iconColor="var(--vscode-errorForeground)" label={`Could not load ${props.what}`} description={message()} title={`${message()}\nClick to open the Git log`} onClick={openGitLog} />}
        </Show>
    );
}

export function GitRow(props: {
    icon?: string;
    fileIcon?: string;
    iconColor?: string;
    label: string;
    description?: string;
    title?: string;
    depth?: number;
    twistie?: 'open' | 'closed';
    strong?: boolean;
    selected?: boolean;
    /** Shown right after the label, like the padlock of a protected branch. */
    labelSuffix?: JSX.Element;
    actions?: ToolbarAction[];
    onClick?: () => void;
    onDblClick?: () => void;
    onContextMenu?: (event: MouseEvent) => void;
    children?: JSX.Element;
}) {
    return (
        <div
            class="list-row git-row"
            classList={{ selected: props.selected ?? false }}
            style={{ 'padding-left': `${4 + (props.depth ?? 0) * 12}px` }}
            title={props.title ?? props.label}
            onClick={() => props.onClick?.()}
            onDblClick={() => props.onDblClick?.()}
            onContextMenu={(e) => props.onContextMenu?.(e)}
        >
            <span class="twistie">
                <Show when={props.twistie}>{(state) => <Codicon name={state() === 'open' ? 'chevron-down' : 'chevron-right'} />}</Show>
            </span>
            <Show when={props.fileIcon} fallback={<Show when={props.icon}>{(icon) => <Codicon name={icon()} class="git-row-icon" style={props.iconColor ? { color: props.iconColor } : undefined} />}</Show>}>
                {(name) => <FileIcon name={name()} />}
            </Show>
            <span class="git-row-label" classList={{ strong: props.strong ?? false }}>
                {props.label}
            </span>
            {props.labelSuffix}
            <Show when={props.description}>
                {(text) => (
                    <span class="git-row-description">
                        <IconLabel text={text()} />
                    </span>
                )}
            </Show>
            {props.children}
            <Show when={props.actions?.length}>
                <Toolbar class="git-row-actions" actions={props.actions ?? []} />
            </Show>
        </div>
    );
}
