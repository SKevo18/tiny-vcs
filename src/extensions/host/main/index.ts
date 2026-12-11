import { registerExtensionRunner } from '../../registry';
import { forgetAllExtensions, forgetExtension, runExtension, watchLanguageEvents } from './activation';
import { installAuthentication } from './authentication';
import { installCommands, registerMonacoHostCommand } from './commands';
import { installConfiguration, watchConfiguration } from './configuration';
import { registerHostContributionPoints } from './contributions';
import { installDebug } from './debug';
import { installDecorations } from './decorations';
import { installDocuments, sendOpenDocuments, watchDocuments } from './documents';
import { installEdits, registerApplyEditCommand } from './edits';
import { installFileDecorations, registerFileDecorations } from './file-decorations';
import { installGitApi } from './git-api';
import { liveConnections, onHostCreated, onHostStarted, stopAllHosts, stopInHost } from './hosts';
import { installLanguages, watchDiagnosticModels } from './languages-more';
import { installScm } from './scm';
import { installTasks } from './tasks';
import { installTelemetry, registerTelemetryLog } from './telemetry';
import { installTests } from './tests';
import { installTrees } from './tree-view';
import { installWebviews } from './webview';
import { installCustomEditors, registerCustomEditors } from './webview-custom';
import { installWebviewPanels } from './webview-panels';
import { installWebviewViews } from './webview-views';
import { installWindow } from './window';
import { installWorkspace } from './workspace';

export { ignoredApis } from './window';

let started = false;

/**
 * Runs installed VS Code extensions. Extensions with a `main` entry share one Node process, browser-only ones
 * run in a Web Worker each. Call before `startExtensions`.
 */
export function registerExtensionHosts(): void {
    if (started) return;
    started = true;
    for (const install of [installCommands, installConfiguration, installDebug, installDecorations, installDocuments, installEdits, installFileDecorations, installLanguages, installTasks, installTelemetry, installTests, installTrees, installWindow, installWorkspace]) onHostCreated(install);
    for (const install of [installAuthentication, installGitApi, installScm]) onHostCreated(install);
    for (const install of [installWebviews, installWebviewViews, installWebviewPanels, installCustomEditors]) onHostCreated(install);
    onHostStarted(sendOpenDocuments);
    registerHostContributionPoints();
    registerCustomEditors();
    registerMonacoHostCommand();
    registerApplyEditCommand();
    registerTelemetryLog();
    registerFileDecorations();
    watchDocuments();
    watchDiagnosticModels();
    watchLanguageEvents();
    watchConfiguration(liveConnections);
    registerExtensionRunner({
        run: runExtension,
        stop: (extension) => {
            forgetExtension(extension.id);
            return stopInHost(extension);
        },
        stopAll: () => {
            forgetAllExtensions();
            return stopAllHosts();
        },
    });
}
