import { Disposable, EventEmitter } from './events';
import { reportIgnored } from './host';

export enum NotebookCellKind {
    Markup = 1,
    Code = 2,
}

export enum NotebookCellStatusBarAlignment {
    Left = 1,
    Right = 2,
}

export enum NotebookControllerAffinity {
    Default = 1,
    Preferred = 2,
}

export enum NotebookEditorRevealType {
    Default = 0,
    InCenter = 1,
    InCenterIfOutsideViewport = 2,
    AtTop = 3,
}

export enum NotebookCellExecutionState {
    Idle = 1,
    Pending = 2,
    Executing = 3,
}

export class NotebookRange {
    readonly start: number;
    readonly end: number;

    constructor(start: number, end: number) {
        if (start < 0 || end < 0) throw new Error('Illegal argument: start and end must be non-negative');
        this.start = Math.min(start, end);
        this.end = Math.max(start, end);
    }

    get isEmpty(): boolean {
        return this.start === this.end;
    }

    with(change: { start?: number; end?: number }): NotebookRange {
        return new NotebookRange(change.start ?? this.start, change.end ?? this.end);
    }
}

const encoder = new TextEncoder();

export class NotebookCellOutputItem {
    readonly mime: string;
    readonly data: Uint8Array;

    constructor(data: Uint8Array, mime: string) {
        this.data = data;
        this.mime = mime;
    }

    static text(value: string, mime = 'text/plain'): NotebookCellOutputItem {
        return new NotebookCellOutputItem(encoder.encode(value), mime);
    }

    static json(value: unknown, mime = 'text/x-json'): NotebookCellOutputItem {
        return NotebookCellOutputItem.text(JSON.stringify(value, undefined, '\t'), mime);
    }

    static stdout(value: string): NotebookCellOutputItem {
        return NotebookCellOutputItem.text(value, 'application/vnd.code.notebook.stdout');
    }

    static stderr(value: string): NotebookCellOutputItem {
        return NotebookCellOutputItem.text(value, 'application/vnd.code.notebook.stderr');
    }

    static error(value: Error): NotebookCellOutputItem {
        return NotebookCellOutputItem.json({ name: value.name, message: value.message, stack: value.stack }, 'application/vnd.code.notebook.error');
    }
}

export class NotebookCellOutput {
    items: NotebookCellOutputItem[];
    metadata: Record<string, unknown> | undefined;
    readonly id = crypto.randomUUID();

    constructor(items: NotebookCellOutputItem[], metadata?: Record<string, unknown>) {
        this.items = items;
        this.metadata = metadata;
    }
}

export class NotebookCellData {
    kind: NotebookCellKind;
    value: string;
    languageId: string;
    outputs: NotebookCellOutput[] | undefined;
    metadata: Record<string, unknown> | undefined;
    executionSummary: unknown;

    constructor(kind: NotebookCellKind, value: string, languageId: string) {
        this.kind = kind;
        this.value = value;
        this.languageId = languageId;
    }
}

export class NotebookData {
    cells: NotebookCellData[];
    metadata: Record<string, unknown> | undefined;

    constructor(cells: NotebookCellData[]) {
        this.cells = cells;
    }
}

export class NotebookEdit {
    range: NotebookRange;
    newCells: NotebookCellData[];
    newCellMetadata: Record<string, unknown> | undefined;
    newNotebookMetadata: Record<string, unknown> | undefined;

    constructor(range: NotebookRange, newCells: NotebookCellData[]) {
        this.range = range;
        this.newCells = newCells;
    }

    static replaceCells(range: NotebookRange, newCells: NotebookCellData[]): NotebookEdit {
        return new NotebookEdit(range, newCells);
    }

    static insertCells(index: number, newCells: NotebookCellData[]): NotebookEdit {
        return new NotebookEdit(new NotebookRange(index, index), newCells);
    }

    static deleteCells(range: NotebookRange): NotebookEdit {
        return new NotebookEdit(range, []);
    }

    static updateCellMetadata(index: number, newCellMetadata: Record<string, unknown>): NotebookEdit {
        const edit = new NotebookEdit(new NotebookRange(index, index), []);
        edit.newCellMetadata = newCellMetadata;
        return edit;
    }

    static updateNotebookMetadata(newNotebookMetadata: Record<string, unknown>): NotebookEdit {
        const edit = new NotebookEdit(new NotebookRange(0, 0), []);
        edit.newNotebookMetadata = newNotebookMetadata;
        return edit;
    }
}

export class NotebookCellStatusBarItem {
    text: string;
    alignment: NotebookCellStatusBarAlignment;
    command: unknown;
    tooltip: string | undefined;
    priority: number | undefined;
    accessibilityInformation: unknown;

    constructor(text: string, alignment: NotebookCellStatusBarAlignment) {
        this.text = text;
        this.alignment = alignment;
    }
}

export const notebookTypes = {
    NotebookCellKind,
    NotebookCellStatusBarAlignment,
    NotebookControllerAffinity,
    NotebookEditorRevealType,
    NotebookCellExecutionState,
    NotebookRange,
    NotebookCellOutputItem,
    NotebookCellOutput,
    NotebookCellData,
    NotebookData,
    NotebookEdit,
    NotebookCellStatusBarItem,
};

type ExecuteHandler = (cells: unknown[], notebook: unknown, controller: unknown) => unknown;

/** A notebook controller that keeps its settings. Tiny VSC has no notebook editor, so it never runs cells. */
function notebookController(id: string, notebookType: string, label: string, handler?: ExecuteHandler) {
    const selected = new EventEmitter<{ notebook: unknown; selected: boolean }>();
    return {
        id,
        notebookType,
        label,
        description: undefined as string | undefined,
        detail: undefined as string | undefined,
        supportedLanguages: undefined as string[] | undefined,
        supportsExecutionOrder: false,
        executeHandler: handler,
        interruptHandler: undefined as ((notebook: unknown) => unknown) | undefined,
        onDidChangeSelectedNotebooks: selected.event,
        updateNotebookAffinity: () => undefined,
        createNotebookCellExecution: () => {
            throw new Error('Tiny VSC has no notebook editor, so notebook cells cannot run');
        },
        dispose: () => selected.dispose(),
    };
}

/** The `vscode.notebooks` namespace. Registrations are kept and reported as ignored. */
export function createNotebooksNamespace(extensionId: string) {
    const ignore = (api: string) => reportIgnored(extensionId, `notebooks.${api}`);
    return {
        createNotebookController: (id: string, notebookType: string, label: string, handler?: ExecuteHandler) => {
            ignore('createNotebookController');
            return notebookController(id, notebookType, label, handler);
        },
        registerNotebookSerializer: () => {
            ignore('registerNotebookSerializer');
            return new Disposable(() => undefined);
        },
        registerNotebookCellStatusBarItemProvider: () => {
            ignore('registerNotebookCellStatusBarItemProvider');
            return new Disposable(() => undefined);
        },
        registerKernelSourceActionProvider: () => {
            ignore('registerKernelSourceActionProvider');
            return new Disposable(() => undefined);
        },
        createRendererMessaging: (rendererId: string) => {
            ignore('createRendererMessaging');
            return { rendererId, onDidReceiveMessage: new EventEmitter<unknown>().event, postMessage: () => Promise.resolve(false) };
        },
    };
}
