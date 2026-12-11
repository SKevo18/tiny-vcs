const MARKER = '$tinyVscBinary';

const TYPED_ARRAYS = {
    Int8Array,
    Uint8Array,
    Uint8ClampedArray,
    Int16Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    Float32Array,
    Float64Array,
    BigInt64Array,
    BigUint64Array,
} as const;

type TypedArrayName = keyof typeof TYPED_ARRAYS;

interface EncodedBinary {
    [MARKER]: TypedArrayName | 'ArrayBuffer' | 'DataView';
    data: string;
}

function isBinary(value: unknown): value is ArrayBuffer | ArrayBufferView {
    return value instanceof ArrayBuffer || ArrayBuffer.isView(value);
}

function isEncoded(value: unknown): value is EncodedBinary {
    return typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>)[MARKER] === 'string';
}

/** Walks plain objects and arrays without copying, so messages without binary parts go through untouched. */
function contains(value: unknown, test: (value: unknown) => boolean): boolean {
    if (test(value)) return true;
    if (typeof value !== 'object' || value === null || isBinary(value)) return false;
    return Object.values(value).some((child) => contains(child, test));
}

function toBase64(bytes: Uint8Array): string {
    if ('toBase64' in bytes && typeof bytes.toBase64 === 'function') return bytes.toBase64();
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
    if ('fromBase64' in Uint8Array && typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

function encodeValue(value: unknown): unknown {
    if (value instanceof ArrayBuffer) return { [MARKER]: 'ArrayBuffer', data: toBase64(new Uint8Array(value)) };
    if (ArrayBuffer.isView(value)) {
        const name = value instanceof DataView ? 'DataView' : (value.constructor.name as TypedArrayName);
        return { [MARKER]: name, data: toBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
    }
    if (typeof value !== 'object' || value === null) return value;
    if (Array.isArray(value)) return value.map(encodeValue);
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, encodeValue(child)]));
}

function decodeValue(value: unknown): unknown {
    if (isEncoded(value)) {
        const bytes = fromBase64(value.data);
        const kind = value[MARKER];
        if (kind === 'ArrayBuffer') return bytes.buffer;
        if (kind === 'DataView') return new DataView(bytes.buffer);
        const Constructor = TYPED_ARRAYS[kind];
        return Constructor ? new Constructor(bytes.buffer) : bytes;
    }
    if (typeof value !== 'object' || value === null) return value;
    if (Array.isArray(value)) return value.map(decodeValue);
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, decodeValue(child)]));
}

/**
 * Webview messages may carry `ArrayBuffer`s and typed arrays, which VS Code delivers intact. The RPC between
 * the window and the extension host is JSON, so binary parts travel as base64 inside a marked object.
 */
export function encodeWebviewMessage(message: unknown): unknown {
    return contains(message, isBinary) ? encodeValue(message) : message;
}

export function decodeWebviewMessage(message: unknown): unknown {
    return contains(message, isEncoded) ? decodeValue(message) : message;
}
