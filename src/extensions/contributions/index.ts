import { registerContributionPoint, registerExtensionSource } from '../registry';
import { listInstalledExtensions } from '../management';
import { applyConfiguration, applyConfigurationDefaults, applyKeybindings } from './configuration';
import { applyDebuggers } from './debuggers';
import { applyGrammars, applyLanguages } from './languages';
import { applySnippets } from './snippets';
import { applyThemes } from './themes';

/**
 * Registers the declarative VS Code contribution points and the installed extensions folder as an
 * extension source. Call before `startExtensions`.
 */
export function installContributionPoints(): void {
    registerContributionPoint('languages', applyLanguages);
    registerContributionPoint('grammars', applyGrammars);
    registerContributionPoint('snippets', applySnippets);
    registerContributionPoint('themes', applyThemes);
    registerContributionPoint('configuration', applyConfiguration);
    registerContributionPoint('configurationDefaults', applyConfigurationDefaults);
    registerContributionPoint('keybindings', applyKeybindings);
    registerContributionPoint('debuggers', applyDebuggers);
    registerExtensionSource(listInstalledExtensions);
}
