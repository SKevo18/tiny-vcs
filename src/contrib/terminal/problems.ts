import * as monaco from 'monaco-editor';
import type { Problem, Severity } from './problem-matchers';

const SEVERITY: Record<Severity, monaco.MarkerSeverity> = {
    error: monaco.MarkerSeverity.Error,
    warning: monaco.MarkerSeverity.Warning,
    info: monaco.MarkerSeverity.Info,
    hint: monaco.MarkerSeverity.Hint,
};

/** Problems each running or finished task reported, by task key. */
const byTask = new Map<string, Problem[]>();
/** Marker owner and file pairs that changed since the last flush, as `owner\0file`. */
const dirty = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

const ownerOf = (problem: Problem) => `task:${problem.owner}`;

function toMarker(problem: Problem): monaco.editor.IMarkerData {
    return {
        severity: SEVERITY[problem.severity],
        message: problem.message,
        source: problem.source,
        code: problem.code,
        startLineNumber: problem.line,
        startColumn: problem.column,
        endLineNumber: problem.endLine,
        endColumn: problem.endColumn,
    };
}

/** Sets the markers of every changed owner and file. Files without a model keep them in Monaco's marker service, which the Problems panel lists. */
function flush() {
    timer = undefined;
    const all = [...byTask.values()].flat();
    for (const key of dirty) {
        const [owner, file] = key.split('\0');
        const resource = monaco.Uri.file(file);
        const markers = all.filter((p) => ownerOf(p) === owner && p.file === file).map(toMarker);
        // setModelMarkers only reads the model's uri, so a stand-in works for files that are not loaded.
        const target = monaco.editor.getModel(resource) ?? ({ uri: resource } as monaco.editor.ITextModel);
        monaco.editor.setModelMarkers(target, owner, markers);
    }
    dirty.clear();
}

function touch(problems: readonly Problem[]) {
    for (const problem of problems) dirty.add(`${ownerOf(problem)}\0${problem.file}`);
    timer ??= setTimeout(flush, 50);
}

export function addTaskProblem(taskKey: string, problem: Problem): void {
    const list = byTask.get(taskKey) ?? [];
    list.push(problem);
    byTask.set(taskKey, list);
    touch([problem]);
}

/** Removes a task's problems, all of them or those of one matcher owner, when it reruns or a watch cycle begins. */
export function clearTaskProblems(taskKey: string, owner?: string): void {
    const list = byTask.get(taskKey);
    if (!list) return;
    const [removed, kept] = owner === undefined ? [list, []] : [list.filter((p) => p.owner === owner), list.filter((p) => p.owner !== owner)];
    if (kept.length) byTask.set(taskKey, kept);
    else byTask.delete(taskKey);
    touch(removed);
}

export function taskProblemCount(taskKey: string): number {
    return byTask.get(taskKey)?.length ?? 0;
}
