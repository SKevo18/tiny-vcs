import './preferences.css';
import { registerKeybindingsEditor } from './keybindingsEditor';
import { registerSettingsEditor } from './settingsEditor';

/** The Settings editor and the Keyboard Shortcuts editor. */
export function register(): void {
    registerSettingsEditor();
    registerKeybindingsEditor();
}
