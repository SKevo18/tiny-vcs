import { describe, expect, test } from 'bun:test';
import { quoteShellArg, ShellExecution, shellCommandLine, ShellQuoting } from './tasks';

describe('quoteShellArg', () => {
    test('leaves plain arguments alone and quotes the rest', () => {
        expect(quoteShellArg('./...')).toBe('./...');
        expect(quoteShellArg('a b')).toBe("'a b'");
        expect(quoteShellArg('')).toBe("''");
        expect(quoteShellArg("it's")).toBe("'it'\\''s'");
    });

    test('follows the requested quoting', () => {
        expect(quoteShellArg({ value: 'a b', quoting: ShellQuoting.Escape })).toBe('a\\ b');
        expect(quoteShellArg({ value: 'say "$x"', quoting: ShellQuoting.Weak })).toBe('"say \\"\\$x\\""');
        expect(quoteShellArg({ value: 'plain', quoting: ShellQuoting.Strong })).toBe("'plain'");
    });
});

describe('shellCommandLine', () => {
    test('keeps a command line as given', () => {
        expect(shellCommandLine(new ShellExecution('echo $HOME && ls'))).toBe('echo $HOME && ls');
    });

    test('joins a command with quoted arguments', () => {
        expect(shellCommandLine(new ShellExecution('go', ['test', '-run', 'Test A']))).toBe("go test -run 'Test A'");
    });
});
