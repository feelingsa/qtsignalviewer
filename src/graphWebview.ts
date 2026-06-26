import * as vscode from 'vscode';
import { SignalGraph } from './qtTypes';

export class GraphWebviewPanel {
	private panel: vscode.WebviewPanel | undefined;

	constructor(private readonly extensionUri: vscode.Uri) {}

	show(graph: SignalGraph, title: string): void {
		if (!this.panel) {
			this.panel = vscode.window.createWebviewPanel(
				'qtsignalviewer.graph',
				'Qt Signal Graph',
				vscode.ViewColumn.Beside,
				{
					enableScripts: true,
					retainContextWhenHidden: true,
					localResourceRoots: [this.extensionUri],
				},
			);

			this.panel.onDidDispose(() => {
				this.panel = undefined;
			});

			this.panel.webview.onDidReceiveMessage(async (message: { type?: string; fileUri?: string; line?: number; character?: number }) => {
				if (message.type !== 'openLocation' || !message.fileUri) {
					return;
				}

				const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(message.fileUri));
				const editor = await vscode.window.showTextDocument(document, vscode.ViewColumn.One);
				const position = new vscode.Position(message.line ?? 0, message.character ?? 0);
				editor.selection = new vscode.Selection(position, position);
				editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
			});
		}

		this.panel.title = title;
		this.panel.webview.html = getWebviewHtml(this.panel.webview, graph);
		this.panel.reveal(vscode.ViewColumn.Beside);
	}
}

function getWebviewHtml(webview: vscode.Webview, graph: SignalGraph): string {
	const nonce = getNonce();
	const graphJson = JSON.stringify(graph).replace(/</g, '\\u003c');
	const cspSource = webview.cspSource;

	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
	<title>Qt Signal Graph</title>
	<style nonce="${nonce}">
		:root {
			color-scheme: dark;
			--bg: #101214;
			--grid: rgba(255, 255, 255, 0.045);
			--panel: #202326;
			--panel-strong: #2d3338;
			--text: #e8edf1;
			--muted: #97a2ad;
			--line: rgba(184, 194, 204, 0.38);
			--green: #44d07b;
			--blue: #58a6ff;
			--amber: #f0b85a;
		}

		* {
			box-sizing: border-box;
		}

		html,
		body {
			width: 100%;
			height: 100%;
			margin: 0;
			overflow: hidden;
			background:
				linear-gradient(var(--grid) 1px, transparent 1px),
				linear-gradient(90deg, var(--grid) 1px, transparent 1px),
				var(--bg);
			background-size: 28px 28px;
			color: var(--text);
			font: 12px/1.4 "Cascadia Code", "JetBrains Mono", Consolas, monospace;
		}

		#toolbar {
			position: absolute;
			top: 12px;
			left: 12px;
			z-index: 2;
			display: flex;
			gap: 8px;
			align-items: center;
			padding: 8px 10px;
			border: 1px solid rgba(255, 255, 255, 0.08);
			background: rgba(20, 23, 26, 0.86);
			backdrop-filter: blur(10px);
		}

		button {
			min-width: 30px;
			height: 28px;
			border: 1px solid rgba(255, 255, 255, 0.1);
			background: #24292e;
			color: var(--text);
			cursor: pointer;
		}

		button:hover {
			background: #303840;
		}

		#empty {
			position: absolute;
			inset: 0;
			display: none;
			place-items: center;
			padding: 24px;
			color: var(--muted);
			text-align: center;
		}

		svg {
			width: 100vw;
			height: 100vh;
			cursor: grab;
			user-select: none;
		}

		svg.dragging {
			cursor: grabbing;
		}

		.edge {
			stroke: var(--line);
			stroke-width: 1.4;
			fill: none;
		}

		.edge.incoming {
			stroke: rgba(88, 166, 255, 0.62);
			stroke-width: 2.2;
		}

		.edge.outgoing {
			stroke: rgba(68, 208, 123, 0.62);
			stroke-width: 2.2;
		}

		.edge-label {
			fill: var(--muted);
			font-size: 11px;
		}

		.edge-label.incoming {
			fill: rgba(146, 197, 253, 0.9);
		}

		.edge-label.outgoing {
			fill: rgba(134, 239, 172, 0.9);
		}

		.node rect {
			fill: var(--panel);
			stroke: rgba(255, 255, 255, 0.12);
			stroke-width: 1;
		}

		.node.selected rect {
			fill: rgba(30, 70, 47, 0.92);
			stroke: var(--green);
			stroke-width: 2;
		}

		.node text.title {
			fill: var(--text);
			font-weight: 700;
		}

		.node text.detail {
			fill: var(--muted);
		}

		.node {
			cursor: pointer;
		}
	</style>
</head>
<body>
	<div id="toolbar">
		<span>Qt Signal Graph</span>
		<button id="zoomIn" title="Zoom in">+</button>
		<button id="zoomOut" title="Zoom out">-</button>
		<button id="reset" title="Reset view">1:1</button>
	</div>
	<div id="empty">No Qt signal, slot, connect, or emit relationship was found for the current cursor symbol.</div>
	<svg id="canvas" role="img" aria-label="Qt signal graph">
		<defs>
			<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
				<path d="M 0 0 L 10 5 L 0 10 z" fill="rgba(184, 194, 204, 0.6)"></path>
			</marker>
			<marker id="arrowIncoming" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
				<path d="M 0 0 L 10 5 L 0 10 z" fill="rgba(88, 166, 255, 0.72)"></path>
			</marker>
			<marker id="arrowOutgoing" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
				<path d="M 0 0 L 10 5 L 0 10 z" fill="rgba(68, 208, 123, 0.72)"></path>
			</marker>
		</defs>
		<g id="viewport">
			<g id="edges"></g>
			<g id="nodes"></g>
		</g>
	</svg>
	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		const graph = ${graphJson};
		const svg = document.getElementById('canvas');
		const viewport = document.getElementById('viewport');
		const edgesLayer = document.getElementById('edges');
		const nodesLayer = document.getElementById('nodes');
		const empty = document.getElementById('empty');
		const nodeSize = { width: 360, height: 116 };
		let transform = { x: window.innerWidth * 0.18, y: window.innerHeight * 0.2, scale: 1 };
		let drag = null;
		let pan = null;
		let selectedNodeId = graph.root;
		const positions = new Map();

		if (!graph.nodes.length) {
			empty.style.display = 'grid';
		}

		layout();
		render();

		document.getElementById('zoomIn').addEventListener('click', () => zoomBy(1.15));
		document.getElementById('zoomOut').addEventListener('click', () => zoomBy(0.87));
		document.getElementById('reset').addEventListener('click', () => {
			transform = { x: window.innerWidth * 0.18, y: window.innerHeight * 0.2, scale: 1 };
			updateViewport();
		});

		svg.addEventListener('wheel', (event) => {
			event.preventDefault();
			const nextScale = clamp(transform.scale * (event.deltaY < 0 ? 1.08 : 0.92), 0.25, 2.5);
			transform.scale = nextScale;
			updateViewport();
		}, { passive: false });

		svg.addEventListener('pointerdown', (event) => {
			if (event.target.closest('.node')) {
				return;
			}

			pan = { startX: event.clientX, startY: event.clientY, x: transform.x, y: transform.y };
			svg.classList.add('dragging');
		});

		window.addEventListener('pointermove', (event) => {
			if (pan) {
				transform.x = pan.x + event.clientX - pan.startX;
				transform.y = pan.y + event.clientY - pan.startY;
				updateViewport();
			}

			if (drag) {
				const point = screenToWorld(event.clientX, event.clientY);
				positions.set(drag.id, { x: point.x - drag.offsetX, y: point.y - drag.offsetY });
				renderEdges();
				renderNodes();
			}
		});

		window.addEventListener('pointerup', () => {
			drag = null;
			pan = null;
			svg.classList.remove('dragging');
		});

		function layout() {
			const outgoing = new Map();
			const incoming = new Map();

			for (const node of graph.nodes) {
				outgoing.set(node.id, []);
				incoming.set(node.id, []);
			}

			for (const edge of graph.edges) {
				outgoing.get(edge.from)?.push(edge.to);
				incoming.get(edge.to)?.push(edge.from);
			}

			const levels = new Map();
			const queue = [{ id: graph.root, level: 0 }];

			while (queue.length) {
				const item = queue.shift();
				if (!item || levels.has(item.id)) {
					continue;
				}

				levels.set(item.id, item.level);
				for (const next of sortedChildren(item.id, outgoing)) {
					queue.push({ id: next, level: item.level + 1 });
				}
			}

			for (const node of graph.nodes) {
				if (!levels.has(node.id)) {
					const parentLevels = (incoming.get(node.id) || []).map((id) => levels.get(id)).filter((level) => Number.isFinite(level));
					levels.set(node.id, parentLevels.length ? Math.max(...parentLevels) + 1 : 0);
				}
			}

			const byLevel = new Map();
			for (const node of graph.nodes) {
				const level = levels.get(node.id) || 0;
				const bucket = byLevel.get(level) || [];
				bucket.push(node);
				byLevel.set(level, bucket);
			}

			const orderedLevels = [...byLevel.keys()].sort((a, b) => a - b);
			for (const level of orderedLevels) {
				const bucket = byLevel.get(level).sort((a, b) => nodeOrderScore(a.id, incoming, positions) - nodeOrderScore(b.id, incoming, positions));
				const columnX = level * 470;
				const totalHeight = (bucket.length - 1) * 166;
				bucket.forEach((node, index) => {
					positions.set(node.id, {
						x: columnX,
						y: index * 166 - totalHeight / 2,
					});
				});
			}
		}

		function render() {
			updateViewport();
			renderEdges();
			renderNodes();
		}

		function renderEdges() {
			edgesLayer.replaceChildren();

			for (const edge of graph.edges) {
				const from = positions.get(edge.from);
				const to = positions.get(edge.to);

				if (!from || !to) {
					continue;
				}

				const forward = to.x >= from.x;
				const startX = forward ? from.x + nodeSize.width : from.x;
				const startY = from.y + nodeSize.height / 2;
				const endX = forward ? to.x : to.x + nodeSize.width;
				const endY = to.y + nodeSize.height / 2;
				const midX = startX + (endX - startX) / 2;
				const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
				const edgeClass = getEdgeClass(edge);
				path.setAttribute('class', 'edge' + edgeClass);
				path.setAttribute('marker-end', 'url(#' + getArrowMarkerId(edge) + ')');
				path.setAttribute('d', 'M ' + startX + ' ' + startY + ' C ' + midX + ' ' + startY + ', ' + midX + ' ' + endY + ', ' + endX + ' ' + endY);
				edgesLayer.appendChild(path);

				const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
				label.setAttribute('class', 'edge-label' + edgeClass);
				label.setAttribute('x', String((startX + endX) / 2));
				label.setAttribute('y', String((startY + endY) / 2 - 8));
				label.textContent = edge.label;
				edgesLayer.appendChild(label);
			}
		}

		function renderNodes() {
			nodesLayer.replaceChildren();

			for (const node of graph.nodes) {
				const position = positions.get(node.id);
				if (!position) {
					continue;
				}

				const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
				group.setAttribute('class', 'node ' + node.kind + (node.id === selectedNodeId ? ' selected' : ''));
				group.setAttribute('transform', 'translate(' + position.x + ', ' + position.y + ')');
				group.addEventListener('click', () => {
					selectedNodeId = node.id;
					renderEdges();
					renderNodes();
					vscode.postMessage({
						type: 'openLocation',
						fileUri: node.location.fileUri,
						line: node.location.line,
						character: node.location.character
					});
				});
				group.addEventListener('pointerdown', (event) => {
					event.stopPropagation();
					const point = screenToWorld(event.clientX, event.clientY);
					drag = { id: node.id, offsetX: point.x - position.x, offsetY: point.y - position.y };
				});

				const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
				rect.setAttribute('width', String(nodeSize.width));
				rect.setAttribute('height', String(nodeSize.height));
				rect.setAttribute('rx', '6');
				group.appendChild(rect);

				const lines = node.lines && node.lines.length ? node.lines : [node.label, node.detail];
				const renderedLines = lines.flatMap((line, index) => wrapText(line, 48).map((text) => ({
					text,
					className: index === 0 ? 'title' : 'detail'
				}))).slice(0, 5);

				renderedLines.forEach((line, index) => {
					const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
					text.setAttribute('class', line.className);
					text.setAttribute('x', '14');
					text.setAttribute('y', String(24 + index * 18));
					text.textContent = line.text;
					group.appendChild(text);
				});

				nodesLayer.appendChild(group);
			}
		}

		function updateViewport() {
			viewport.setAttribute('transform', 'translate(' + transform.x + ' ' + transform.y + ') scale(' + transform.scale + ')');
		}

		function screenToWorld(x, y) {
			return {
				x: (x - transform.x) / transform.scale,
				y: (y - transform.y) / transform.scale
			};
		}

		function zoomBy(amount) {
			transform.scale = clamp(transform.scale * amount, 0.25, 2.5);
			updateViewport();
		}

		function clamp(value, min, max) {
			return Math.min(max, Math.max(min, value));
		}

		function getEdgeClass(edge) {
			if (edge.to === selectedNodeId) {
				return ' incoming';
			}

			if (edge.from === selectedNodeId) {
				return ' outgoing';
			}

			return '';
		}

		function getArrowMarkerId(edge) {
			if (edge.to === selectedNodeId) {
				return 'arrowIncoming';
			}

			if (edge.from === selectedNodeId) {
				return 'arrowOutgoing';
			}

			return 'arrow';
		}

		function sortedChildren(nodeId, outgoing) {
			return [...(outgoing.get(nodeId) || [])].sort((a, b) => {
				const aNode = graph.nodes.find((node) => node.id === a);
				const bNode = graph.nodes.find((node) => node.id === b);
				return kindRank(aNode?.kind) - kindRank(bNode?.kind) || String(aNode?.label || '').localeCompare(String(bNode?.label || ''));
			});
		}

		function kindRank(kind) {
			return { function: 0, emit: 1, signal: 2, connect: 3, slot: 4 }[kind] ?? 9;
		}

		function nodeOrderScore(nodeId, incoming, positionsMap) {
			const parents = incoming.get(nodeId) || [];
			const parentPositions = parents.map((id) => positionsMap.get(id)).filter(Boolean);
			if (!parentPositions.length) {
				return graph.nodes.findIndex((node) => node.id === nodeId);
			}
			return parentPositions.reduce((sum, position) => sum + position.y, 0) / parentPositions.length;
		}

		function wrapText(value, max) {
			const normalized = String(value || '').replace(/\\s+/g, ' ').trim();
			const lines = [];
			let remaining = normalized;

			while (remaining.length > max) {
				let breakAt = remaining.lastIndexOf(' ', max);
				if (breakAt < 20) {
					breakAt = max;
				}
				lines.push(remaining.slice(0, breakAt).trim());
				remaining = remaining.slice(breakAt).trim();
			}

			if (remaining) {
				lines.push(remaining);
			}

			return lines.length ? lines : [''];
		}
	</script>
</body>
</html>`;
}

function getNonce(): string {
	let text = '';
	const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

	for (let i = 0; i < 32; i += 1) {
		text += possible.charAt(Math.floor(Math.random() * possible.length));
	}

	return text;
}
