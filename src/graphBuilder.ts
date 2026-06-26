import {
	ConnectRelation,
	EmitRelation,
	GraphEdge,
	GraphNode,
	ParsedFunction,
	QtAnalysis,
	SignalGraph,
	SourceLocation,
	SymbolKind,
} from './qtTypes';

export interface BuildGraphInput {
	analysis: QtAnalysis;
	symbol: string;
	currentFileUri: string;
	currentLine?: number;
	maxDepth?: number;
}

type FlowSource =
	| { kind: 'function'; function: ParsedFunction }
	| { kind: 'signal'; name: string; className?: string; objectExpression?: string; signature?: string; location: SourceLocation; emitterFunction?: ParsedFunction }
	| { kind: 'connect'; connection: ConnectRelation }
	| { kind: 'emit'; emit: EmitRelation };

export function buildSignalGraph(input: BuildGraphInput): SignalGraph {
	const maxDepth = input.maxDepth ?? 6;
	const nodes = new Map<string, GraphNode>();
	const edges = new Map<string, GraphEdge>();
	const visitedDown = new Set<string>();
	const visitedUp = new Set<string>();
	const root = findRoot(input);

	if (!root) {
		return {
			root: input.symbol,
			nodes: [],
			edges: [],
		};
	}

	const rootId = addFlowNode(nodes, root, input.currentFileUri);
	walkDown(root, 0);
	walkUp(root, 0);
	const rootNode = nodes.get(rootId);

	if (rootNode) {
		rootNode.selected = true;
	}

	return {
		root: rootId,
		nodes: [...nodes.values()],
		edges: [...edges.values()],
	};

	function walkDown(source: FlowSource, depth: number): void {
		if (depth >= maxDepth) {
			return;
		}

		const sourceId = addFlowNode(nodes, source, input.currentFileUri);
		const visitKey = sourceId;

		if (visitedDown.has(visitKey)) {
			return;
		}

		visitedDown.add(visitKey);

		if (source.kind === 'function') {
			for (const emit of emitsInFunction(input.analysis.emits, source.function)) {
				const emitSource: FlowSource = { kind: 'emit', emit };
				const emitId = addFlowNode(nodes, emitSource, input.currentFileUri);
				addEdge(edges, sourceId, emitId, 'emit');
				walkDown(emitSource, depth + 1);
			}
			return;
		}

		if (source.kind === 'emit' || source.kind === 'signal') {
			const signalName = source.kind === 'emit' ? source.emit.signal.name : source.name;
			const signalClass = source.kind === 'emit' ? source.emit.signal.className ?? source.emit.emitterFunction?.className : source.className;

			for (const connection of connectionsForSignal(input.analysis.connections, signalName, signalClass)) {
				const connectSource: FlowSource = { kind: 'connect', connection };
				const connectId = addFlowNode(nodes, connectSource, input.currentFileUri);
				addEdge(edges, sourceId, connectId, 'connect');
				walkDown(connectSource, depth + 1);
			}
			return;
		}

		if (source.kind === 'connect') {
			const fn = findFunctionForSlot(input.analysis.functions, source.connection);
			const slotSource: FlowSource = fn
				? { kind: 'function', function: fn }
				: {
					kind: 'signal',
					name: source.connection.slot.name,
					className: source.connection.slot.className,
					objectExpression: source.connection.slot.objectExpression,
					signature: source.connection.slot.signature,
					location: source.connection.slot.location,
				};
			const slotId = addFlowNode(nodes, slotSource, input.currentFileUri);
			addEdge(edges, sourceId, slotId, 'slot');
			walkDown(slotSource, depth + 1);
		}
	}

	function walkUp(source: FlowSource, depth: number): void {
		if (depth >= maxDepth) {
			return;
		}

		const sourceId = addFlowNode(nodes, source, input.currentFileUri);
		const visitKey = sourceId;

		if (visitedUp.has(visitKey)) {
			return;
		}

		visitedUp.add(visitKey);

		if (source.kind === 'function') {
			for (const connection of connectionsForSlot(input.analysis.connections, source.function.name, source.function.className)) {
				const connectSource: FlowSource = { kind: 'connect', connection };
				const connectId = addFlowNode(nodes, connectSource, input.currentFileUri);
				addEdge(edges, connectId, sourceId, 'slot');
				walkUp(connectSource, depth + 1);
			}
			return;
		}

		if (source.kind === 'connect') {
			for (const emit of emitsForSignal(input.analysis.emits, source.connection.signal.name, source.connection.signal.className)) {
				const emitSource: FlowSource = { kind: 'emit', emit };
				const emitId = addFlowNode(nodes, emitSource, input.currentFileUri);
				addEdge(edges, emitId, sourceId, 'signal');

				if (emit.emitterFunction) {
					const fnSource: FlowSource = { kind: 'function', function: emit.emitterFunction };
					const fnId = addFlowNode(nodes, fnSource, input.currentFileUri);
					addEdge(edges, fnId, emitId, 'emit');
					walkUp(fnSource, depth + 1);
				}
			}
			return;
		}

		if (source.kind === 'emit' && source.emit.emitterFunction) {
			const fnSource: FlowSource = { kind: 'function', function: source.emit.emitterFunction };
			const fnId = addFlowNode(nodes, fnSource, input.currentFileUri);
			addEdge(edges, fnId, sourceId, 'emit');
			walkUp(fnSource, depth + 1);
		}
	}
}

function findRoot(input: BuildGraphInput): FlowSource | undefined {
	const byCursor = findRootByCursor(input);

	if (byCursor) {
		return byCursor;
	}

	const currentFunctions = input.analysis.functions.filter((fn) => fn.location.fileUri === input.currentFileUri);
	const currentConnections = input.analysis.connections.filter((connection) => connection.location.fileUri === input.currentFileUri);
	const currentEmits = input.analysis.emits.filter((emit) => emit.location.fileUri === input.currentFileUri);

	const fn = [...currentFunctions, ...input.analysis.functions].find((item) => symbolMatchesFunction(item, input.symbol));

	if (fn) {
		return { kind: 'function', function: fn };
	}

	const connection = [...currentConnections, ...input.analysis.connections].find((item) =>
		nameMatches(item.signal.name, input.symbol) || nameMatches(item.slot.name, input.symbol) || signatureMatches(item.signal.signature, input.symbol) || signatureMatches(item.slot.signature, input.symbol)
	);

	if (connection) {
		return { kind: 'connect', connection };
	}

	const emit = [...currentEmits, ...input.analysis.emits].find((item) => nameMatches(item.signal.name, input.symbol) || signatureMatches(item.signal.signature, input.symbol));

	if (emit) {
		return { kind: 'emit', emit };
	}

	return undefined;
}

function findRootByCursor(input: BuildGraphInput): FlowSource | undefined {
	if (input.currentLine === undefined) {
		return undefined;
	}

	const connection = input.analysis.connections.find((item) => item.location.fileUri === input.currentFileUri && item.location.line === input.currentLine);

	if (connection) {
		return { kind: 'connect', connection };
	}

	const emit = input.analysis.emits.find((item) => item.location.fileUri === input.currentFileUri && item.location.line === input.currentLine);

	if (emit) {
		return { kind: 'emit', emit };
	}

	const fn = input.analysis.functions.find((item) => item.location.fileUri === input.currentFileUri && input.currentLine !== undefined && input.currentLine >= item.startLine && input.currentLine <= item.endLine && symbolMatchesFunction(item, input.symbol));

	if (fn) {
		return { kind: 'function', function: fn };
	}

	return undefined;
}

function addFlowNode(nodes: Map<string, GraphNode>, source: FlowSource, currentFileUri: string): string {
	const node = toGraphNode(source);
	const existing = nodes.get(node.id);

	if (existing) {
		return existing.id;
	}

	nodes.set(node.id, node);
	return node.id;
}

function toGraphNode(source: FlowSource): GraphNode {
	if (source.kind === 'function') {
		const fn = source.function;
		const lines = compactLines([
			fn.qualifiedName ?? fn.name,
			`${fn.location.fileName}:${fn.location.line + 1}`,
			...extractEmitSummary(fn.text),
		]);

		return {
			id: `function:${fn.qualifiedName ?? fn.name}:${fn.location.fileUri}:${fn.startLine}`,
			label: fn.qualifiedName ?? fn.name,
			detail: `${fn.location.fileName}:${fn.location.line + 1}`,
			lines,
			kind: 'function',
			location: fn.location,
			selected: false,
		};
	}

	if (source.kind === 'connect') {
		const connection = source.connection;
		const lines = compactLines([
			`${connectSignalLabel(connection)} -> ${connectSlotLabel(connection)}`,
			`${connection.location.fileName}:${connection.location.line + 1}`,
		]);

		return {
			id: `connect:${connection.location.fileUri}:${connection.location.line}:${connection.statement}`,
			label: `connect ${connectSignalLabel(connection)} -> ${connectSlotLabel(connection)}`,
			detail: `${connection.location.fileName}:${connection.location.line + 1}`,
			lines,
			kind: 'connect',
			location: connection.location,
			selected: false,
		};
	}

	if (source.kind === 'emit') {
		const emit = source.emit;
		const lines = compactLines([
			signalLabel({
				...emit.signal,
				className: emit.signal.className ?? emit.emitterFunction?.className,
			}),
			emit.emitterFunction ? emit.emitterFunction.qualifiedName ?? emit.emitterFunction.name : undefined,
			`${emit.location.fileName}:${emit.location.line + 1}`,
		]);

		return {
			id: `emit:${emit.location.fileUri}:${emit.location.line}:${emit.signal.name}`,
			label: signalLabel({
				...emit.signal,
				className: emit.signal.className ?? emit.emitterFunction?.className,
			}),
			detail: `${emit.location.fileName}:${emit.location.line + 1}`,
			lines,
			kind: 'emit',
			location: emit.location,
			selected: false,
		};
	}

	const lines = compactLines([
		signalLabel(source),
		source.emitterFunction ? source.emitterFunction.qualifiedName ?? source.emitterFunction.name : undefined,
		source.location.fileName ? `${source.location.fileName}:${source.location.line + 1}` : undefined,
	]);

	return {
		id: `signal:${source.className ?? source.objectExpression ?? ''}:${source.name}:${source.location.fileUri}:${source.location.line}`,
		label: signalLabel(source),
		detail: `${source.location.fileName}:${source.location.line + 1}`,
		lines,
		kind: 'signal',
		location: source.location,
		selected: false,
	};
}

function addEdge(edges: Map<string, GraphEdge>, from: string, to: string, label: string): void {
	const id = `${from}->${to}:${label}`;

	if (!edges.has(id)) {
		edges.set(id, {
			id,
			from,
			to,
			label,
		});
	}
}

function connectionsForSignal(connections: ConnectRelation[], signalName: string, className?: string): ConnectRelation[] {
	return connections.filter((connection) => signalMatches(connection.signal.name, connection.signal.signature, signalName) && classCompatible(connection.signal.className, className));
}

function connectionsForSlot(connections: ConnectRelation[], slotName: string, className?: string): ConnectRelation[] {
	return connections.filter((connection) => nameMatches(connection.slot.name, slotName) && classCompatible(connection.slot.className, className));
}

function emitsInFunction(emits: EmitRelation[], fn: ParsedFunction): EmitRelation[] {
	return emits.filter((emit) => emit.emitterFunction?.location.fileUri === fn.location.fileUri && emit.emitterFunction?.startLine === fn.startLine);
}

function emitsForSignal(emits: EmitRelation[], signalName: string, className?: string): EmitRelation[] {
	return emits.filter((emit) => signalMatches(emit.signal.name, emit.signal.signature, signalName) && classCompatible(emit.signal.className ?? emit.emitterFunction?.className, className));
}

function findFunctionForSlot(functions: ParsedFunction[], connection: ConnectRelation): ParsedFunction | undefined {
	const slotName = connection.slot.name;
	const className = connection.slot.className ?? inferReceiverClassName(functions, connection);
	const candidates = getSlotCandidates(functions, connection, className);
	const strict = candidates.find((fn) => nameMatches(fn.name, slotName) && classCompatible(fn.className, className));

	if (strict) {
		return strict;
	}

	if (className) {
		return undefined;
	}

	return candidates.find((fn) => nameMatches(fn.name, slotName));
}

function getSlotCandidates(functions: ParsedFunction[], connection: ConnectRelation, className?: string): ParsedFunction[] {
	if (!receiverIsThis(connection)) {
		return functions;
	}

	const sameFile = functions.filter((fn) => fn.location.fileUri === connection.location.fileUri);
	const sameClass = className ? functions.filter((fn) => fn.className === className) : [];
	const merged = [...sameFile, ...sameClass];

	return merged.length ? dedupeFunctions(merged) : functions;
}

function dedupeFunctions(functions: ParsedFunction[]): ParsedFunction[] {
	const seen = new Set<string>();
	const result: ParsedFunction[] = [];

	for (const fn of functions) {
		const key = `${fn.location.fileUri}:${fn.startLine}:${fn.qualifiedName ?? fn.name}`;

		if (!seen.has(key)) {
			seen.add(key);
			result.push(fn);
		}
	}

	return result;
}

function inferReceiverClassName(functions: ParsedFunction[], connection: ConnectRelation): string | undefined {
	const receiver = connection.slot.objectExpression?.replace(/^this->/, '').replace(/^this\./, '').replace(/^this$/, '').toLowerCase();

	if (!receiver) {
		return connection.ownerFunction?.className;
	}

	const classNames = [...new Set(functions.map((fn) => fn.className).filter((className): className is string => Boolean(className)))];
	const exact = classNames.find((className) => className.toLowerCase() === receiver);

	if (exact) {
		return exact;
	}

	const suffix = classNames.find((className) => className.toLowerCase().endsWith(receiver));

	if (suffix) {
		return suffix;
	}

	return undefined;
}

function receiverIsThis(connection: ConnectRelation): boolean {
	return connection.slot.objectExpression?.replace(/\s+/g, '') === 'this';
}

function symbolMatchesFunction(fn: ParsedFunction, symbol: string): boolean {
	return nameMatches(fn.name, symbol) || nameMatches(fn.qualifiedName, symbol) || signatureMatches(fn.signature, symbol);
}

function signalLabel(signal: { className?: string; name: string; signature?: string; objectExpression?: string }): string {
	const name = signal.signature ?? signal.name;
	const owner = signal.className ?? signal.objectExpression;

	return owner ? `${owner}::${name}` : name;
}

function slotLabel(slot: { className?: string; name: string; signature?: string; objectExpression?: string }): string {
	const name = slot.signature ?? slot.name;
	const owner = slot.className ?? slot.objectExpression;

	return owner ? `${owner}::${name}` : name;
}

function connectSignalLabel(connection: ConnectRelation): string {
	if (connection.syntax === 'macro' && !hasKnownSignalOrigin(connection)) {
		const owner = connection.signal.objectExpression;
		const name = connection.signal.signature ?? connection.signal.name;

		return owner ? `${owner}::${name}` : name;
	}

	return signalLabel(connection.signal);
}

function connectSlotLabel(connection: ConnectRelation): string {
	if (connection.syntax === 'macro' && receiverIsThis(connection)) {
		const owner = connection.slot.className ?? connection.signal.objectExpression;
		const name = connection.slot.signature ?? connection.slot.name;

		return owner ? `${owner}::${name}` : name;
	}

	return slotLabel(connection.slot);
}

function hasKnownSignalOrigin(connection: ConnectRelation): boolean {
	return Boolean(connection.signal.className);
}

function extractEmitSummary(functionText: string): string[] {
	const matches = functionText.match(/\bemit\s*\(?\s*[^;]+;/g) ?? [];

	return matches.slice(0, 3).map((item) => item.replace(/\s+/g, ' ').trim());
}

function compactLines(lines: Array<string | undefined>): string[] {
	return lines.filter((line): line is string => Boolean(line && line.trim()));
}

function nameMatches(left: string | undefined, right: string | undefined): boolean {
	if (!left || !right) {
		return false;
	}

	const cleanLeft = normalizeSymbol(left);
	const cleanRight = normalizeSymbol(right);

	return cleanLeft === cleanRight || cleanLeft.endsWith(`::${cleanRight}`) || cleanRight.endsWith(`::${cleanLeft}`);
}

function signatureMatches(left: string | undefined, right: string | undefined): boolean {
	if (!left || !right) {
		return false;
	}

	return normalizeSymbol(left) === normalizeSymbol(right) || nameMatches(left.split('(')[0], right.split('(')[0]);
}

function signalMatches(name: string | undefined, signature: string | undefined, target: string | undefined): boolean {
	return nameMatches(name, target) || signatureMatches(signature, target);
}

function classCompatible(left: string | undefined, right: string | undefined): boolean {
	return !left || !right || left === right;
}

function normalizeSymbol(value: string): string {
	return value.replace(/\s+/g, '').replace(/^&/, '');
}
