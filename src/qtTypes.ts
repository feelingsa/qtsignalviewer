export type SymbolKind = 'signal' | 'slot' | 'function' | 'connect' | 'emit';

export interface SourceLocation {
	fileUri: string;
	fileName: string;
	line: number;
	character: number;
}

export interface ParsedFunction {
	name: string;
	signature: string;
	qualifiedName?: string;
	className?: string;
	text: string;
	location: SourceLocation;
	startLine: number;
	endLine: number;
}

export interface SignalReference {
	className?: string;
	name: string;
	signature?: string;
	objectExpression?: string;
	location: SourceLocation;
}

export interface SlotReference {
	className?: string;
	name: string;
	signature?: string;
	objectExpression?: string;
	location: SourceLocation;
}

export interface ConnectRelation {
	signal: SignalReference;
	slot: SlotReference;
	ownerFunction?: ParsedFunction;
	location: SourceLocation;
	statement: string;
	syntax: 'functionPointer' | 'macro';
}

export interface EmitRelation {
	signal: SignalReference;
	emitterFunction?: ParsedFunction;
	location: SourceLocation;
}

export interface QtAnalysis {
	connections: ConnectRelation[];
	emits: EmitRelation[];
	functions: ParsedFunction[];
}

export interface GraphNode {
	id: string;
	label: string;
	detail: string;
	lines: string[];
	kind: SymbolKind;
	location: SourceLocation;
	selected: boolean;
}

export interface GraphEdge {
	id: string;
	from: string;
	to: string;
	label: string;
}

export interface SignalGraph {
	root: string;
	nodes: GraphNode[];
	edges: GraphEdge[];
}
