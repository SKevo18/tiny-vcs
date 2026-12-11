import { type Accessor, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from 'solid-js';
import type { PageProps } from '@/editor/pages';
import { confirm } from '@/workbench/dialog';
import { Button, ProgressBar, Toolbar } from '@/workbench/ui';
import { api, type Job, listField, paginate, repoPath, type WorkflowRun } from './api';
import { mutate } from './actions';
import { openExternal } from './markdown';
import { Avatar, StatusGlyph } from './rows';
import { ago, duration, runStatusIcon } from './status';
import { createLoader, type Loader, refreshTick } from './state';
import { pageVisible } from './visibility';

interface RunTarget {
    owner: string;
    repo: string;
    id: number;
}

interface LogLine {
    text: string;
    kind: 'group' | 'error' | 'warning' | 'command' | 'debug' | 'plain';
}

const ANSI = /\u001b\[[\d;?]*[A-Za-z]/g;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;
const MARKERS: [string, LogLine['kind']][] = [
    ['##[group]', 'group'],
    ['##[error]', 'error'],
    ['##[warning]', 'warning'],
    ['##[debug]', 'debug'],
    ['[command]', 'command'],
];

/** Splits a job log into lines without timestamps or ANSI codes, tagging GitHub's workflow markers. */
export function parseLog(log: string): LogLine[] {
    const lines: LogLine[] = [];
    for (const raw of log.split(/\r?\n/)) {
        const text = raw.replace(/^\uFEFF/, '').replace(TIMESTAMP, '').replaceAll(ANSI, '');
        if (text.startsWith('##[endgroup]')) continue;
        const marker = MARKERS.find(([prefix]) => text.startsWith(prefix));
        lines.push(marker ? { text: text.slice(marker[0].length), kind: marker[1] } : { text, kind: 'plain' });
    }
    while (lines.at(-1)?.text === '') lines.pop();
    return lines;
}

/** Steps and log of one job. The log loads again when another job is picked or the job's status changes. */
function LogView(props: { target: RunTarget; job: Job; visible: Accessor<boolean> }) {
    const logs = createLoader(
        createMemo(() => `${props.job.id}/${props.job.status}`),
        async (key) => parseLog(await api<string>(`${repoPath(props.target)}/actions/jobs/${key.split('/')[0]}/logs`)),
        undefined,
        props.visible,
    );
    let view!: HTMLDivElement;
    const reveal = (step: string) => {
        const index = (logs.data() ?? []).findIndex((l) => l.kind === 'group' && l.text.includes(step));
        view.querySelector(`[data-line="${index}"]`)?.scrollIntoView({ block: 'start' });
    };
    return (
        <div class="gh-job-detail">
            <div class="gh-steps">
                <For each={props.job.steps}>
                    {(step) => (
                        <div class="list-row gh-step-row" onClick={() => reveal(step.name.replace(/^Run /, ''))}>
                            <StatusGlyph status={runStatusIcon(step.status, step.conclusion)} />
                            <span class="gh-row-label">{step.name}</span>
                            <span class="gh-row-description">{duration(step.started_at, step.completed_at)}</span>
                        </div>
                    )}
                </For>
            </div>
            <div class="gh-log" ref={view}>
                <Switch>
                    <Match when={logs.error()}>{(error) => <div class="gh-log-message">{props.job.status === 'completed' ? error() : 'Logs are available once the job finishes.'}</div>}</Match>
                    <Match when={!logs.data()}>
                        <div class="gh-log-message">Loading logs...</div>
                    </Match>
                </Switch>
                <pre class="gh-log-text selectable">
                    <For each={logs.data()}>
                        {(line, index) => (
                            <div class={`gh-log-line gh-log-${line.kind}`} data-line={index()}>
                                <span class="gh-log-number">{index() + 1}</span>
                                {line.text}
                            </div>
                        )}
                    </For>
                </pre>
            </div>
        </div>
    );
}

async function runAction(target: RunTarget, action: 'rerun' | 'rerun-failed-jobs' | 'cancel', reload: () => void): Promise<void> {
    const text = { rerun: 'Re-run all jobs', 'rerun-failed-jobs': 'Re-run failed jobs', cancel: 'Cancel run' }[action];
    if (!(await confirm(`${text} of run ${target.id}?`, `This changes ${target.owner}/${target.repo} on GitHub.`, text))) return;
    const done = await mutate(text, () => api(`${repoPath(target)}/actions/runs/${target.id}/${action}`, { method: 'POST' }));
    if (done !== undefined) reload();
}

function RunHeader(props: { target: RunTarget; run: WorkflowRun; reload: () => void }) {
    const status = () => runStatusIcon(props.run.status, props.run.conclusion);
    const active = () => props.run.status !== 'completed';
    const failed = () => props.run.conclusion === 'failure' || props.run.conclusion === 'cancelled' || props.run.conclusion === 'timed_out';
    return (
        <div class="gh-page-header">
            <h1 class="gh-title selectable">
                <StatusGlyph status={status()} class="gh-title-icon" /> {props.run.display_title} <span class="gh-number">#{props.run.run_number}</span>
            </h1>
            <div class="gh-subtitle">
                <span class="gh-state-badge">{status().label}</span>
                <span>{props.run.name}</span>
                <span class="muted">{props.run.event}</span>
                <code class="gh-branch">{props.run.head_branch}</code>
                <code class="gh-sha">{props.run.head_sha.slice(0, 7)}</code>
                <Show when={props.run.triggering_actor ?? props.run.actor}>
                    {(actor) => (
                        <span class="gh-inline-user">
                            <Avatar url={actor().avatar_url} /> {actor().login}
                        </span>
                    )}
                </Show>
                <span class="muted">
                    {ago(props.run.run_started_at ?? props.run.created_at)}, took {duration(props.run.run_started_at ?? props.run.created_at, active() ? null : props.run.updated_at)}
                </span>
            </div>
            <Show when={props.run.head_commit?.message}>{(message) => <p class="gh-commit-message selectable">{message().split('\n')[0]}</p>}</Show>
            <div class="gh-header-actions">
                <Show when={active()} fallback={<Button secondary icon="debug-restart" onClick={() => void runAction(props.target, 'rerun', props.reload)}>Re-run All Jobs</Button>}>
                    <Button secondary icon="debug-stop" onClick={() => void runAction(props.target, 'cancel', props.reload)}>
                        Cancel Run
                    </Button>
                </Show>
                <Show when={!active() && failed()}>
                    <Button secondary icon="debug-rerun" onClick={() => void runAction(props.target, 'rerun-failed-jobs', props.reload)}>
                        Re-run Failed Jobs
                    </Button>
                </Show>
                <Button secondary icon="link-external" onClick={() => openExternal(props.run.html_url)}>
                    Open on GitHub
                </Button>
                <Toolbar actions={[{ icon: 'refresh', title: 'Refresh', run: props.reload }]} />
            </div>
        </div>
    );
}

function Jobs(props: { target: RunTarget; jobs: Loader<Job[]>; visible: Accessor<boolean> }) {
    const [selectedId, setSelectedId] = createSignal<number>();
    const selected = createMemo(() => {
        const jobs = props.jobs.data() ?? [];
        return jobs.find((j) => j.id === selectedId()) ?? jobs.find((j) => j.conclusion === 'failure') ?? jobs[0];
    });
    return (
        <div class="gh-run-body">
            <div class="gh-jobs">
                <h3>Jobs</h3>
                <Show when={props.jobs.error()}>{(error) => <p class="gh-error-text">{error()}</p>}</Show>
                <For each={props.jobs.data()}>
                    {(job) => (
                        <div class="list-row gh-job-row" classList={{ selected: selected()?.id === job.id }} onClick={() => setSelectedId(job.id)}>
                            <StatusGlyph status={runStatusIcon(job.status, job.conclusion)} />
                            <span class="gh-row-label">{job.name}</span>
                            <span class="gh-row-description">{duration(job.started_at, job.completed_at)}</span>
                        </div>
                    )}
                </For>
            </div>
            <Show when={selected()}>{(job) => <LogView target={props.target} job={job()} visible={props.visible} />}</Show>
        </div>
    );
}

export function RunPage(props: PageProps) {
    const target: RunTarget = { owner: String(props.props.owner), repo: String(props.props.repo), id: Number(props.props.id) };
    const [local, setLocal] = createSignal(0);
    const tick = () => refreshTick() + local();
    const base = `${repoPath(target)}/actions/runs/${target.id}`;
    const visible = () => pageVisible(props);
    const run = createLoader(() => target, () => api<WorkflowRun>(base), tick, visible);
    const jobs = createLoader(() => target, () => paginate<Job>(`${base}/jobs?per_page=100`, 500, listField<Job>('jobs')), tick, visible);
    const reload = () => setLocal((n) => n + 1);
    const timer = setInterval(() => visible() && run.data()?.status !== 'completed' && reload(), 10_000);
    onCleanup(() => clearInterval(timer));
    return (
        <div class="gh-page gh-run-page">
            <ProgressBar active={run.loading() || jobs.loading()} />
            <Switch>
                <Match when={run.error()}>{(error) => <p class="gh-error-text gh-page-message">{error()}</p>}</Match>
                <Match when={run.data()}>
                    {(data) => (
                        <>
                            <RunHeader target={target} run={data()} reload={reload} />
                            <Jobs target={target} jobs={jobs} visible={visible} />
                        </>
                    )}
                </Match>
                <Match when={true}>
                    <p class="muted gh-page-message">Loading workflow run...</p>
                </Match>
            </Switch>
        </div>
    );
}
