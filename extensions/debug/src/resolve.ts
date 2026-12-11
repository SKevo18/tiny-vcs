import { activateDebuggers, resolveDebugConfiguration } from '@/extensions/host/main/debug';
import { fileUri } from '@/lib/paths';
import { workspaceRoot } from '@/workspace';
import { type LaunchConfig, openLaunchJson, resolveConfiguration } from './config';

/** VS Code gives up after this many type changes, so two providers that hand a launch back and forth cannot loop. */
const MAX_TYPE_CHANGES = 4;

/** Fills in what a configuration from an extension may leave out, like VS Code accepts `{ type }` alone. */
export function completeConfig(config: Record<string, unknown>): LaunchConfig {
    const type = typeof config.type === 'string' ? config.type : '';
    const request = config.request === 'attach' ? 'attach' : 'launch';
    return { ...config, type, request, name: typeof config.name === 'string' ? config.name : type || 'Debug' };
}

/** Runs one resolve step of the providers. Undefined stops the launch, and null opens launch.json first like VS Code. */
async function resolveStep(folder: string | undefined, config: LaunchConfig, substituted: boolean): Promise<LaunchConfig | undefined> {
    const result = await resolveDebugConfiguration(folder, config, substituted);
    if (result === null) await openLaunchJson();
    return result ? completeConfig(result) : undefined;
}

/**
 * Prepares a configuration for launch the way VS Code does. The extensions of its type resolve it, then the
 * variables are substituted, then they resolve it again. Resolves undefined when an extension cancelled it.
 */
export async function prepareConfiguration(config: LaunchConfig): Promise<LaunchConfig | undefined> {
    const root = workspaceRoot();
    const folder = root ? fileUri(root) : undefined;
    let current: LaunchConfig | undefined = config;
    for (let changes = 0; current && changes < MAX_TYPE_CHANGES; changes++) {
        const type: string = current.type;
        await activateDebuggers('onDebugResolve', type || undefined);
        current = await resolveStep(folder, current, false);
        if (current?.type === type) break;
    }
    if (!current) return undefined;
    const substituted = await resolveConfiguration(current);
    return resolveStep(folder, substituted, true);
}
