import { createEffect, createSignal, For, on, Show } from 'solid-js';
import type { PageProps } from '@/editor/pages';
import { branches, gitRaw, type LanguageStats, type RepoStats } from '@ext/git/src/api';
import { errorMessage, formatNumber } from '@/lib/format';
import { basename } from '@/lib/paths';
import { showQuickPick } from '@/workbench/quickinput';
import { Codicon, EmptyState, ProgressBar } from '@/workbench/ui';
import { ContributorsOverTime, Punchcard } from './activity';
import { ContributionCalendar } from './calendar';
import { loadLanguages, loadStats, MAX_COMMITS, TIME_RANGES, type TimeRange } from './data';
import { TooltipProvider } from './primitives';
import { ContributionIndex, Hotspots, Languages, SummaryCards } from './tables';
import { CodeChurn, CommitsOverTime } from './timeline';

/** Short name of the checked out branch, or the abbreviated commit when HEAD is detached. */
async function currentBranch(repo: string): Promise<string> {
    const branch = await gitRaw(repo, ['symbolic-ref', '--short', '-q', 'HEAD']);
    if (branch.code === 0) return branch.stdout.trim();
    return (await gitRaw(repo, ['rev-parse', '--short', 'HEAD'])).stdout.trim();
}

async function pickRevision(repo: string, current: string, headLabel: string): Promise<string | undefined> {
    const local = (await branches(repo)).filter((b) => !b.remote);
    const items = [
        { label: 'HEAD', description: headLabel ? `current branch ${headLabel}` : 'current checkout', icon: 'target', rev: '', picked: current === '' },
        ...local.map((b) => ({ label: b.name, description: b.subject, icon: 'git-branch', rev: b.name, picked: current === b.name })),
    ];
    const picked = await showQuickPick({ title: 'Insights for Branch', placeholder: 'Select a branch to analyze', items, matchOnDescription: true, activeIndex: Math.max(0, items.findIndex((i) => i.picked)) });
    return picked?.rev;
}

function Header(props: {
    repo: string;
    revLabel: string;
    range: TimeRange;
    loading: boolean;
    onPickRev: () => void;
    onRange: (range: TimeRange) => void;
    onRefresh: () => void;
}) {
    return (
        <header class="insights-header">
            <div class="insights-title">
                <Codicon name="repo" />
                <span class="insights-repo-name" title={props.repo}>
                    {basename(props.repo)}
                </span>
                <button type="button" class="insights-rev" title="Select a branch to analyze" onClick={() => props.onPickRev()}>
                    <Codicon name="git-branch" />
                    <span>{props.revLabel}</span>
                    <Codicon name="chevron-down" />
                </button>
            </div>
            <div class="insights-segmented" role="radiogroup" aria-label="Time range">
                <For each={TIME_RANGES}>
                    {(range) => (
                        <button type="button" role="radio" aria-checked={props.range.id === range.id} classList={{ active: props.range.id === range.id }} onClick={() => props.onRange(range)}>
                            {range.label}
                        </button>
                    )}
                </For>
            </div>
            <button type="button" class="action-button" title="Refresh" aria-label="Refresh" disabled={props.loading} onClick={() => props.onRefresh()}>
                <Codicon name="refresh" />
            </button>
        </header>
    );
}

function Report(props: { stats: RepoStats; languages: LanguageStats[] | undefined; repo: string; stale: boolean }) {
    return (
        <div class="insights-report" classList={{ stale: props.stale }}>
            <Show when={props.stats.truncated}>
                <div class="insights-banner">
                    <Codicon name="info" /> Only the latest {formatNumber(MAX_COMMITS)} commits were analyzed. Pick a shorter time range for complete numbers.
                </div>
            </Show>
            <SummaryCards stats={props.stats} />
            <ContributionCalendar stats={props.stats} />
            <ContributionIndex stats={props.stats} />
            <CommitsOverTime stats={props.stats} />
            <CodeChurn stats={props.stats} />
            <ContributorsOverTime stats={props.stats} />
            <Punchcard stats={props.stats} />
            <div class="insights-columns">
                <Hotspots stats={props.stats} repo={props.repo} />
                <Languages languages={props.languages} />
            </div>
        </div>
    );
}

export function InsightsPage(props: PageProps) {
    const repo = () => (typeof props.props.repo === 'string' ? props.props.repo : '');
    const [rev, setRev] = createSignal('');
    const [range, setRange] = createSignal(TIME_RANGES[0]);
    const [stats, setStats] = createSignal<RepoStats>();
    const [langs, setLangs] = createSignal<LanguageStats[]>();
    const [loading, setLoading] = createSignal(false);
    const [error, setError] = createSignal<string>();
    const [head, setHead] = createSignal('');
    let generation = 0;

    const load = async (refresh: boolean) => {
        const current = ++generation;
        setLoading(true);
        setError(undefined);
        void currentBranch(repo()).then(setHead, () => setHead(''));
        void loadLanguages(repo(), refresh).then(
            (result) => current === generation && setLangs(result),
            // The language breakdown is optional. The section shows its empty state instead.
            () => current === generation && setLangs([]),
        );
        try {
            const result = await loadStats(repo(), rev(), range().since, refresh);
            if (current === generation) setStats(result);
        } catch (err) {
            if (current === generation) setError(errorMessage(err));
        } finally {
            if (current === generation) setLoading(false);
        }
    };
    createEffect(on([repo, rev, range], () => void load(false)));

    const revLabel = () => rev() || head() || 'HEAD';
    const pickRev = async () => {
        const picked = await pickRevision(repo(), rev(), head());
        if (picked !== undefined) setRev(picked);
    };
    return (
        <TooltipProvider>
            <div class="insights-page">
                <Header repo={repo()} revLabel={revLabel()} range={range()} loading={loading()} onPickRev={() => void pickRev()} onRange={setRange} onRefresh={() => void load(true)} />
                <ProgressBar active={loading()} />
                <div class="insights-body">
                    <Show when={error()}>
                        {(message) => (
                            <div class="insights-banner error">
                                <Codicon name="error" /> {message()}
                            </div>
                        )}
                    </Show>
                    <Show
                        when={stats()}
                        fallback={
                            <Show when={!error()}>
                                <EmptyState>Analyzing the history of {basename(repo())}...</EmptyState>
                            </Show>
                        }
                    >
                        {(data) => (
                            <Show when={data().totals.commits > 0} fallback={<EmptyState>No commits on {revLabel()} in this time range.</EmptyState>}>
                                <Report stats={data()} languages={langs()} repo={repo()} stale={loading()} />
                            </Show>
                        )}
                    </Show>
                </div>
            </div>
        </TooltipProvider>
    );
}
