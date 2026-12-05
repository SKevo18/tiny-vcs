import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { isTauri } from './rpc';

/**
 * Puts text on the clipboard. The desktop app goes through Tauri, because WebKit lets a page write the clipboard
 * only during a click and copies that first run git commands finish after it.
 */
export function copyToClipboard(text: string): Promise<void> {
    return isTauri ? writeText(text) : navigator.clipboard.writeText(text);
}
