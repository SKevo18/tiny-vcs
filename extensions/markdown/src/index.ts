import './markdown.css';
import { registerDefaultKeybindings } from '@/lib/keybindings';
import { registerMarkdownPreview } from './markdown';

export function activate(): void {
    registerMarkdownPreview();
    registerDefaultKeybindings([
        { key: 'mod+k v', command: 'markdown.showPreviewToSide' },
        { key: 'mod+shift+v', command: 'markdown.showPreview', when: "editorLangId == 'markdown'" },
    ]);
}
