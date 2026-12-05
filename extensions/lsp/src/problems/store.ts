import * as monaco from 'monaco-editor';
import { createMemo, createRoot, createSignal } from 'solid-js';
import { dirname } from '@/lib/paths';

export interface ProblemFile {
    resource: monaco.Uri;
    /** Native path for files on disk, the URI string otherwise. */
    path: string;
    markers: monaco.editor.IMarker[];
}

export interface ProblemCounts {
    errors: number;
    warnings: number;
    infos: number;
}

const [version, setVersion] = createSignal(0);

/** Markers of every file, grouped by file and sorted by position. Reactive. */
export const problemFiles = createRoot(() =>
    createMemo<ProblemFile[]>(() => {
        version();
        const groups = Map.groupBy(monaco.editor.getModelMarkers({}), (m) => m.resource.toString());
        return [...groups.values()]
            .map((markers) => {
                const resource = markers[0].resource;
                return {
                    resource,
                    path: resource.scheme === 'file' ? resource.fsPath : resource.toString(),
                    markers: markers.toSorted((a, b) => b.severity - a.severity || a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn),
                };
            })
            .toSorted((a, b) => a.path.localeCompare(b.path));
    }),
);

export const problemCounts = createRoot(() =>
    createMemo<ProblemCounts>(() => {
        const counts = { errors: 0, warnings: 0, infos: 0 };
        for (const file of problemFiles()) {
            for (const marker of file.markers) {
                if (marker.severity === monaco.MarkerSeverity.Error) counts.errors += 1;
                else if (marker.severity === monaco.MarkerSeverity.Warning) counts.warnings += 1;
                else if (marker.severity === monaco.MarkerSeverity.Info) counts.infos += 1;
            }
        }
        return counts;
    }),
);

/** Worst severity per file and per containing folder, for explorer colors. Reactive. */
export const problemSeverity = createRoot(() =>
    createMemo(() => {
        const files = new Map<string, { severity: monaco.MarkerSeverity; count: number }>();
        const folders = new Map<string, monaco.MarkerSeverity>();
        for (const file of problemFiles()) {
            if (file.resource.scheme !== 'file') continue;
            const relevant = file.markers.filter((m) => m.severity >= monaco.MarkerSeverity.Warning);
            if (relevant.length === 0) continue;
            const severity = Math.max(...relevant.map((m) => m.severity));
            files.set(file.path, { severity, count: relevant.length });
            for (let dir = dirname(file.path); dir !== dirname(dir); dir = dirname(dir)) {
                if ((folders.get(dir) ?? 0) >= severity) break;
                folders.set(dir, severity);
            }
        }
        return { files, folders };
    }),
);

export function installMarkerTracking(): void {
    monaco.editor.onDidChangeMarkers(() => setVersion((v) => v + 1));
}
