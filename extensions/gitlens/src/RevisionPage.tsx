import * as monaco from 'monaco-editor';
import { onCleanup, onMount } from 'solid-js';
import { ensureHighlighting } from '@/editor/highlight';
import { languageForPath } from '@/editor/languages';
import { editorOptions } from '@/editor/options';
import type { PageProps } from '@/editor/pages';
import { show } from '@ext/git/src/api';
import { errorMessage } from '@/lib/format';
import { notify } from '@/workbench/notifications';

let revisionCounter = 0;

/** Read-only editor with a file as it was at a revision. */
export function RevisionPage(props: PageProps) {
    let host!: HTMLDivElement;
    const repo = String(props.props.repo);
    const rev = String(props.props.rev);
    const path = String(props.props.path);
    onMount(() => {
        const language = languageForPath(path);
        revisionCounter += 1;
        const model = monaco.editor.createModel('', language, monaco.Uri.from({ scheme: 'git-revision', path: `/${revisionCounter}/${rev}/${path}` }));
        const editor = monaco.editor.create(host, { ...editorOptions(language), model, readOnly: true, automaticLayout: true });
        void Promise.all([show(repo, rev, path), ensureHighlighting(language)])
            .then(([shown]) => model.setValue(shown.exists ? (shown.binary ? '(binary file)' : shown.content) : `(${path} does not exist at ${rev})`))
            .catch((err: unknown) => notify.error(`Git: ${errorMessage(err)}`));
        onCleanup(() => {
            editor.dispose();
            model.dispose();
        });
    });
    return <div class="gitlens-revision" ref={host} />;
}
