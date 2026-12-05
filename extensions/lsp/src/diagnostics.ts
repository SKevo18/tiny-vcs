import * as monaco from 'monaco-editor';
import { toMarker, toUri } from './convert';
import type { Diagnostic } from './protocol';

const originals = new Map<string, Diagnostic[]>();

const keyOf = (owner: string, resource: monaco.Uri) => `${owner} ${resource.toString()}`;

/**
 * Sets the markers of one owner on a file. Monaco keeps markers by URI, so files without a loaded
 * model still show up in the Problems panel.
 */
export function setFileMarkers(owner: string, resource: monaco.Uri, markers: monaco.editor.IMarkerData[]): void {
    // setModelMarkers only reads the model's uri, so a stand-in works for files that are not loaded.
    const target = monaco.editor.getModel(resource) ?? ({ uri: resource } as monaco.editor.ITextModel);
    monaco.editor.setModelMarkers(target, owner, markers);
}

/** Sets the markers of one owner on a file from LSP diagnostics, keeping the originals for code actions. */
export function setDiagnostics(owner: string, uri: string, diagnostics: Diagnostic[]): void {
    const resource = toUri(uri);
    setFileMarkers(owner, resource, diagnostics.map(toMarker));
    if (diagnostics.length > 0) originals.set(keyOf(owner, resource), diagnostics);
    else originals.delete(keyOf(owner, resource));
}

/** Removes every marker of an owner, for example when its server stops. */
export function clearOwner(owner: string): void {
    for (const marker of monaco.editor.getModelMarkers({ owner })) setDiagnostics(owner, marker.resource.toString(), []);
    for (const key of originals.keys()) if (key.startsWith(`${owner} `)) originals.delete(key);
}

/** Clears the markers an owner set on the given files. */
export function clearFiles(owner: string, uris: Iterable<string>): void {
    for (const uri of uris) setDiagnostics(owner, uri, []);
}

/** The LSP diagnostics behind Monaco markers, so code actions get the exact objects with their `data`. */
export function diagnosticsForMarkers(owner: string, resource: monaco.Uri, markers: monaco.editor.IMarkerData[]): Diagnostic[] {
    const list = originals.get(keyOf(owner, resource)) ?? [];
    const out: Diagnostic[] = [];
    for (const marker of markers) {
        const found = list.find(
            (d) =>
                d.message === marker.message &&
                d.range.start.line + 1 === marker.startLineNumber &&
                d.range.start.character + 1 === marker.startColumn &&
                d.range.end.line + 1 === marker.endLineNumber &&
                d.range.end.character + 1 === marker.endColumn,
        );
        if (found) out.push(found);
    }
    return out;
}
