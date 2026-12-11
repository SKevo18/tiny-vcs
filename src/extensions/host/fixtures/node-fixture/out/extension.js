'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

class FilesTree {
    constructor(root) {
        this.root = root;
        this.emitter = new vscode.EventEmitter();
        this.onDidChangeTreeData = this.emitter.event;
    }
    getChildren(element) {
        const dir = element ? element.fsPath : this.root;
        if (!dir) return [];
        return fs
            .readdirSync(dir, { withFileTypes: true })
            .filter((entry) => !entry.name.startsWith('.'))
            .slice(0, 50)
            .map((entry) => ({ fsPath: path.join(dir, entry.name), isDirectory: entry.isDirectory() }));
    }
    getTreeItem(element) {
        const item = new vscode.TreeItem(vscode.Uri.file(element.fsPath), element.isDirectory ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
        if (!element.isDirectory) item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(element.fsPath)] };
        return item;
    }
}

function activate(context) {
    const output = vscode.window.createOutputChannel('Node Fixture', { log: true });
    output.info(`activated in node ${process.version}, pid ${process.pid}, storage ${context.globalStorageUri.fsPath}`);

    const status = vscode.window.createStatusBarItem('nodeFixture.status', vscode.StatusBarAlignment.Right, 10);
    const render = () => {
        status.text = `$(server-process) ${vscode.workspace.getConfiguration('nodeFixture').get('label')}`;
        status.command = { command: 'nodeFixture.hello', title: 'Hello', arguments: ['from the status bar'] };
        status.show();
    };
    render();
    context.subscriptions.push(status, vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('nodeFixture') && render()));

    const root = vscode.workspace.workspaceFolders?.[0].uri.fsPath;
    context.subscriptions.push(vscode.window.registerTreeDataProvider('nodeFixture.files', new FilesTree(root)));

    context.subscriptions.push(vscode.commands.registerCommand('nodeFixture.hello', async (from) => {
        const label = vscode.workspace.getConfiguration('nodeFixture').get('label');
        const choice = await vscode.window.showQuickPick(['one', 'two', 'three'], { placeHolder: `${label}: pick a number${from ? ` (${from})` : ''}` });
        if (choice) vscode.window.showInformationMessage(`Node fixture picked ${choice}`);
        return choice;
    }));
    context.subscriptions.push(vscode.commands.registerCommand('nodeFixture.readFile', async () => {
        const files = await vscode.workspace.findFiles('**/*.md', undefined, 5);
        if (!files.length) return vscode.window.showWarningMessage('No Markdown files in the workspace');
        const bytes = await vscode.workspace.fs.readFile(files[0]);
        vscode.window.showInformationMessage(`${vscode.workspace.asRelativePath(files[0])}: ${bytes.length} bytes`);
        return bytes.length;
    }));

    context.subscriptions.push(vscode.languages.registerHoverProvider('plaintext', {
        provideHover(document, position) {
            const line = document.lineAt(position.line);
            return new vscode.Hover([`Node fixture: line ${position.line + 1} has ${line.text.length} characters`]);
        },
    }));

    const collection = vscode.languages.createDiagnosticCollection('node-fixture');
    context.subscriptions.push(collection);
    const lint = (document) => {
        if (document.uri.scheme !== 'file' && document.uri.scheme !== 'untitled') return;
        const text = document.getText();
        const diagnostics = [];
        for (let index = text.indexOf('FIXME'); index !== -1; index = text.indexOf('FIXME', index + 5)) {
            diagnostics.push(new vscode.Diagnostic(new vscode.Range(document.positionAt(index), document.positionAt(index + 5)), 'FIXME found by the node fixture', vscode.DiagnosticSeverity.Error));
        }
        collection.set(document.uri, diagnostics);
    };
    vscode.workspace.textDocuments.forEach(lint);
    context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(lint), vscode.workspace.onDidChangeTextDocument((e) => lint(e.document)));
}

module.exports = { activate };
