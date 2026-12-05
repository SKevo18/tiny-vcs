import './testing.css';
import { registerCommands } from '../../lib/commands';
import { showOutput } from '../output';
import { showSidebarView } from '../../workbench/layout';
import { registerSidebarView } from '../../workbench/views';
import { clearCoverage, coverageFiles, installCoverageGutter } from './coverage';
import { cancelRuns, hasProfile, OUTPUT_CHANNEL, PROFILE_COVERAGE, PROFILE_DEBUG, PROFILE_RUN, refresh, runningCount, runTests, testState } from './model';
import { TestingView } from './TestingView';

export { addFileCoverage } from './coverage';
export { addController, appendTestOutput, clearResults, removeController, runEnded, runStarted, setResult, setTree, updateController } from './model';
export type { ControllerHandlers, RunProfile, TestItemInfo, TestResult } from './model';

const VIEW_ID = 'workbench.view.testing';

let unregister: (() => void) | undefined;

function failedCount(): number {
    let count = 0;
    for (const controller of Object.values(testState.controllers)) {
        for (const [id, result] of Object.entries(controller.results)) if ((result.state === 'failed' || result.state === 'errored') && !controller.children[id]?.length) count++;
    }
    return count;
}

/** Shows the Testing side bar once an extension registers a test controller, like VS Code. */
export function ensureTestingView(): void {
    if (unregister) return;
    installCoverageGutter();
    const removeView = registerSidebarView({
        id: VIEW_ID,
        title: 'Testing',
        icon: 'beaker',
        order: 4,
        command: VIEW_ID,
        component: TestingView,
        badge: () => failedCount() || undefined,
        badgeTooltip: () => `${failedCount()} failed tests`,
        actions: [
            { icon: 'refresh', title: 'Refresh Tests', run: () => void refresh() },
            { icon: 'run-all', title: 'Run Tests', run: () => void runTests(PROFILE_RUN) },
            { icon: 'debug-alt', title: 'Debug Tests', hidden: () => !hasProfile(PROFILE_DEBUG), run: () => void runTests(PROFILE_DEBUG) },
            { icon: 'run-coverage', title: 'Run Tests with Coverage', hidden: () => !hasProfile(PROFILE_COVERAGE), run: () => void runTests(PROFILE_COVERAGE) },
            { icon: 'clear-all', title: 'Clear Coverage', hidden: () => coverageFiles().length === 0, run: clearCoverage },
            { icon: 'debug-stop', title: 'Cancel Test Run', hidden: () => runningCount() === 0, run: cancelRuns },
            { icon: 'output', title: 'Show Output', run: () => showOutput(OUTPUT_CHANNEL) },
        ],
    });
    const removeCommands = registerCommands([
        { id: VIEW_ID, title: 'Show Testing', category: 'View', run: () => showSidebarView(VIEW_ID) },
        { id: 'testing.runAll', title: 'Run All Tests', category: 'Test', run: () => runTests(PROFILE_RUN) },
        { id: 'testing.debugAll', title: 'Debug All Tests', category: 'Test', run: () => runTests(PROFILE_DEBUG) },
        { id: 'testing.coverageAll', title: 'Run All Tests with Coverage', category: 'Test', run: () => runTests(PROFILE_COVERAGE) },
        { id: 'testing.coverage.close', title: 'Clear Coverage', category: 'Test', run: clearCoverage },
        { id: 'testing.refreshTests', title: 'Refresh Tests', category: 'Test', run: refresh },
        { id: 'testing.cancelRun', title: 'Cancel Test Run', category: 'Test', run: cancelRuns },
        { id: 'testing.showMostRecentOutput', title: 'Show Output', category: 'Test', run: () => showOutput(OUTPUT_CHANNEL) },
    ]);
    unregister = () => {
        removeView();
        removeCommands();
        unregister = undefined;
    };
}

/** Hides the Testing side bar again when the last controller went away. */
export function dropTestingViewIfEmpty(): void {
    if (Object.keys(testState.controllers).length === 0) unregister?.();
}
