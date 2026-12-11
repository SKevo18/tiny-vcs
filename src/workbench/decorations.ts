export interface FileDecoration {
    /** CSS color or a `var(--vscode-...)` reference. */
    color?: string;
    /** One or two characters shown at the end of the row, like M or U. */
    badge?: string;
    tooltip?: string;
    /** Draw the label faded, like ignored files. */
    faded?: boolean;
    /** Strike the label through, like deleted files. */
    strike?: boolean;
}

/**
 * Returns a decoration for a path. Providers are called inside a reactive scope, so they may read
 * signals and the explorer updates when those change. `folder` decorations propagate a color up to
 * folders that contain changed files.
 */
export type DecorationProvider = (path: string, isFolder: boolean) => FileDecoration | undefined;

const providers: DecorationProvider[] = [];

export function registerDecorationProvider(provider: DecorationProvider): void {
    providers.push(provider);
}

/** Merges decorations of every provider. Earlier providers win for color. */
export function decorationFor(path: string, isFolder: boolean): FileDecoration | undefined {
    let result: FileDecoration | undefined;
    for (const provider of providers) {
        const decoration = provider(path, isFolder);
        if (!decoration) continue;
        result = { ...decoration, ...result, badge: [result?.badge, decoration.badge].filter(Boolean).join(',') || undefined };
    }
    return result;
}
