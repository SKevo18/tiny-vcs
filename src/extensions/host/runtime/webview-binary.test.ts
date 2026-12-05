import { expect, test } from 'bun:test';
import { decodeWebviewMessage, encodeWebviewMessage } from './webview-binary';

test('binary parts of a webview message survive the JSON round trip', () => {
    const bytes = new Uint8Array([0, 1, 254, 255]);
    const message = { type: 'rpc', payload: bytes, nested: [{ buffer: new Float32Array([1.5]).buffer }] };
    const decoded = decodeWebviewMessage(JSON.parse(JSON.stringify(encodeWebviewMessage(message)))) as typeof message;
    expect(decoded.payload).toBeInstanceOf(Uint8Array);
    expect([...decoded.payload]).toEqual([0, 1, 254, 255]);
    expect(new Float32Array(decoded.nested[0].buffer)[0]).toBe(1.5);
});

test('messages without binary parts pass through unchanged', () => {
    const message = { type: 'hello', list: [1, 'two'] };
    expect(encodeWebviewMessage(message)).toBe(message);
    expect(decodeWebviewMessage(message)).toBe(message);
});
