import { describe, expect, test } from 'bun:test';
import { orderedSender, RemoteError, Rpc, type Transport } from './protocol';

function pair(): [Rpc, Rpc] {
    const listeners: [((data: string) => void)[], ((data: string) => void)[]] = [[], []];
    const transport = (side: 0 | 1): Transport => ({
        send: (data) => queueMicrotask(() => listeners[side === 0 ? 1 : 0].forEach((l) => l(data))),
        onMessage: (listener) => listeners[side].push(listener),
    });
    return [new Rpc(transport(0)), new Rpc(transport(1))];
}

describe('Rpc', () => {
    test('answers requests with the handler result, sync or async', async () => {
        const [window, host] = pair();
        host.handle('add', (a: number, b: number) => a + b);
        host.handle('later', async (text: string) => `${text}!`);
        expect(await window.request<number>('add', 2, 3)).toBe(5);
        expect(await window.request<string>('later', 'hi')).toBe('hi!');
    });

    test('rejects with the remote error name and message', async () => {
        const [window, host] = pair();
        host.handle('fail', () => {
            const error = new Error('no such file');
            error.name = 'FileNotFound';
            throw error;
        });
        const failure = await window.request('fail').catch((err: unknown) => err);
        expect(failure).toBeInstanceOf(RemoteError);
        expect((failure as RemoteError).name).toBe('FileNotFound');
        expect((failure as RemoteError).message).toBe('no such file');
    });

    test('unknown methods reject instead of hanging', async () => {
        const [window] = pair();
        await expect(window.request('nope')).rejects.toThrow('Unknown method nope');
    });

    test('notifications run handlers without a response, and undefined results arrive as null', async () => {
        const [window, host] = pair();
        const seen: unknown[] = [];
        host.handle('note', (value: unknown) => void seen.push(value));
        host.handle('nothing', () => undefined);
        window.notify('note', { a: 1 });
        expect(await window.request('nothing')).toBeNull();
        expect(seen).toEqual([{ a: 1 }]);
    });

    test('close rejects pending requests and later calls', async () => {
        const [window, host] = pair();
        host.handle('slow', () => new Promise(() => undefined));
        const pending = window.request('slow');
        window.close(new Error('host exited'));
        await expect(pending).rejects.toThrow('host exited');
        await expect(window.request('slow')).rejects.toThrow('host exited');
    });

    test('values with toJSON, like Uri, cross as their JSON form', async () => {
        const [window, host] = pair();
        host.handle('echo', (value: unknown) => value);
        const value = { toJSON: () => ({ $mid: 1, scheme: 'file', path: '/a' }) };
        expect(await window.request('echo', value)).toEqual({ $mid: 1, scheme: 'file', path: '/a' });
    });
});

describe('orderedSender', () => {
    test('starts each send after the previous one settled, and goes on after a failure', async () => {
        const started: string[] = [];
        const errors: unknown[] = [];
        const sends = new Map<string, PromiseWithResolvers<void>>();
        const send = orderedSender((data) => {
            started.push(data);
            const pending = Promise.withResolvers<void>();
            sends.set(data, pending);
            return pending.promise;
        }, (err) => errors.push(err));
        for (const data of ['a', 'b', 'c']) send(data);
        await Promise.resolve();
        expect(started).toEqual(['a']);
        sends.get('a')?.resolve();
        await Bun.sleep(0);
        expect(started).toEqual(['a', 'b']);
        sends.get('b')?.reject(new Error('lost b'));
        await Bun.sleep(0);
        expect(started).toEqual(['a', 'b', 'c']);
        expect(errors).toHaveLength(1);
    });
});
