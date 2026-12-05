import { addController, addFileCoverage, appendTestOutput, clearResults, dropTestingViewIfEmpty, ensureTestingView, removeController, runEnded, runStarted, setResult, setTree, updateController } from '../../../contrib/testing';
import type { CoverageLineDto, TestItemDto, TestProfileDto, TestRunUpdateDto } from '../runtime/tests';
import type { HostConnection } from './connection';

let nextRequest = 1;

interface ActiveRun {
    key: string;
    id: number;
}

export function installTests(connection: HostConnection): void {
    const key = (controllerId: string) => `${connection.id}:${controllerId}`;
    const controllers = new Set<string>();
    const runs = new Map<number, ActiveRun>();
    const requests = new Map<number, string>();
    const remove = (controllerId: string) => {
        controllers.delete(controllerId);
        removeController(key(controllerId));
        dropTestingViewIfEmpty();
    };
    connection.rpc.handle('$testsRegisterController', (controllerId: string, label: string) => {
        controllers.add(controllerId);
        addController(key(controllerId), label, {
            resolve: (itemId) => connection.rpc.request('$testsResolve', controllerId, itemId),
            refresh: () => connection.rpc.request('$testsRefresh', controllerId),
            run: async (profileId, include, exclude) => {
                const requestId = nextRequest++;
                requests.set(requestId, controllerId);
                try {
                    await connection.rpc.request('$testsRun', controllerId, profileId, include, exclude, requestId);
                } finally {
                    requests.delete(requestId);
                }
            },
            cancel: () => {
                for (const [requestId, owner] of requests) if (owner === controllerId) connection.rpc.notify('$testsCancel', requestId);
                for (const run of runs.values()) if (run.key === key(controllerId)) connection.rpc.notify('$testRunCancel', run.id);
            },
            configure: (profileId) => connection.rpc.notify('$testsConfigure', controllerId, profileId),
        });
        ensureTestingView();
    });
    connection.rpc.handle('$testsUnregisterController', remove);
    connection.rpc.handle('$testsControllerLabel', (controllerId: string, label: string) => updateController(key(controllerId), { label }));
    connection.rpc.handle('$testsCanRefresh', (controllerId: string, canRefresh: boolean) => updateController(key(controllerId), { canRefresh }));
    connection.rpc.handle('$testsProfiles', (controllerId: string, profiles: TestProfileDto[]) => updateController(key(controllerId), { profiles }));
    connection.rpc.handle('$testsTree', (controllerId: string, items: TestItemDto[]) => setTree(key(controllerId), items));
    connection.rpc.handle('$testsInvalidate', (controllerId: string, items: string[] | null) => clearResults(key(controllerId), items));
    connection.rpc.handle('$testRunStart', (runId: number, controllerId: string, name: string | null) => {
        runs.set(runId, { key: key(controllerId), id: runId });
        runStarted(name);
    });
    connection.rpc.handle('$testRunUpdate', (runId: number, updates: TestRunUpdateDto[]) => {
        const run = runs.get(runId);
        if (!run) return;
        for (const update of updates) {
            if ('output' in update) appendTestOutput(update.output);
            else setResult(run.key, update.item, { state: update.state, duration: update.duration, messages: update.messages });
        }
    });
    connection.rpc.handle('$testRunEnd', (runId: number) => {
        if (runs.delete(runId)) runEnded();
    });
    connection.rpc.handle('$testRunCoverage', (runId: number, _controllerId: string, index: number, uri: string, covered: number, total: number, hasDetails: boolean) =>
        addFileCoverage({ run: `${connection.id}:${runId}`, uri, covered, total, load: hasDetails ? () => connection.rpc.request<CoverageLineDto[]>('$testsCoverageDetails', runId, index) : undefined }),
    );
    connection.onDispose(() => {
        for (let i = 0; i < runs.size; i++) runEnded();
        runs.clear();
        for (const controllerId of [...controllers]) remove(controllerId);
    });
}
