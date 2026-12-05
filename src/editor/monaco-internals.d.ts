// Monaco's public API has no way to fill its context submenus, so Tiny VSC uses these two internal modules.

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
