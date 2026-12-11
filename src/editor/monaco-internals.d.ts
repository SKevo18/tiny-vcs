// Monaco's public API cannot fill its context submenus or limit undo history, so Tiny VSC uses these internal modules.

declare module 'monaco-editor/platform/contextkey/common/contextkey.js' {
    /** A parsed `when` clause. */
    export interface ContextKeyExpression {
        serialize(): string;
    }
    export const ContextKeyExpr: {
        deserialize(serialized: string | null | undefined): ContextKeyExpression | undefined;
    };
}

declare module 'monaco-editor/platform/actions/common/actions.js' {
    import type { IDisposable } from 'monaco-editor';
    import type { ContextKeyExpression } from 'monaco-editor/platform/contextkey/common/contextkey.js';

    export class MenuId {
        /** The editor context menu's Copy As submenu, shown once it has items. */
        static readonly EditorContextCopy: MenuId;
    }

    export interface IMenuItem {
        command: { id: string; title: string; precondition?: ContextKeyExpression };
        when?: ContextKeyExpression;
        group?: string;
        order?: number;
    }

    export const MenuRegistry: {
        appendMenuItem(id: MenuId, item: IMenuItem): IDisposable;
    };
}

declare module 'monaco-editor/platform/undoRedo/common/undoRedo.js' {
    import type { Uri } from 'monaco-editor';

    /** Names a service, typed by the service it names. */
    export interface ServiceIdentifier<T> {
        readonly service?: T;
    }

    /** The undo steps of one file. Monaco keeps these private, so every field may change between versions. */
    export interface ResourceEditStack {
        _past: { readonly type: number }[];
        locked: boolean;
        versionId: number;
    }

    export interface UndoRedoService {
        getUriComparisonKey(resource: Uri): string;
        /** Private in Monaco, so it may go away. */
        readonly _editStacks?: Map<string, ResourceEditStack>;
    }

    export const IUndoRedoService: ServiceIdentifier<UndoRedoService>;
}

declare module 'monaco-editor/editor/standalone/browser/standaloneServices.js' {
    import type { ServiceIdentifier } from 'monaco-editor/platform/undoRedo/common/undoRedo.js';

    export const StandaloneServices: {
        get<T>(id: ServiceIdentifier<T>): T;
    };
}
