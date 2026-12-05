import './intellij.css';
import { registerBetterComments } from './betterComments';
import { registerBookmarks } from './bookmarks';
import { registerLocalHistory } from './localHistory';
import { registerScratchFiles } from './scratch';
import { registerTodoPanel } from './todo';

export function activate(): void {
    registerLocalHistory();
    registerTodoPanel();
    registerBetterComments();
    registerBookmarks();
    registerScratchFiles();
}
