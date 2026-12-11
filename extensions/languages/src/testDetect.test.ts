import { describe, expect, test } from 'bun:test';
import { cargoPackageName, debugConfig, findTests, jsRunnerFor, rustLocation, testAtLine, testLanguage, testRun } from './testDetect';

const names = (items: { name: string }[]) => items.map((i) => i.name);

describe('testLanguage', () => {
    test('matches test files by naming convention', () => {
        expect(testLanguage('go', 'db_test.go')).toBe('go');
        expect(testLanguage('go', 'db.go')).toBeUndefined();
        expect(testLanguage('python', 'test_api.py')).toBe('python');
        expect(testLanguage('python', 'api_test.py')).toBe('python');
        expect(testLanguage('python', 'api.py')).toBeUndefined();
        expect(testLanguage('typescript', 'paths.test.ts')).toBe('js');
        expect(testLanguage('typescriptreact', 'App.spec.tsx')).toBe('js');
        expect(testLanguage('typescript', 'paths.ts')).toBeUndefined();
        expect(testLanguage('php', 'UserTest.php')).toBe('php');
        expect(testLanguage('php', 'User.php')).toBeUndefined();
    });
});

describe('findTests', () => {
    test('go finds tests, benchmarks and fuzz targets but not helpers', () => {
        const text = [
            'package db',
            'func TestOpen(t *testing.T) {}',
            'func Testhelper(t *testing.T) {}',
            'func TestQuery_Rows(t *testing.T) {}',
            'func BenchmarkQuery(b *testing.B) {}',
            'func FuzzParse(f *testing.F) {}',
            'func helper(t *testing.T) {}',
        ].join('\n');
        const items = findTests('go', text);
        expect(names(items)).toEqual(['TestOpen', 'TestQuery_Rows', 'BenchmarkQuery', 'FuzzParse']);
        expect(items.map((i) => i.kind)).toEqual(['test', 'test', 'benchmark', 'fuzz']);
        expect(items[0].line).toBe(2);
    });

    test('python finds module functions and methods of Test classes only', () => {
        const text = [
            'def test_top():',
            '    pass',
            'class TestUser:',
            '    def test_name(self):',
            '        pass',
            '    async def test_async(self):',
            '        pass',
            '    def helper(self):',
            '        pass',
            'class Helper:',
            '    def test_ignored(self):',
            '        pass',
            'def test_after():',
            '    pass',
        ].join('\n');
        const items = findTests('python', text);
        expect(names(items)).toEqual(['test_top', 'TestUser', 'test_name', 'test_async', 'test_after']);
        expect(items[2].parents).toEqual(['TestUser']);
        expect(items[4].parents).toEqual([]);
    });

    test('rust finds test functions with their inline modules', () => {
        const text = [
            'fn plain() {}',
            '#[cfg(test)]',
            'mod tests {',
            '    #[test]',
            '    fn adds() { let s = "}"; }',
            '    #[tokio::test]',
            '    async fn fetches() {}',
            '    fn helper() {}',
            '}',
            '#[test]',
            'fn top_level() {}',
        ].join('\n');
        const items = findTests('rust', text);
        expect(names(items)).toEqual(['adds', 'fetches', 'top_level']);
        expect(items[0].parents).toEqual(['tests']);
        expect(items[2].parents).toEqual([]);
    });

    test('js nests tests under describe blocks', () => {
        const text = ["describe('paths', () => {", "    it('joins', () => {});", '    test.skip("splits", () => {});', '});', "test('top', () => {});"].join('\n');
        const items = findTests('js', text);
        expect(names(items)).toEqual(['paths', 'joins', 'splits', 'top']);
        expect(items[1].parents).toEqual(['paths']);
        expect(items[3].parents).toEqual([]);
    });

    test('php finds test methods and attribute-marked methods', () => {
        const text = ['class UserTest extends TestCase {', '    public function testName(): void {}', '    #[Test]', '    public function itWorks(): void {}', '    public function helper(): void {}', '}'].join('\n');
        expect(names(findTests('php', text))).toEqual(['testName', 'itWorks']);
    });
});

describe('testAtLine', () => {
    test('picks the closest declaration above the cursor', () => {
        const items = findTests('python', ['class TestA:', '    def test_one(self):', '        x = 1', '    def test_two(self):', '        pass'].join('\n'));
        expect(testAtLine(items, 3)?.name).toBe('test_one');
        expect(testAtLine(items, 1)?.name).toBe('TestA');
        expect(testAtLine(items, 0)).toBeUndefined();
    });
});

describe('testRun', () => {
    const goItems = findTests('go', 'func TestOpen(t *testing.T) {}\nfunc BenchmarkQ(b *testing.B) {}\nfunc TestClose(t *testing.T) {}');

    test('go runs one test in its package from the module root', () => {
        const run = testRun('go', { cwd: '/m', file: 'pkg/db/db_test.go', goPackage: './pkg/db' }, goItems, goItems[0]);
        expect(run).toEqual({ name: 'Test: TestOpen', command: "go test -run '^TestOpen$' -v ./pkg/db", cwd: '/m' });
    });

    test('go runs benchmarks with -bench and a whole file with every test name', () => {
        const ctx = { cwd: '/m', file: 'db_test.go', goPackage: '.' };
        expect(testRun('go', ctx, goItems, goItems[1]).command).toBe("go test -run '^$' -bench '^BenchmarkQ$' -v .");
        expect(testRun('go', ctx, goItems, undefined).command).toBe("go test -run '^(TestOpen|TestClose)$' -v .");
    });

    test('python builds a pytest node id with the class', () => {
        const items = findTests('python', 'class TestA:\n    def test_one(self):\n        pass');
        const run = testRun('python', { cwd: '/p', file: 'tests/test_a.py', python: '/p/.venv/bin/python' }, items, items[1]);
        expect(run.command).toBe('/p/.venv/bin/python -m pytest tests/test_a.py::TestA::test_one');
        expect(run.name).toBe('Test: test_one');
    });

    test('rust runs the exact test path in its crate', () => {
        const items = findTests('rust', 'mod tests {\n    #[test]\n    fn adds() {}\n}');
        const ctx = { cwd: '/r', file: 'src/math.rs', rustCrate: 'calc', rustModule: ['math'], rustTarget: [] };
        expect(testRun('rust', ctx, items, items[0]).command).toBe('cargo test -p calc math::tests::adds -- --exact');
        expect(testRun('rust', ctx, items, undefined).command).toBe('cargo test -p calc math');
    });

    test('js filters by the full test name for each runner', () => {
        const items = findTests('js', "describe('a.b', () => {\n    it('works (fast)', () => {});\n});");
        const base = { cwd: '/j', file: 'src/a.test.ts' };
        expect(testRun('js', { ...base, jsRunner: 'bun' }, items, items[1]).command).toBe("bun test ./src/a.test.ts -t '^a\\.b works \\(fast\\)$'");
        expect(testRun('js', { ...base, jsRunner: 'vitest', jsExec: 'npx' }, items, items[0]).command).toBe("npx vitest run src/a.test.ts -t '^a\\.b'");
        expect(testRun('js', { ...base, jsRunner: 'jest', jsExec: 'npx' }, items, undefined).command).toBe('npx jest src/a.test.ts');
    });

    test('php filters by method name', () => {
        const items = findTests('php', 'public function testName(): void {}');
        const run = testRun('php', { cwd: '/w', file: 'tests/UserTest.php', phpunit: 'vendor/bin/phpunit' }, items, items[0]);
        expect(run.command).toBe("vendor/bin/phpunit --filter '/::testName( .*)?$/' tests/UserTest.php");
    });

    test('quotes names with single quotes', () => {
        const items = findTests('js', 'test("it\'s fine", () => {});');
        expect(testRun('js', { cwd: '/j', file: 'a.test.ts', jsRunner: 'bun' }, items, items[0]).command).toBe("bun test ./a.test.ts -t '^it'\\''s fine$'");
    });
});

describe('debugConfig', () => {
    test('go debugs one test in the package folder', () => {
        const [item] = findTests('go', 'func TestOpen(t *testing.T) {}');
        expect(debugConfig('go', { cwd: '/m', file: 'db_test.go' }, item, '/m/db')).toMatchObject({ type: 'go', request: 'launch', mode: 'test', program: '/m/db', args: ['-test.run', '^TestOpen$'] });
    });

    test('python debugs pytest with the node id', () => {
        const [item] = findTests('python', 'def test_x():\n    pass');
        expect(debugConfig('python', { cwd: '/p', file: 'test_a.py', python: 'python3' }, item, '/p')).toMatchObject({ type: 'debugpy', module: 'pytest', args: ['test_a.py::test_x'] });
    });

    test('other languages have no debug configuration', () => {
        const [item] = findTests('php', 'public function testA() {}');
        expect(debugConfig('php', { cwd: '/w', file: 'ATest.php' }, item, '/w')).toBeUndefined();
    });
});

describe('rustLocation', () => {
    test('maps file paths to module paths and cargo targets', () => {
        expect(rustLocation('src/lib.rs')).toEqual({ module: [], target: [] });
        expect(rustLocation('src/net/mod.rs')).toEqual({ module: ['net'], target: [] });
        expect(rustLocation('src/net/http.rs')).toEqual({ module: ['net', 'http'], target: [] });
        expect(rustLocation('tests/api.rs')).toEqual({ module: [], target: ['--test', 'api'] });
        expect(rustLocation('src/bin/tool.rs')).toEqual({ module: [], target: ['--bin', 'tool'] });
    });
});

describe('cargoPackageName', () => {
    test('reads the name of the package table only', () => {
        expect(cargoPackageName('[workspace]\nmembers = ["a"]\n\n[package]\nname = "calc"\nversion = "0.1.0"\n\n[dependencies]\nname = "x"')).toBe('calc');
        expect(cargoPackageName('[workspace]\nname = "nope"')).toBeUndefined();
    });
});

describe('jsRunnerFor', () => {
    test('prefers a declared runner, then the Bun lockfile', () => {
        expect(jsRunnerFor('{"devDependencies": {"vitest": "^3"}}', true)).toBe('vitest');
        expect(jsRunnerFor('{"devDependencies": {"jest": "^30"}}', false)).toBe('jest');
        expect(jsRunnerFor('{"scripts": {"test": "bun test"}}', false)).toBe('bun');
        expect(jsRunnerFor('{}', true)).toBe('bun');
        expect(jsRunnerFor('not json', true)).toBe('bun');
    });
});
