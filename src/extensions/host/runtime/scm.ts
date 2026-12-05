import type { Command } from './commands';
import { executeCommand } from './commands';
import { EventEmitter } from './events';
import { reportIgnored, rpc } from './host';
import { ThemeIcon } from './types';
import { Uri } from './uri';

/** One resource as the window renders it. */
export interface ScmResourceDto {
    path?: string;
    label: string;
    description?: string;
    tooltip?: string;
    strikeThrough: boolean;
    faded: boolean;
    icon?: string;
    contextValue?: string;
    hasCommand: boolean;
}

export interface ScmGroupDto {
    handle: number;
    id: string;
    label: string;
    hideWhenEmpty: boolean;
    contextValue?: string;
    resources: ScmResourceDto[];
}

export interface ScmCommandDto {
    title: string;
    tooltip?: string;
}

export interface ScmStateDto {
    count?: number;
    inputValue: string;
    inputPlaceholder: string;
    inputVisible: boolean;
    inputEnabled: boolean;
    acceptInputCommand?: ScmCommandDto;
    statusBarCommands: ScmCommandDto[];
    groups: ScmGroupDto[];
}

interface ResourceState {
    resourceUri: Uri;
    command?: Command;
    decorations?: { strikeThrough?: boolean; faded?: boolean; tooltip?: string; iconPath?: unknown };
    contextValue?: string;
}

const sourceControls = new Map<number, SourceControl>();
let nextHandle = 1;
let handlersInstalled = false;

function basename(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
}

function relativeFolder(root: Uri | undefined, uri: Uri): string | undefined {
    const parent = uri.path.slice(0, uri.path.lastIndexOf('/'));
    if (!root) return parent || undefined;
    const base = root.path.endsWith('/') ? root.path : `${root.path}/`;
    if (`${parent}/` === base) return undefined;
    return parent.startsWith(base) ? parent.slice(base.length) : parent;
}

function toResourceDto(root: Uri | undefined, state: ResourceState): ScmResourceDto {
    const uri = state.resourceUri;
    const icon = state.decorations?.iconPath;
    return {
        path: uri.scheme === 'file' ? uri.fsPath : undefined,
        label: basename(uri.path),
        description: relativeFolder(root, uri),
        tooltip: state.decorations?.tooltip,
        strikeThrough: state.decorations?.strikeThrough === true,
        faded: state.decorations?.faded === true,
        icon: icon instanceof ThemeIcon ? icon.id : undefined,
        contextValue: state.contextValue,
        hasCommand: state.command !== undefined,
    };
}

async function runCommand(command: Command | undefined, ...extra: unknown[]): Promise<void> {
    if (command) await executeCommand(command.command, ...(command.arguments ?? []), ...extra);
}

function installHandlers(): void {
    if (handlersInstalled) return;
    handlersInstalled = true;
    const host = rpc();
    host.handle('$scmSetInput', (handle: number, value: string) => sourceControls.get(handle)?.inputBox.receive(value));
    host.handle('$scmAcceptInput', (handle: number) => runCommand(sourceControls.get(handle)?.acceptInputCommand));
    host.handle('$scmStatusBarCommand', (handle: number, index: number) => runCommand(sourceControls.get(handle)?.statusBarCommands?.[index]));
    host.handle('$scmOpenResource', (handle: number, group: number, index: number) => runCommand(sourceControls.get(handle)?.group(group)?.resourceStates[index]?.command));
    host.handle('$scmMenuCommand', (handle: number, command: string, group?: number, resources?: number[]) => {
        const sc = sourceControls.get(handle);
        if (!sc) return undefined;
        const target = group === undefined ? undefined : sc.group(group);
        if (!target) return executeCommand(command, sc);
        if (!resources) return executeCommand(command, target);
        return executeCommand(command, ...resources.map((i) => target.resourceStates[i]).filter(Boolean));
    });
}

/** Defines plain properties on `target` whose assignment calls `changed`, so the window gets the new state. */
function observed<T extends object>(target: object, initial: T, changed: () => void): void {
    for (const key of Object.keys(initial) as (keyof T & string)[]) {
        let value = initial[key];
        Object.defineProperty(target, key, {
            enumerable: true,
            get: () => value,
            set: (next: T[keyof T & string]) => {
                value = next;
                changed();
            },
        });
    }
}

class SourceControlInputBox {
    declare value: string;
    declare placeholder: string;
    declare visible: boolean;
    declare enabled: boolean;
    validateInput: unknown;
    #silent = false;

    constructor(changed: () => void) {
        observed(this, { value: '', placeholder: '', visible: true, enabled: true }, () => this.#silent || changed());
    }

    showValidationMessage(): void {
        // Tiny VSC's input box has no validation messages, the extension's own checks still run on accept.
    }

    focus(): void {
        // The window keeps focus where the user put it.
    }

    /** Takes a value the user typed, without sending it back to the window. */
    receive(value: string): void {
        this.#silent = true;
        this.value = value;
        this.#silent = false;
    }
}

class SourceControlResourceGroup {
    readonly handle = nextHandle++;
    readonly id: string;
    declare label: string;
    declare hideWhenEmpty: boolean;
    declare contextValue: string | undefined;
    declare resourceStates: ResourceState[];
    readonly #disposed: (group: SourceControlResourceGroup) => void;

    constructor(id: string, label: string, changed: () => void, disposed: (group: SourceControlResourceGroup) => void) {
        this.id = id;
        this.#disposed = disposed;
        observed(this, { label, hideWhenEmpty: false, contextValue: undefined as string | undefined, resourceStates: [] as ResourceState[] }, changed);
    }

    dispose(): void {
        this.#disposed(this);
    }

    toDto(root: Uri | undefined): ScmGroupDto {
        return { handle: this.handle, id: this.id, label: this.label, hideWhenEmpty: this.hideWhenEmpty, contextValue: this.contextValue, resources: this.resourceStates.map((s) => toResourceDto(root, s)) };
    }
}

/** Mirrors an extension's source control into the window. Every change schedules one update with the full state. */
class SourceControl {
    readonly handle = nextHandle++;
    readonly id: string;
    readonly label: string;
    readonly rootUri: Uri | undefined;
    readonly inputBox: SourceControlInputBox;
    readonly onDidChangeSelection = new EventEmitter<boolean>().event;
    readonly selected = true;
    readonly #extensionId: string;
    readonly #groups: SourceControlResourceGroup[] = [];
    #count: number | undefined;
    #commitTemplate: string | undefined;
    #acceptInputCommand: Command | undefined;
    #statusBarCommands: Command[] | undefined;
    #quickDiffProvider: unknown;
    #scheduled = false;
    #disposed = false;

    constructor(extensionId: string, id: string, label: string, rootUri: Uri | undefined) {
        this.#extensionId = extensionId;
        this.id = id;
        this.label = label;
        this.rootUri = rootUri;
        this.inputBox = new SourceControlInputBox(() => this.#schedule());
        installHandlers();
        sourceControls.set(this.handle, this);
        rpc().notify('$scmRegister', this.handle, id, label, rootUri?.toString(), rootUri?.scheme === 'file' ? rootUri.fsPath : undefined);
        this.#schedule();
    }

    #schedule(): void {
        if (this.#scheduled || this.#disposed) return;
        this.#scheduled = true;
        queueMicrotask(() => {
            this.#scheduled = false;
            if (!this.#disposed) rpc().notify('$scmUpdate', this.handle, this.#toDto());
        });
    }

    #toDto(): ScmStateDto {
        const command = (c: Command): ScmCommandDto => ({ title: c.title, tooltip: c.tooltip });
        return {
            count: this.#count,
            inputValue: this.inputBox.value,
            inputPlaceholder: this.inputBox.placeholder,
            inputVisible: this.inputBox.visible,
            inputEnabled: this.inputBox.enabled,
            acceptInputCommand: this.#acceptInputCommand && command(this.#acceptInputCommand),
            statusBarCommands: (this.#statusBarCommands ?? []).map(command),
            groups: this.#groups.map((g) => g.toDto(this.rootUri)),
        };
    }

    group(handle: number): SourceControlResourceGroup | undefined {
        return this.#groups.find((g) => g.handle === handle);
    }

    get count(): number | undefined {
        return this.#count;
    }

    set count(value: number | undefined) {
        this.#count = value;
        this.#schedule();
    }

    get commitTemplate(): string | undefined {
        return this.#commitTemplate;
    }

    /** VS Code puts the template into an empty input box. */
    set commitTemplate(value: string | undefined) {
        this.#commitTemplate = value;
        if (value && !this.inputBox.value) this.inputBox.value = value;
    }

    get acceptInputCommand(): Command | undefined {
        return this.#acceptInputCommand;
    }

    set acceptInputCommand(value: Command | undefined) {
        this.#acceptInputCommand = value;
        this.#schedule();
    }

    get statusBarCommands(): Command[] | undefined {
        return this.#statusBarCommands;
    }

    set statusBarCommands(value: Command[] | undefined) {
        this.#statusBarCommands = value;
        this.#schedule();
    }

    get quickDiffProvider(): unknown {
        return this.#quickDiffProvider;
    }

    /** Tiny VSC's editor gutter shows only git changes, so the provider is kept but not asked. */
    set quickDiffProvider(value: unknown) {
        this.#quickDiffProvider = value;
        if (value) reportIgnored(this.#extensionId, 'scm.SourceControl.quickDiffProvider');
    }

    createResourceGroup(id: string, label: string): SourceControlResourceGroup {
        const group = new SourceControlResourceGroup(
            id,
            label,
            () => this.#schedule(),
            (g) => {
                const index = this.#groups.indexOf(g);
                if (index !== -1) this.#groups.splice(index, 1);
                this.#schedule();
            },
        );
        this.#groups.push(group);
        this.#schedule();
        return group;
    }

    dispose(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        sourceControls.delete(this.handle);
        rpc().notify('$scmDispose', this.handle);
    }
}

/** `vscode.scm` for one extension. */
export function createScmApi(extensionId: string) {
    return {
        createSourceControl: (id: string, label: string, rootUri?: Uri) => new SourceControl(extensionId, id, label, rootUri),
        /** The deprecated global input box, the one of the first source control this host created. */
        get inputBox() {
            return sourceControls.values().next().value?.inputBox;
        },
    };
}
