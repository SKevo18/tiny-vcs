import type { RangeDto } from '../dto';
import { fromRange } from './convert';
import { type CancellationToken, CancellationTokenSource, Disposable, EventEmitter } from './events';
import { reportIgnored, rpc } from './host';
import { type FileCoverage, type TestMessage, TestRunProfileKind, TestRunRequest, type TestTag } from './test-types';
import { MarkdownString, Position, type Range } from './types';
import type { Uri } from './uri';

export type TestStateDto = 'queued' | 'running' | 'passed' | 'failed' | 'skipped' | 'errored';

export interface TestItemDto {
    id: string;
    parent: string | null;
    label: string;
    description?: string;
    sortText?: string;
    uri?: string;
    range?: RangeDto;
    error?: string;
    busy: boolean;
    canResolveChildren: boolean;
    tags: string[];
}

export interface TestProfileDto {
    id: number;
    label: string;
    kind: TestRunProfileKind;
    isDefault: boolean;
    hasConfigure: boolean;
}

export interface TestMessageDto {
    message: string;
    expected?: string;
    actual?: string;
    uri?: string;
    range?: RangeDto;
    stack?: { label: string; uri?: string; line?: number }[];
}

export type TestRunUpdateDto = { item: string; state: TestStateDto; duration?: number; messages?: TestMessageDto[] } | { output: string };

export class TestItemCollection implements Iterable<[string, TestItem]> {
    readonly #items = new Map<string, TestItem>();
    readonly #owner: TestItem | undefined;
    readonly #changed: () => void;

    constructor(owner: TestItem | undefined, changed: () => void) {
        this.#owner = owner;
        this.#changed = changed;
    }

    get size(): number {
        return this.#items.size;
    }

    replace(items: readonly TestItem[]): void {
        this.#items.clear();
        for (const item of items) this.#attach(item);
        this.#changed();
    }

    forEach(callback: (item: TestItem, collection: TestItemCollection) => unknown, thisArg?: unknown): void {
        for (const item of this.#items.values()) callback.call(thisArg, item, this);
    }

    add(item: TestItem): void {
        this.#attach(item);
        this.#changed();
    }

    #attach(item: TestItem) {
        item.parent = this.#owner;
        this.#items.set(item.id, item);
    }

    delete(id: string): void {
        if (this.#items.delete(id)) this.#changed();
    }

    get(id: string): TestItem | undefined {
        return this.#items.get(id);
    }

    [Symbol.iterator](): Iterator<[string, TestItem]> {
        return this.#items.entries();
    }
}

export class TestItem {
    readonly id: string;
    readonly uri: Uri | undefined;
    readonly children: TestItemCollection;
    parent: TestItem | undefined;
    readonly #changed: () => void;
    #label: string;
    #description: string | undefined;
    #sortText: string | undefined;
    #range: Range | undefined;
    #error: string | MarkdownString | undefined;
    #busy = false;
    #canResolveChildren = false;
    #tags: readonly TestTag[] = [];

    constructor(id: string, label: string, uri: Uri | undefined, changed: () => void) {
        this.id = id;
        this.#label = label;
        this.uri = uri;
        this.#changed = changed;
        this.children = new TestItemCollection(this, changed);
    }

    get label() {
        return this.#label;
    }
    set label(value: string) {
        this.#label = value;
        this.#changed();
    }
    get description() {
        return this.#description;
    }
    set description(value: string | undefined) {
        this.#description = value;
        this.#changed();
    }
    get sortText() {
        return this.#sortText;
    }
    set sortText(value: string | undefined) {
        this.#sortText = value;
        this.#changed();
    }
    get range() {
        return this.#range;
    }
    set range(value: Range | undefined) {
        this.#range = value;
        this.#changed();
    }
    get error() {
        return this.#error;
    }
    set error(value: string | MarkdownString | undefined) {
        this.#error = value;
        this.#changed();
    }
    get busy() {
        return this.#busy;
    }
    set busy(value: boolean) {
        this.#busy = value;
        this.#changed();
    }
    get canResolveChildren() {
        return this.#canResolveChildren;
    }
    set canResolveChildren(value: boolean) {
        this.#canResolveChildren = value;
        this.#changed();
    }
    get tags() {
        return this.#tags;
    }
    set tags(value: readonly TestTag[]) {
        this.#tags = value;
        this.#changed();
    }
}

const text = (value: string | MarkdownString) => (value instanceof MarkdownString ? value.value : value);

function messageDto(message: TestMessage): TestMessageDto {
    return {
        message: text(message.message),
        expected: message.expectedOutput,
        actual: message.actualOutput,
        uri: message.location?.uri.toString(),
        range: message.location ? fromRange(message.location.range) : undefined,
        stack: message.stackTrace?.map((frame) => ({ label: frame.label, uri: frame.uri?.toString(), line: frame.position?.line })),
    };
}

type RunHandler = (request: TestRunRequest, token: CancellationToken) => unknown;

class TestRunProfile {
    readonly controller: TestController;
    readonly kind: TestRunProfileKind;
    readonly id: number;
    readonly onDidChangeDefault = new EventEmitter<boolean>().event;
    #label: string;
    #isDefault: boolean;
    #configureHandler: (() => void) | undefined;
    runHandler: RunHandler;
    tag: TestTag | undefined;
    supportsContinuousRun: boolean;
    loadDetailedCoverage: ((run: TestRun, coverage: FileCoverage, token: CancellationToken) => unknown) | undefined;
    loadDetailedCoverageForTest: unknown;

    constructor(controller: TestController, id: number, label: string, kind: TestRunProfileKind, runHandler: RunHandler, isDefault: boolean, tag: TestTag | undefined, supportsContinuousRun: boolean) {
        this.controller = controller;
        this.id = id;
        this.#label = label;
        this.kind = kind;
        this.runHandler = runHandler;
        this.#isDefault = isDefault;
        this.tag = tag;
        this.supportsContinuousRun = supportsContinuousRun;
    }

    get label() {
        return this.#label;
    }
    set label(value: string) {
        this.#label = value;
        this.controller.profilesChanged();
    }
    get isDefault() {
        return this.#isDefault;
    }
    set isDefault(value: boolean) {
        this.#isDefault = value;
        this.controller.profilesChanged();
    }
    get configureHandler() {
        return this.#configureHandler;
    }
    set configureHandler(value: (() => void) | undefined) {
        this.#configureHandler = value;
        this.controller.profilesChanged();
    }

    dispose(): void {
        this.controller.removeProfile(this.id);
    }
}

let nextRun = 1;
const runs = new Map<number, TestRun>();
/** Tokens of the requests the window started, so runs made for them get cancelled with them. */
const requestTokens = new WeakMap<TestRunRequest, CancellationToken>();
/** Coverage of the last few runs, so the window can ask for a file's line details later. */
const coverageRuns = new Map<number, { run: TestRun; profile: TestRunProfile | undefined; files: FileCoverage[] }>();
const COVERAGE_RUNS_KEPT = 4;

export interface CoverageLineDto {
    line: number;
    endLine: number;
    covered: boolean;
}

function lineRange(location: Position | Range): { line: number; endLine: number } {
    return location instanceof Position ? { line: location.line, endLine: location.line } : { line: location.start.line, endLine: location.end.line };
}

async function coverageDetails(runId: number, fileIndex: number): Promise<CoverageLineDto[]> {
    const entry = coverageRuns.get(runId);
    const file = entry?.files[fileIndex];
    const load = entry?.profile?.loadDetailedCoverage;
    if (!entry || !file || !load) return [];
    const details = ((await load.call(entry.profile, entry.run, file, new CancellationTokenSource().token)) ?? []) as { executed: number | boolean; location: Position | Range }[];
    return details.map((d) => ({ ...lineRange(d.location), covered: Boolean(d.executed) }));
}

class TestRun {
    readonly name: string | undefined;
    readonly isPersisted: boolean;
    readonly token: CancellationToken;
    readonly #id = nextRun++;
    readonly #controller: TestController;
    readonly #source = new CancellationTokenSource();
    readonly #disposed = new EventEmitter<void>();
    readonly onDidDispose = this.#disposed.event;
    #updates: TestRunUpdateDto[] = [];
    #timer: ReturnType<typeof setTimeout> | undefined;
    #ended = false;
    readonly #profile: TestRunProfile | undefined;

    constructor(controller: TestController, request: TestRunRequest, name: string | undefined, persist: boolean) {
        this.#profile = request.profile instanceof TestRunProfile ? request.profile : undefined;
        this.#controller = controller;
        this.name = name;
        this.isPersisted = persist;
        this.token = this.#source.token;
        requestTokens.get(request)?.onCancellationRequested(() => this.#source.cancel());
        runs.set(this.#id, this);
        rpc().notify('$testRunStart', this.#id, controller.id, name ?? null);
    }

    cancel(): void {
        this.#source.cancel();
    }

    #push(update: TestRunUpdateDto) {
        if (this.#ended) return;
        this.#updates.push(update);
        this.#timer ??= setTimeout(() => this.#flush(), 30);
    }

    #flush() {
        clearTimeout(this.#timer);
        this.#timer = undefined;
        if (!this.#updates.length) return;
        this.#controller.flushTree();
        rpc().notify('$testRunUpdate', this.#id, this.#updates);
        this.#updates = [];
    }

    #state(test: TestItem, state: TestStateDto, duration?: number, messages?: TestMessage | readonly TestMessage[]) {
        const id = this.#controller.extId(test);
        if (id === undefined) return;
        const list = messages === undefined ? undefined : Array.isArray(messages) ? messages : [messages as TestMessage];
        this.#push({ item: id, state, duration, messages: list?.map(messageDto) });
    }

    enqueued(test: TestItem): void {
        this.#state(test, 'queued');
    }
    started(test: TestItem): void {
        this.#state(test, 'running');
    }
    skipped(test: TestItem): void {
        this.#state(test, 'skipped');
    }
    passed(test: TestItem, duration?: number): void {
        this.#state(test, 'passed', duration);
    }
    failed(test: TestItem, message: TestMessage | readonly TestMessage[], duration?: number): void {
        this.#state(test, 'failed', duration, message);
    }
    errored(test: TestItem, message: TestMessage | readonly TestMessage[], duration?: number): void {
        this.#state(test, 'errored', duration, message);
    }

    appendOutput(output: string): void {
        this.#push({ output });
    }

    addCoverage(coverage: FileCoverage): void {
        let entry = coverageRuns.get(this.#id);
        if (!entry) {
            entry = { run: this, profile: this.#profile, files: [] };
            coverageRuns.set(this.#id, entry);
            for (const id of [...coverageRuns.keys()].slice(0, -COVERAGE_RUNS_KEPT)) coverageRuns.delete(id);
        }
        const index = entry.files.push(coverage) - 1;
        const { covered, total } = coverage.statementCoverage;
        rpc().notify('$testRunCoverage', this.#id, this.#controller.id, index, coverage.uri.toString(), covered, total, entry.profile?.loadDetailedCoverage !== undefined);
    }

    end(): void {
        if (this.#ended) return;
        this.#flush();
        this.#ended = true;
        runs.delete(this.#id);
        rpc().notify('$testRunEnd', this.#id);
        this.#disposed.fire();
    }
}

const controllers = new Map<string, TestController>();
let nextProfile = 1;

class TestController {
    readonly id: string;
    readonly extensionId: string;
    readonly items: TestItemCollection;
    readonly #profiles = new Map<number, TestRunProfile>();
    readonly #ids = new WeakMap<TestItem, string>();
    readonly byExtId = new Map<string, TestItem>();
    #label: string;
    #resolveHandler: ((item: TestItem | undefined) => unknown) | undefined;
    #refreshHandler: ((token: CancellationToken) => unknown) | undefined;
    #dirty = false;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #profileTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(extensionId: string, id: string, label: string) {
        this.extensionId = extensionId;
        this.id = id;
        this.#label = label;
        this.items = new TestItemCollection(undefined, () => this.#changed());
        rpc().notify('$testsRegisterController', id, label);
    }

    get label() {
        return this.#label;
    }
    set label(value: string) {
        this.#label = value;
        rpc().notify('$testsControllerLabel', this.id, value);
    }
    get resolveHandler() {
        return this.#resolveHandler;
    }
    set resolveHandler(value: ((item: TestItem | undefined) => unknown) | undefined) {
        this.#resolveHandler = value;
    }
    get refreshHandler() {
        return this.#refreshHandler;
    }
    set refreshHandler(value: ((token: CancellationToken) => unknown) | undefined) {
        this.#refreshHandler = value;
        rpc().notify('$testsCanRefresh', this.id, value !== undefined);
    }

    #changed() {
        this.#dirty = true;
        this.#timer ??= setTimeout(() => this.flushTree(), 50);
    }

    extId(item: TestItem): string | undefined {
        this.flushTree();
        return this.#ids.get(item);
    }

    /** Sends the items reachable from `items` to the window, which keeps a copy for the Testing view. */
    flushTree(): void {
        clearTimeout(this.#timer);
        this.#timer = undefined;
        if (!this.#dirty) return;
        this.#dirty = false;
        this.byExtId.clear();
        const out: TestItemDto[] = [];
        const walk = (collection: TestItemCollection, parent: string | null) => {
            for (const [, item] of collection) {
                const id = `${parent ?? this.id}\0${item.id}`;
                this.#ids.set(item, id);
                this.byExtId.set(id, item);
                out.push({
                    id,
                    parent,
                    label: item.label,
                    description: item.description,
                    sortText: item.sortText,
                    uri: item.uri?.toString(),
                    range: item.range ? fromRange(item.range) : undefined,
                    error: item.error === undefined ? undefined : text(item.error),
                    busy: item.busy,
                    canResolveChildren: item.canResolveChildren,
                    tags: item.tags.map((t) => t.id),
                });
                walk(item.children, id);
            }
        };
        walk(this.items, null);
        rpc().notify('$testsTree', this.id, out);
    }

    profilesChanged(): void {
        this.#profileTimer ??= setTimeout(() => {
            this.#profileTimer = undefined;
            const dtos = [...this.#profiles.values()].map((p): TestProfileDto => ({ id: p.id, label: p.label, kind: p.kind, isDefault: p.isDefault, hasConfigure: p.configureHandler !== undefined }));
            rpc().notify('$testsProfiles', this.id, dtos);
        }, 0);
    }

    removeProfile(id: number): void {
        if (this.#profiles.delete(id)) this.profilesChanged();
    }

    profile(id: number): TestRunProfile | undefined {
        return this.#profiles.get(id);
    }

    createTestItem(id: string, label: string, uri?: Uri): TestItem {
        return new TestItem(id, label, uri, () => this.#changed());
    }

    createRunProfile(label: string, kind: TestRunProfileKind, runHandler: RunHandler, isDefault = false, tag?: TestTag, supportsContinuousRun = false): TestRunProfile {
        const profile = new TestRunProfile(this, nextProfile++, label, kind, runHandler, isDefault, tag, supportsContinuousRun);
        this.#profiles.set(profile.id, profile);
        this.profilesChanged();
        return profile;
    }

    createTestRun(request: TestRunRequest, name?: string, persist = true): TestRun {
        return new TestRun(this, request, name, persist);
    }

    invalidateTestResults(items?: TestItem | readonly TestItem[]): void {
        const list = items === undefined ? undefined : Array.isArray(items) ? items : [items as TestItem];
        rpc().notify('$testsInvalidate', this.id, list?.flatMap((item) => this.extId(item) ?? []) ?? null);
    }

    dispose(): void {
        controllers.delete(this.id);
        rpc().notify('$testsUnregisterController', this.id);
    }
}

const requests = new Map<number, CancellationTokenSource>();

async function runRequest(controllerId: string, profileId: number, include: string[] | null, exclude: string[], requestId: number): Promise<void> {
    const controller = controllers.get(controllerId);
    const profile = controller?.profile(profileId);
    if (!controller || !profile) return;
    controller.flushTree();
    const items = (ids: string[]) => ids.flatMap((id) => controller.byExtId.get(id) ?? []);
    const request = new TestRunRequest(include ? items(include) : undefined, items(exclude), profile, false, true);
    const source = new CancellationTokenSource();
    requests.set(requestId, source);
    requestTokens.set(request, source.token);
    try {
        await profile.runHandler(request, source.token);
    } finally {
        requests.delete(requestId);
    }
}

async function resolve(controllerId: string, itemId: string | null): Promise<void> {
    const controller = controllers.get(controllerId);
    if (!controller?.resolveHandler) return;
    controller.flushTree();
    const item = itemId === null ? undefined : controller.byExtId.get(itemId);
    if (itemId !== null && !item) return;
    await controller.resolveHandler(item);
    controller.flushTree();
}

let installed = false;

function installTestHandlers(): void {
    if (installed) return;
    installed = true;
    const host = rpc();
    host.handle('$testsResolve', resolve);
    host.handle('$testsRefresh', async (controllerId: string) => {
        const controller = controllers.get(controllerId);
        await controller?.refreshHandler?.(new CancellationTokenSource().token);
        controller?.flushTree();
    });
    host.handle('$testsRun', runRequest);
    host.handle('$testsCancel', (requestId: number) => requests.get(requestId)?.cancel());
    host.handle('$testRunCancel', (runId: number) => runs.get(runId)?.cancel());
    host.handle('$testsConfigure', (controllerId: string, profileId: number) => controllers.get(controllerId)?.profile(profileId)?.configureHandler?.());
    host.handle('$testsCoverageDetails', coverageDetails);
}

/** The `vscode.tests` namespace for one extension. */
export function createTestsNamespace(extensionId: string) {
    return {
        createTestController: (id: string, label: string) => {
            installTestHandlers();
            if (controllers.has(id)) throw new Error(`Attempt to insert a duplicate controller with ID "${id}"`);
            const controller = new TestController(extensionId, id, label);
            controllers.set(id, controller);
            return controller;
        },
        registerTestFollowupProvider: () => {
            reportIgnored(extensionId, 'tests.registerTestFollowupProvider');
            return new Disposable(() => undefined);
        },
    };
}
