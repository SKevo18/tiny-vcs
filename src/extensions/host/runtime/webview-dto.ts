/** The options of a webview as the window applies them. Resource roots are file system paths. */
export interface WebviewOptionsDto {
    enableScripts: boolean;
    enableForms: boolean;
    enableCommandUris: boolean | string[];
    roots: string[];
}

/** Where a webview panel shows, as `WebviewPanel.viewColumn`, `active` and `visible` report it. */
export interface PanelViewStateDto {
    active: boolean;
    visible: boolean;
    viewColumn: number;
}

/** A webview panel the window opens in an editor tab. */
export interface CreatePanelDto {
    id: string;
    extensionId: string;
    viewType: string;
    title: string;
    viewColumn: number;
    preserveFocus: boolean;
    retainContextWhenHidden: boolean;
    options: WebviewOptionsDto;
    /** The file a custom editor shows, for the tab tooltip and Reopen With. */
    resource?: string;
}

/** The title bar text a webview view sets. */
export interface WebviewViewInfoDto {
    title?: string;
    description?: string;
    badge?: { value: number; tooltip: string };
}

/** A light and a dark icon file of a webview panel tab. */
export interface PanelIconDto {
    light: string;
    dark: string;
}
