import * as vscode from 'vscode';
import { buildSignalGraph } from './graphBuilder';
import { GraphWebviewPanel } from './graphWebview';
import { parseQtFiles } from './qtParser';

export function activate(context: vscode.ExtensionContext) {
	console.log('Congratulations, your extension "qtsignalviewer" is now active!');

	const graphPanel = new GraphWebviewPanel(context.extensionUri);
	const disposable = vscode.commands.registerCommand('qtsignalviewer.showGraph', async () => {
		await showQtSignalGraph(graphPanel);
	});

	context.subscriptions.push(disposable);
}

export function deactivate() {}

async function showQtSignalGraph(graphPanel: GraphWebviewPanel): Promise<void> {
	const editor = vscode.window.activeTextEditor;

	if (!editor) {
		vscode.window.showInformationMessage('Open a C++/Qt file before showing the Qt signal graph.');
		return;
	}

	const symbol = getSymbolAtCursor(editor);

	if (!symbol) {
		vscode.window.showInformationMessage('Place the cursor on a signal, slot, function, connect, or emit symbol.');
		return;
	}

	await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: `Building Qt signal graph for ${symbol}`,
			cancellable: false,
		},
		async (progress) => {
			const scanRoot = await findQtProjectRoot(editor.document.uri);
			const files = await readQtWorkspaceFiles(scanRoot, editor.document.uri, (message) => progress.report({ message }));
			const analysis = parseQtFiles(files);
			console.log(
				`QtSignalViewer scan root=${scanRoot.fsPath}, files=${files.length}, functions=${analysis.functions.length}, connects=${analysis.connections.length}, emits=${analysis.emits.length}`,
			);
			const graph = buildSignalGraph({
				analysis,
				symbol,
				currentFileUri: editor.document.uri.toString(),
				currentLine: editor.selection.active.line,
				maxDepth: 6,
			});

			graphPanel.show(graph, `Qt Signal Graph: ${symbol}`);
		},
	);
}

async function readQtWorkspaceFiles(scanRoot: vscode.Uri, activeFile: vscode.Uri, report?: (message: string) => void): Promise<Array<{ uri: string; text: string }>> {
	let files = await findQtSourceFiles(scanRoot);

	if (!files.some((uri) => uri.toString() === activeFile.toString()) && isQtSourceFile(activeFile)) {
		files = [activeFile, ...files];
	}

	if (files.length === 0) {
		const fallbackRoot = vscode.Uri.joinPath(activeFile, '..');
		files = await findQtSourceFiles(fallbackRoot);
	}

	if (files.length === 0) {
		const workspaceFolder = vscode.workspace.getWorkspaceFolder(activeFile);
		files = workspaceFolder ? await findQtSourceFiles(workspaceFolder.uri) : [];
	}

	const documents: Array<{ uri: string; text: string }> = [];
	const concurrency = 16;

	report?.(`Scanning ${vscode.workspace.asRelativePath(scanRoot, false)} (${files.length} files)`);

	for (let index = 0; index < files.length; index += concurrency) {
		const batch = files.slice(index, index + concurrency);
		const batchDocuments = await Promise.all(batch.map(readWorkspaceFileSafely));

		for (const document of batchDocuments) {
			if (document) {
				documents.push(document);
			}
		}

		report?.(`Read ${Math.min(index + concurrency, files.length)} / ${files.length} files`);
	}

	return documents;
}

async function findQtSourceFiles(root: vscode.Uri): Promise<vscode.Uri[]> {
	const workspaceFolder = vscode.workspace.getWorkspaceFolder(root);
	const includePattern = new vscode.RelativePattern(root, '**/*.{cpp,cc,cxx,c,h,hpp,hxx,CPP,CC,CXX,C,H,HPP,HXX}');
	const files = await vscode.workspace.findFiles(
		includePattern,
		'**/{node_modules,dist,out,.git,build,Build,BUILD,cmake-build-*,.vscode-test,.cache,Debug,Release,x64,Win32}/**',
	);

	if (files.length > 0 || !workspaceFolder || root.fsPath === workspaceFolder.uri.fsPath) {
		return files;
	}

	const relativeRoot = getRelativePath(workspaceFolder.uri, root);

	if (!relativeRoot) {
		return files;
	}

	return vscode.workspace.findFiles(
		new vscode.RelativePattern(workspaceFolder, `${relativeRoot}/**/*.{cpp,cc,cxx,c,h,hpp,hxx,CPP,CC,CXX,C,H,HPP,HXX}`),
		'**/{node_modules,dist,out,.git,build,Build,BUILD,cmake-build-*,.vscode-test,.cache,Debug,Release,x64,Win32}/**',
	);
}

async function findQtProjectRoot(fileUri: vscode.Uri): Promise<vscode.Uri> {
	const workspaceFolder = vscode.workspace.getWorkspaceFolder(fileUri);
	const workspaceRoot = workspaceFolder?.uri;
	let current = vscode.Uri.joinPath(fileUri, '..');

	while (isInsideOrEqual(current, workspaceRoot)) {
		if (await hasProjectMarker(current)) {
			return current;
		}

		const parent = vscode.Uri.joinPath(current, '..');

		if (parent.fsPath === current.fsPath) {
			break;
		}

		current = parent;
	}

	return workspaceRoot ?? vscode.Uri.joinPath(fileUri, '..');
}

async function hasProjectMarker(directory: vscode.Uri): Promise<boolean> {
	const entries = await readDirectorySafely(directory);

	return entries.some(([name, type]) =>
		type === vscode.FileType.File && (
			name === 'CMakeLists.txt'
			|| name === 'meson.build'
			|| name.endsWith('.pro')
			|| name.endsWith('.pri')
			|| name.endsWith('.vcxproj')
			|| name.endsWith('.sln')
		)
	);
}

async function readDirectorySafely(directory: vscode.Uri): Promise<Array<[string, vscode.FileType]>> {
	try {
		return await vscode.workspace.fs.readDirectory(directory);
	} catch {
		return [];
	}
}

function isInsideOrEqual(uri: vscode.Uri, root: vscode.Uri | undefined): boolean {
	if (!root) {
		return true;
	}

	const rootPath = normalizeFsPath(root.fsPath);
	const uriPath = normalizeFsPath(uri.fsPath);

	return uriPath === rootPath || uriPath.startsWith(`${rootPath}/`);
}

function isQtSourceFile(uri: vscode.Uri): boolean {
	return /\.(?:cpp|cc|cxx|c|h|hpp|hxx)$/i.test(uri.fsPath);
}

function getRelativePath(root: vscode.Uri, child: vscode.Uri): string | undefined {
	const rootPath = normalizeFsPath(root.fsPath);
	const childPath = normalizeFsPath(child.fsPath);

	if (childPath === rootPath) {
		return '';
	}

	if (!childPath.startsWith(`${rootPath}/`)) {
		return undefined;
	}

	return childPath.slice(rootPath.length + 1);
}

function normalizeFsPath(fsPath: string): string {
	return fsPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

async function readWorkspaceFileSafely(uri: vscode.Uri): Promise<{ uri: string; text: string } | undefined> {
	try {
		const bytes = await vscode.workspace.fs.readFile(uri);
		return {
			uri: uri.toString(),
			text: Buffer.from(bytes).toString('utf8'),
		};
	} catch (error) {
		console.warn(`QtSignalViewer skipped ${uri.toString()}:`, error);
		return undefined;
	}
}

function getSymbolAtCursor(editor: vscode.TextEditor): string | undefined {
	const document = editor.document;
	const position = editor.selection.active;
	const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_:]*/);
	const lineText = document.lineAt(position.line).text;

	if (wordRange) {
		const word = document.getText(wordRange);

		if (word !== 'connect' && word !== 'emit') {
			return word.includes('::') ? word.split('::').pop() : word;
		}
	}

	const connectSymbol = extractSymbolFromConnectLine(lineText);

	if (connectSymbol) {
		return connectSymbol;
	}

	const emitSymbol = extractSymbolFromEmitLine(lineText);

	if (emitSymbol) {
		return emitSymbol;
	}

	return wordRange ? document.getText(wordRange) : undefined;
}

function extractSymbolFromConnectLine(lineText: string): string | undefined {
	const functionPointerMatch = /&\w+::(\w+)/.exec(lineText);

	if (functionPointerMatch) {
		return functionPointerMatch[1];
	}

	const macroMatch = /SIGNAL\s*\(\s*(\w+)|SLOT\s*\(\s*(\w+)/.exec(lineText);

	return macroMatch?.[1] ?? macroMatch?.[2];
}

function extractSymbolFromEmitLine(lineText: string): string | undefined {
	const match = /\bemit\s+(?:\w+\s*(?:\.|->)\s*)?(\w+)\s*\(/.exec(lineText);

	return match?.[1];
}
