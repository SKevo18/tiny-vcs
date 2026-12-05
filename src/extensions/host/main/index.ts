import { registerExtensionRunner } from '../../registry';
import { forgetAllExtensions, forgetExtension, runExtension, watchLanguageEvents } from './activation';
import { installCommands, registerMonacoHostCommand } from './commands';
import { installConfiguration, watchConfiguration } from './configuration';
import { registerHostContributionPoints } from './contributions';
import { installDecorations } from './decorations';
import { installDocuments, sendOpenDocuments, watchDocuments } from './documents';
import { installEdits, registerApplyEditCommand } from './edits';
import { liveConnections, onHostCreated, onHostStarted, stopAllHosts, stopInHost } from './hosts';
import { installLanguages, watchDiagnosticModels } from './languages-more';
import { installTrees } from './tree-view';
import { installWindow } from './window';
import { installWorkspace } from './workspace';

export { ignoredApis } from './window';

let started = false;

/**
 * Runs installed VS Code extensions. Web extensions run in a Web Worker each, the others in one Node
 * process. Call before `startExtensions`.
 */
export function registerExtensionHosts(): void {
    if (started) return;
    started = true;
    for (const install of [installCommands, installConfiguration, installDecorations, installDocuments, installEdits, installLanguages, installTrees, installWindow, installWorkspace]) onHostCreated(install);
    onHostStarted(sendOpenDocuments);
    registerHostContributionPoints();
    registerMonacoHostCommand();
    registerApplyEditCommand();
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
