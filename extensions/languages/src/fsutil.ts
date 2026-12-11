import { dirname, isInside, join } from '@/lib/paths';
import { call, RpcError } from '@/lib/rpc';

export interface RunResult {
    code: number | null;
    stdout: string;
    stderr: string;
}

export async function exists(path: string): Promise<boolean> {
    return (await call<{ kind: string } | null>('fs.stat', { path })) !== null;
}

export async function readText(path: string): Promise<string | undefined> {
    try {
        const file = await call<{ content: string; binary: boolean }>('fs.readFile', { path });
        return file.binary ? undefined : file.content;
    } catch (err) {
        if (err instanceof RpcError && (err.code === 'notFound' || err.code === 'isDir')) return undefined;
        throw err;
    }
}

export async function listDir(path: string): Promise<{ name: string; kind: string }[]> {
    try {
        return await call<{ name: string; kind: string }[]>('fs.readDir', { path });
    } catch (err) {
        if (err instanceof RpcError) return [];
        throw err;
    }
}

/** Runs a tool and returns its output, or undefined when it is not installed or fails to start. */
export async function run(command: string, args: string[], cwd?: string, timeoutMs = 10_000): Promise<RunResult | undefined> {
    try {
        return await call<RunResult>('proc.run', { command, args, cwd, timeoutMs });
    } catch (err) {
        if (err instanceof RpcError) return undefined;
        throw err;
    }
}

export async function which(command: string): Promise<string | undefined> {
    return (await call<string | null>('proc.which', { command })) ?? undefined;
}

/**
 * Walks up from `startDir` and returns the first folder containing one of `names`, with the name found.
 * Stops after `stopAt` when the start lies inside it.
 */
export async function findUp(startDir: string, names: string[], stopAt?: string): Promise<{ dir: string; name: string } | undefined> {
    const bounded = stopAt !== undefined && isInside(stopAt, startDir);
    let dir = startDir;
    for (;;) {
        const found = await Promise.all(names.map((name) => exists(join(dir, name))));
        const index = found.indexOf(true);
        if (index !== -1) return { dir, name: names[index] };
        if (bounded && dir.replace(/[\\/]+$/, '') === stopAt.replace(/[\\/]+$/, '')) return undefined;
        const parent = dirname(dir);
        if (parent === dir || parent === '.') return undefined;
        dir = parent;
    }
}
