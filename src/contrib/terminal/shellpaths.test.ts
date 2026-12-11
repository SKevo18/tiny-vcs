import { describe, expect, test } from 'bun:test';
import { quotePathForShell } from './shellpaths';

describe('quotePathForShell', () => {
    test('POSIX shells keep plain paths bare and single-quote the rest', () => {
        expect(quotePathForShell('/Users/me/src/main.rs', '/bin/zsh')).toBe('/Users/me/src/main.rs');
        expect(quotePathForShell('/Users/me/My Notes', '/bin/zsh')).toBe("'/Users/me/My Notes'");
        expect(quotePathForShell("/tmp/it's $HOME (1).txt", '/opt/homebrew/bin/fish')).toBe("'/tmp/it'\\''s $HOME (1).txt'");
        expect(quotePathForShell('/tmp/a b', '')).toBe("'/tmp/a b'");
    });

    test('PowerShell doubles quotes inside single quotes and cmd uses double quotes', () => {
        expect(quotePathForShell('C:\\src\\main.rs', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe('C:\\src\\main.rs');
        expect(quotePathForShell("C:\\Users\\me\\Kevin's Notes", 'powershell')).toBe("'C:\\Users\\me\\Kevin''s Notes'");
        expect(quotePathForShell('C:\\Program Files\\app', 'C:\\Windows\\System32\\cmd.exe')).toBe('"C:\\Program Files\\app"');
        expect(quotePathForShell('C:\\a,b', 'pwsh')).toBe("'C:\\a,b'");
    });
});
