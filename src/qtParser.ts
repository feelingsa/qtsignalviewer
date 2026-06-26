import * as path from 'path';
import { ConnectRelation, EmitRelation, ParsedFunction, QtAnalysis, SourceLocation } from './qtTypes';

interface ParseFileInput {
	uri: string;
	text: string;
}

const functionHeaderPattern = /(?:(\w+)::)?(~?\w+)\s*\([^;{}]*\)\s*(?:const\s*)?(?:override\s*)?(?:final\s*)?\{/g;
const connectCallPattern = /(?:QObject::)?connect\s*\(/g;
const emitPattern = /\bemit\s*\(?\s*(?:(\w+)\s*(?:\.|->)\s*)?(\w+)\s*\([^;]*?\)?\s*;/g;

export function parseQtFiles(files: ParseFileInput[]): QtAnalysis {
	const analyses = files.map(parseQtFile);

	return {
		connections: analyses.flatMap((analysis) => analysis.connections),
		emits: analyses.flatMap((analysis) => analysis.emits),
		functions: analyses.flatMap((analysis) => analysis.functions),
	};
}

export function parseQtFile(file: ParseFileInput): QtAnalysis {
	const lineStarts = getLineStarts(file.text);
	const fileName = path.basename(file.uri);
	const functions = parseFunctions(file, fileName, lineStarts);
	const connections = parseConnections(file, fileName, lineStarts, functions);
	const emits = parseEmits(file, fileName, lineStarts, functions);

	return {
		connections,
		emits,
		functions,
	};
}

function parseFunctions(file: ParseFileInput, fileName: string, lineStarts: number[]): ParsedFunction[] {
	const functions: ParsedFunction[] = [];
	const pattern = new RegExp(functionHeaderPattern);
	let match: RegExpExecArray | null;

	while ((match = pattern.exec(file.text)) !== null) {
		const className = match[1];
		const name = match[2];
		const braceIndex = pattern.lastIndex - 1;
		const endIndex = findMatchingBrace(file.text, braceIndex);

		if (endIndex === -1) {
			continue;
		}

		const header = match[0].slice(0, -1).trim();
		const text = file.text.slice(match.index, endIndex + 1).trim();
		const location = toLocation(file.uri, fileName, lineStarts, match.index + match[0].indexOf(name));
		const endLocation = toLocation(file.uri, fileName, lineStarts, endIndex);

		functions.push({
			name,
			signature: header,
			qualifiedName: className ? `${className}::${name}` : name,
			className,
			text,
			location,
			startLine: location.line,
			endLine: endLocation.line,
		});
	}

	return functions;
}

function parseConnections(file: ParseFileInput, fileName: string, lineStarts: number[], functions: ParsedFunction[]): ConnectRelation[] {
	const connections: ConnectRelation[] = [];
	const pattern = new RegExp(connectCallPattern);
	let match: RegExpExecArray | null;

	while ((match = pattern.exec(file.text)) !== null) {
		const openParenIndex = pattern.lastIndex - 1;
		const closeParenIndex = findMatchingParen(file.text, openParenIndex);

		if (closeParenIndex === -1) {
			continue;
		}

		const argsText = file.text.slice(openParenIndex + 1, closeParenIndex);
		const args = splitTopLevelArguments(argsText);
		const statementEnd = findStatementEnd(file.text, closeParenIndex);
		const statement = file.text.slice(match.index, statementEnd + 1).replace(/\s+/g, ' ').trim();
		const location = toLocation(file.uri, fileName, lineStarts, match.index);
		const relation = parseConnectionArguments(args, file, fileName, lineStarts, match.index, statement, location);

		if (relation) {
			relation.ownerFunction = findFunctionAtLine(functions, location.line);
			connections.push(relation);
		}

		pattern.lastIndex = closeParenIndex + 1;
	}

	return connections;
}

function parseConnectionArguments(
	args: string[],
	file: ParseFileInput,
	fileName: string,
	lineStarts: number[],
	connectOffset: number,
	statement: string,
	location: SourceLocation,
): ConnectRelation | undefined {
	if (args.length < 4) {
		return undefined;
	}

	const senderExpression = args[0].trim();
	const signalArg = args[1].trim();
	const receiverExpression = args[2].trim();
	const slotArg = args[3].trim();
	const functionPointerSignal = /^&(\w+)::(\w+)$/.exec(signalArg);
	const functionPointerSlot = /^&(\w+)::(\w+)$/.exec(slotArg);

	if (functionPointerSignal && functionPointerSlot) {
		return {
			signal: {
				className: functionPointerSignal[1],
				name: functionPointerSignal[2],
				signature: functionPointerSignal[2],
				objectExpression: senderExpression,
				location: argumentLocation(file, fileName, lineStarts, connectOffset, signalArg, functionPointerSignal[2]),
			},
			slot: {
				className: functionPointerSlot[1],
				name: functionPointerSlot[2],
				signature: functionPointerSlot[2],
				objectExpression: receiverExpression,
				location: argumentLocation(file, fileName, lineStarts, connectOffset, slotArg, functionPointerSlot[2]),
			},
			location,
			statement,
			syntax: 'functionPointer',
		};
	}

	const macroSignal = parseQtMacroArgument(signalArg, 'SIGNAL');
	const macroSlot = parseQtMacroArgument(slotArg, 'SLOT');

	if (macroSignal && macroSlot) {
		const signalSignature = macroSignal;
		const slotSignature = macroSlot;
		const signalName = getNameFromSignature(signalSignature);
		const slotName = getNameFromSignature(slotSignature);

		return {
			signal: {
				name: signalName,
				signature: signalSignature,
				objectExpression: senderExpression,
				location: argumentLocation(file, fileName, lineStarts, connectOffset, signalArg, signalName),
			},
			slot: {
				name: slotName,
				signature: slotSignature,
				objectExpression: receiverExpression,
				location: argumentLocation(file, fileName, lineStarts, connectOffset, slotArg, slotName),
			},
			location,
			statement,
			syntax: 'macro',
		};
	}

	return undefined;
}

function parseEmits(file: ParseFileInput, fileName: string, lineStarts: number[], functions: ParsedFunction[]): EmitRelation[] {
	const emits: EmitRelation[] = [];
	const pattern = new RegExp(emitPattern);
	let match: RegExpExecArray | null;

	while ((match = pattern.exec(file.text)) !== null) {
		const location = toLocation(file.uri, fileName, lineStarts, match.index);
		const signalName = match[2];

		emits.push({
			signal: {
				className: match[1],
				name: signalName,
				signature: signalName,
				objectExpression: match[1],
				location: toLocation(file.uri, fileName, lineStarts, match.index + match[0].lastIndexOf(signalName)),
			},
			emitterFunction: findFunctionAtLine(functions, location.line),
			location,
		});
	}

	return emits;
}

function argumentLocation(file: ParseFileInput, fileName: string, lineStarts: number[], startOffset: number, argument: string, token: string): SourceLocation {
	const argumentOffset = file.text.indexOf(argument, startOffset);
	const tokenOffset = file.text.indexOf(token, argumentOffset === -1 ? startOffset : argumentOffset);

	return toLocation(file.uri, fileName, lineStarts, tokenOffset === -1 ? startOffset : tokenOffset);
}

function getNameFromSignature(signature: string): string {
	return signature.replace(/\s+/g, '').split('(')[0];
}

function parseQtMacroArgument(argument: string, macroName: 'SIGNAL' | 'SLOT'): string | undefined {
	const prefixPattern = new RegExp(`^${macroName}\\s*\\(`);
	const prefix = prefixPattern.exec(argument);

	if (!prefix) {
		return undefined;
	}

	const openParenIndex = prefix[0].lastIndexOf('(');
	const closeParenIndex = findMatchingParen(argument, openParenIndex);

	if (closeParenIndex === -1 || argument.slice(closeParenIndex + 1).trim()) {
		return undefined;
	}

	return argument.slice(openParenIndex + 1, closeParenIndex).trim();
}

function splitTopLevelArguments(text: string): string[] {
	const args: string[] = [];
	let current = '';
	let depth = 0;

	for (const char of text) {
		if (char === '(') {
			depth += 1;
		}

		if (char === ')') {
			depth -= 1;
		}

		if (char === ',' && depth === 0) {
			args.push(current.trim());
			current = '';
			continue;
		}

		current += char;
	}

	if (current.trim()) {
		args.push(current.trim());
	}

	return args;
}

function findFunctionAtLine(functions: ParsedFunction[], line: number): ParsedFunction | undefined {
	return functions.find((fn) => line >= fn.startLine && line <= fn.endLine);
}

function findMatchingBrace(text: string, openBraceIndex: number): number {
	let depth = 0;

	for (let index = openBraceIndex; index < text.length; index += 1) {
		const char = text[index];

		if (char === '{') {
			depth += 1;
		}

		if (char === '}') {
			depth -= 1;

			if (depth === 0) {
				return index;
			}
		}
	}

	return -1;
}

function findMatchingParen(text: string, openParenIndex: number): number {
	let depth = 0;

	for (let index = openParenIndex; index < text.length; index += 1) {
		const char = text[index];

		if (char === '(') {
			depth += 1;
		}

		if (char === ')') {
			depth -= 1;

			if (depth === 0) {
				return index;
			}
		}
	}

	return -1;
}

function findStatementEnd(text: string, startIndex: number): number {
	const semicolonIndex = text.indexOf(';', startIndex);

	return semicolonIndex === -1 ? startIndex : semicolonIndex;
}

function getLineStarts(text: string): number[] {
	const starts = [0];

	for (let index = 0; index < text.length; index += 1) {
		if (text[index] === '\n') {
			starts.push(index + 1);
		}
	}

	return starts;
}

function toLocation(uri: string, fileName: string, lineStarts: number[], offset: number): SourceLocation {
	let low = 0;
	let high = lineStarts.length - 1;

	while (low <= high) {
		const mid = Math.floor((low + high) / 2);

		if (lineStarts[mid] <= offset) {
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}

	const line = Math.max(0, high);

	return {
		fileUri: uri,
		fileName,
		line,
		character: offset - lineStarts[line],
	};
}
