import type { Location, MarkdownString, Position, Range } from './types';
import type { Uri } from './uri';

export enum TestRunProfileKind {
    Run = 1,
    Debug = 2,
    Coverage = 3,
}

export class TestTag {
    readonly id: string;

    constructor(id: string) {
        this.id = id;
    }
}

export class TestMessageStackFrame {
    label: string;
    uri: Uri | undefined;
    position: Position | undefined;

    constructor(label: string, uri?: Uri, position?: Position) {
        this.label = label;
        this.uri = uri;
        this.position = position;
    }
}

export class TestMessage {
    message: string | MarkdownString;
    expectedOutput: string | undefined;
    actualOutput: string | undefined;
    location: Location | undefined;
    contextValue: string | undefined;
    stackTrace: TestMessageStackFrame[] | undefined;

    constructor(message: string | MarkdownString) {
        this.message = message;
    }

    static diff(message: string | MarkdownString, expected: string, actual: string): TestMessage {
        const result = new TestMessage(message);
        result.expectedOutput = expected;
        result.actualOutput = actual;
        return result;
    }
}

export class TestCoverageCount {
    covered: number;
    total: number;

    constructor(covered: number, total: number) {
        this.covered = covered;
        this.total = total;
    }
}

export class BranchCoverage {
    executed: number | boolean;
    location: Position | Range | undefined;
    label: string | undefined;

    constructor(executed: number | boolean, location?: Position | Range, label?: string) {
        this.executed = executed;
        this.location = location;
        this.label = label;
    }
}

export class StatementCoverage {
    executed: number | boolean;
    location: Position | Range;
    branches: BranchCoverage[];

    constructor(executed: number | boolean, location: Position | Range, branches: BranchCoverage[] = []) {
        this.executed = executed;
        this.location = location;
        this.branches = branches;
    }
}

export class DeclarationCoverage {
    name: string;
    executed: number | boolean;
    location: Position | Range;

    constructor(name: string, executed: number | boolean, location: Position | Range) {
        this.name = name;
        this.executed = executed;
        this.location = location;
    }
}

function count(executed: (number | boolean)[]): TestCoverageCount {
    return new TestCoverageCount(executed.filter(Boolean).length, executed.length);
}

export class FileCoverage {
    uri: Uri;
    statementCoverage: TestCoverageCount;
    branchCoverage: TestCoverageCount | undefined;
    declarationCoverage: TestCoverageCount | undefined;
    includesTests: unknown[];

    constructor(uri: Uri, statementCoverage: TestCoverageCount, branchCoverage?: TestCoverageCount, declarationCoverage?: TestCoverageCount, includesTests: unknown[] = []) {
        this.uri = uri;
        this.statementCoverage = statementCoverage;
        this.branchCoverage = branchCoverage;
        this.declarationCoverage = declarationCoverage;
        this.includesTests = includesTests;
    }

    static fromDetails(uri: Uri, details: readonly (StatementCoverage | DeclarationCoverage)[]): FileCoverage {
        const statements = details.filter((d) => d instanceof StatementCoverage);
        const declarations = details.filter((d) => d instanceof DeclarationCoverage);
        const branches = statements.flatMap((s) => s.branches);
        return new FileCoverage(
            uri,
            count(statements.map((s) => s.executed)),
            branches.length ? count(branches.map((b) => b.executed)) : undefined,
            declarations.length ? count(declarations.map((d) => d.executed)) : undefined,
        );
    }
}

export class TestRunRequest<Item = unknown, Profile = unknown> {
    readonly include: readonly Item[] | undefined;
    readonly exclude: readonly Item[] | undefined;
    readonly profile: Profile | undefined;
    readonly continuous: boolean;
    readonly preserveFocus: boolean;

    constructor(include?: readonly Item[], exclude?: readonly Item[], profile?: Profile, continuous = false, preserveFocus = true) {
        this.include = include;
        this.exclude = exclude;
        this.profile = profile;
        this.continuous = continuous;
        this.preserveFocus = preserveFocus;
    }
}

export const testTypes = {
    TestRunProfileKind,
    TestTag,
    TestMessage,
    TestMessageStackFrame,
    TestCoverageCount,
    FileCoverage,
    StatementCoverage,
    BranchCoverage,
    DeclarationCoverage,
    TestRunRequest,
};
