/**
 * The parts of an extension manifest Tiny VSC reads. The format is VS Code's `package.json`, so built-in
 * extensions and extensions from Open VSX or a `.vsix` share one shape.
 */
export interface ExtensionManifest {
    name: string;
    publisher: string;
    version: string;
    displayName?: string;
    description?: string;
    icon?: string;
    categories?: string[];
    engines?: Record<string, string>;
    /** Node entry point, run by the Node extension host. Built-in extensions point it at their TypeScript entry. */
    main?: string;
    /** Web entry point, run by the Web Worker extension host. */
    browser?: string;
    activationEvents?: string[];
    /** Extensions that must be enabled and activated first, as `publisher.name`. */
    extensionDependencies?: string[];
    contributes?: Record<string, unknown>;
    repository?: string | { url: string };
}

/** The extension id, `publisher.name` in lowercase like VS Code. */
export function extensionId(manifest: Pick<ExtensionManifest, 'publisher' | 'name'>): string {
    return `${manifest.publisher}.${manifest.name}`.toLowerCase();
}
