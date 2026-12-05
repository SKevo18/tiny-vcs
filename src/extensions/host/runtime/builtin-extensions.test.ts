import { expect, test } from 'bun:test';
import { isStandIn } from './builtin-extensions';

test('isStandIn covers stand-ins, language basics and themes, but not built-ins with their own API', () => {
    for (const id of ['vscode.git', 'VSCode.Docker', 'vscode.yaml', 'vscode.powershell', 'vscode.theme-monokai']) expect(isStandIn(id)).toBe(true);
    for (const id of ['vscode.npm', 'vscode.debug-auto-launch', 'acme.docker', 'vscode.']) expect(isStandIn(id)).toBe(false);
});
