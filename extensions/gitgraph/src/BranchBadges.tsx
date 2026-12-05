import { For, Show } from 'solid-js';
import { executeCommand } from '@/lib/commands';
import { Codicon } from '@/workbench/ui';
import type { BranchRef } from './api';
import { branchDecorations, isProtectedRef } from './decorations';

/** The padlock of a protected branch and the badges extensions add, after a branch name. */
export function BranchBadges(props: { branch: BranchRef }) {
    const decorations = () => branchDecorations(props.branch);
    return (
        <>
            <Show when={isProtectedRef(props.branch)}>
                <Codicon name="lock" class="git-branch-lock" title="Protected branch" />
            </Show>
            <For each={decorations().filter((d) => d.badge)}>
                {(decoration) => (
                    <span
                        class="git-branch-badge"
                        classList={{ clickable: Boolean(decoration.badge?.command) }}
                        title={decoration.badge?.tooltip ?? decoration.tooltip}
                        onClick={(e) => {
                            const command = decoration.badge?.command;
                            if (!command) return;
                            e.stopPropagation();
                            void executeCommand(command.id, ...(command.args ?? []));
                        }}
                    >
                        <Show when={decoration.badge?.icon}>{(icon) => <Codicon name={icon()} />}</Show>
                        {decoration.badge?.text}
                    </span>
                )}
            </For>
        </>
    );
}

/** Descriptions and tooltips extensions add to a branch row, joined. */
export function decorationText(branch: BranchRef, key: 'description' | 'tooltip'): string {
    return branchDecorations(branch)
        .map((d) => d[key])
        .filter(Boolean)
        .join(key === 'tooltip' ? '\n' : '  ');
}
