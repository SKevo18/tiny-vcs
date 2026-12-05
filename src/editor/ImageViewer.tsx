import { createResource, createSignal, Show } from 'solid-js';
import { extname } from '../lib/paths';
import { call } from '../lib/rpc';
import { formatBytes } from '../lib/format';

const MIME: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    avif: 'image/avif',
    tif: 'image/tiff',
    tiff: 'image/tiff',
};

export function ImageViewer(props: { path: string; visible: boolean }) {
    const [data] = createResource(
        () => props.path,
        async (path) => {
            const base64 = await call<string>('fs.readBinary', { path });
            return { url: `data:${MIME[extname(path)] ?? 'application/octet-stream'};base64,${base64}`, size: Math.floor((base64.length * 3) / 4) };
        },
    );
    const [zoom, setZoom] = createSignal<number | 'fit'>('fit');
    const [natural, setNatural] = createSignal<{ w: number; h: number }>();
    return (
        <div class="image-viewer" style={{ display: props.visible ? 'flex' : 'none' }} onClick={() => setZoom(zoom() === 'fit' ? 1 : 'fit')}>
            <Show when={data()} fallback={<div class="empty-state">{data.error ? String(data.error) : 'Loading...'}</div>}>
                {(image) => (
                    <>
                        <img
                            src={image().url}
                            alt=""
                            classList={{ fit: zoom() === 'fit' }}
                            style={{ transform: zoom() === 'fit' ? undefined : `scale(${zoom()})` }}
                            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                        />
                        <div class="image-info">
                            {natural() ? `${natural()?.w}×${natural()?.h}` : ''} {formatBytes(image().size)}
                        </div>
                    </>
                )}
            </Show>
        </div>
    );
}
