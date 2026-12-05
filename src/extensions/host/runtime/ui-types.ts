import type { Command } from './commands';
import { type MarkdownString, type ThemeColor, ThemeIcon } from './types';
import type { Uri } from './uri';

export enum TreeItemCollapsibleState {
    None = 0,
    Collapsed = 1,
    Expanded = 2,
}

export enum TreeItemCheckboxState {
    Unchecked = 0,
    Checked = 1,
}

export type IconPath = string | Uri | ThemeIcon | { light: string | Uri; dark: string | Uri };

export class TreeItem {
    label?: string | { label: string; highlights?: [number, number][] };
    id?: string;
    iconPath?: IconPath;
    description?: string | boolean;
    resourceUri?: Uri;
    tooltip?: string | MarkdownString;
    command?: Command;
    collapsibleState?: TreeItemCollapsibleState;
    contextValue?: string;
    accessibilityInformation?: { label: string; role?: string };
    checkboxState?: TreeItemCheckboxState;

    constructor(labelOrUri: string | { label: string } | Uri, collapsibleState: TreeItemCollapsibleState = TreeItemCollapsibleState.None) {
        if (typeof labelOrUri === 'string' || !('scheme' in labelOrUri)) this.label = labelOrUri;
        else this.resourceUri = labelOrUri;
        this.collapsibleState = collapsibleState;
    }
}

export enum StatusBarAlignment {
    Left = 1,
    Right = 2,
}

export enum ViewColumn {
    Active = -1,
    Beside = -2,
    One = 1,
    Two = 2,
    Three = 3,
    Four = 4,
    Five = 5,
    Six = 6,
    Seven = 7,
    Eight = 8,
    Nine = 9,
}

export enum ConfigurationTarget {
    Global = 1,
    Workspace = 2,
    WorkspaceFolder = 3,
}

export enum FileType {
    Unknown = 0,
    File = 1,
    Directory = 2,
    SymbolicLink = 64,
}

export enum FilePermission {
    Readonly = 1,
}

export enum FileChangeType {
    Changed = 1,
    Created = 2,
    Deleted = 3,
}

export class FileSystemError extends Error {
    readonly code: string;

    constructor(messageOrUri?: string | Uri, code = 'Unknown') {
        super(typeof messageOrUri === 'string' || messageOrUri === undefined ? (messageOrUri ?? code) : `${code}: ${messageOrUri.toString()}`);
        this.name = `${code} (FileSystemError)`;
        this.code = code;
    }

    static FileNotFound(messageOrUri?: string | Uri): FileSystemError {
        return new FileSystemError(messageOrUri, 'FileNotFound');
    }

    static FileExists(messageOrUri?: string | Uri): FileSystemError {
        return new FileSystemError(messageOrUri, 'FileExists');
    }

    static FileNotADirectory(messageOrUri?: string | Uri): FileSystemError {
        return new FileSystemError(messageOrUri, 'FileNotADirectory');
    }

    static FileIsADirectory(messageOrUri?: string | Uri): FileSystemError {
        return new FileSystemError(messageOrUri, 'FileIsADirectory');
    }

    static NoPermissions(messageOrUri?: string | Uri): FileSystemError {
        return new FileSystemError(messageOrUri, 'NoPermissions');
    }

    static Unavailable(messageOrUri?: string | Uri): FileSystemError {
        return new FileSystemError(messageOrUri, 'Unavailable');
    }
}

export enum ProgressLocation {
    SourceControl = 1,
    Window = 10,
    Notification = 15,
}

export enum TextEditorRevealType {
    Default = 0,
    InCenter = 1,
    InCenterIfOutsideViewport = 2,
    AtTop = 3,
}

export enum TextEditorSelectionChangeKind {
    Keyboard = 1,
    Mouse = 2,
    Command = 3,
}

export enum TextEditorCursorStyle {
    Line = 1,
    Block = 2,
    Underline = 3,
    LineThin = 4,
    BlockOutline = 5,
    UnderlineThin = 6,
}

export enum TextEditorLineNumbersStyle {
    Off = 0,
    On = 1,
    Relative = 2,
    Interval = 3,
}

export enum DecorationRangeBehavior {
    OpenOpen = 0,
    ClosedClosed = 1,
    OpenClosed = 2,
    ClosedOpen = 3,
}

export enum OverviewRulerLane {
    Left = 1,
    Center = 2,
    Right = 4,
    Full = 7,
}

export enum QuickPickItemKind {
    Separator = -1,
    Default = 0,
}

export enum ExtensionMode {
    Production = 1,
    Development = 2,
    Test = 3,
}

export enum ExtensionKind {
    UI = 1,
    Workspace = 2,
}

export enum UIKind {
    Desktop = 1,
    Web = 2,
}

export enum LogLevel {
    Off = 0,
    Trace = 1,
    Debug = 2,
    Info = 3,
    Warning = 4,
    Error = 5,
}

export enum TextDocumentSaveReason {
    Manual = 1,
    AfterDelay = 2,
    FocusOut = 3,
}

export enum TextDocumentChangeReason {
    Undo = 1,
    Redo = 2,
}

export enum ColorThemeKind {
    Light = 1,
    Dark = 2,
    HighContrast = 3,
    HighContrastLight = 4,
}

export enum TerminalLocation {
    Panel = 1,
    Editor = 2,
}

export enum EnvironmentVariableMutatorType {
    Replace = 1,
    Append = 2,
    Prepend = 3,
}

export enum CommentThreadCollapsibleState {
    Collapsed = 0,
    Expanded = 1,
}

export interface QuickInputButton {
    iconPath: IconPath;
    tooltip?: string;
}

export const QuickInputButtons: { readonly Back: QuickInputButton } = Object.freeze({ Back: { iconPath: new ThemeIcon('arrow-left'), tooltip: 'Back' } });

/** Marks telemetry data an extension vouches for. Tiny VSC sends no telemetry, so it only unwraps it into the local log. */
export class TelemetryTrustedValue<T = unknown> {
    readonly value: T;

    constructor(value: T) {
        this.value = value;
    }
}

export class FileDecoration {
    badge?: string;
    tooltip?: string;
    color?: ThemeColor;
    propagate?: boolean;

    constructor(badge?: string, tooltip?: string, color?: ThemeColor) {
        this.badge = badge;
        this.tooltip = tooltip;
        this.color = color;
    }

    static validate(decoration: FileDecoration): boolean {
        if (decoration.badge && [...decoration.badge].length > 2) throw new Error('The badge must have at most two characters');
        return true;
    }
}

export class TabInputText {
    constructor(readonly uri: Uri) {}
}

export class TabInputTextDiff {
    constructor(
        readonly original: Uri,
        readonly modified: Uri,
    ) {}
}

export class TabInputCustom {
    constructor(
        readonly uri: Uri,
        readonly viewType: string,
    ) {}
}

export class TabInputWebview {
    constructor(readonly viewType: string) {}
}

export class TabInputNotebook {
    constructor(
        readonly uri: Uri,
        readonly notebookType: string,
    ) {}
}

export class TabInputNotebookDiff {
    constructor(
        readonly original: Uri,
        readonly modified: Uri,
        readonly notebookType: string,
    ) {}
}

export class TabInputTerminal {}

export enum InputBoxValidationSeverity {
    Info = 1,
    Warning = 2,
    Error = 3,
}

export enum QuickInputButtonLocation {
    Title = 1,
    Inline = 2,
    Input = 3,
}

export enum TerminalExitReason {
    Unknown = 0,
    Shutdown = 1,
    Process = 2,
    User = 3,
    Extension = 4,
}

export enum TerminalShellExecutionCommandLineConfidence {
    Low = 0,
    Medium = 1,
    High = 2,
}

export class TerminalLink {
    startIndex: number;
    length: number;
    tooltip?: string;

    constructor(startIndex: number, length: number, tooltip?: string) {
        this.startIndex = startIndex;
        this.length = length;
        this.tooltip = tooltip;
    }
}

export class TerminalProfile {
    constructor(readonly options: object) {}
}

export enum PortAutoForwardAction {
    Notify = 1,
    OpenBrowser = 2,
    OpenPreview = 3,
    Silent = 4,
    Ignore = 5,
    OpenBrowserOnce = 6,
}

export class PortAttributes {
    constructor(readonly autoForwardAction: PortAutoForwardAction) {}
}
