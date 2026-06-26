import * as assert from 'assert';
import { buildSignalGraph } from '../graphBuilder';
import { parseQtFile, parseQtFiles } from '../qtParser';

suite('Qt parser', () => {
	test('extracts function pointer connect relations', () => {
		const analysis = parseQtFile({
			uri: 'file:///workspace/mainwindow.cpp',
			text: `
void MainWindow::setup() {
	connect(button, &QPushButton::clicked, this, &MainWindow::handleClicked);
}
`,
		});

		assert.strictEqual(analysis.connections.length, 1);
		assert.strictEqual(analysis.connections[0].signal.className, 'QPushButton');
		assert.strictEqual(analysis.connections[0].signal.name, 'clicked');
		assert.strictEqual(analysis.connections[0].slot.className, 'MainWindow');
		assert.strictEqual(analysis.connections[0].slot.name, 'handleClicked');
		assert.strictEqual(analysis.connections[0].location.line, 2);
		assert.ok(analysis.connections[0].statement.includes('&QPushButton::clicked'));
	});

	test('extracts QObject::connect relations', () => {
		const analysis = parseQtFile({
			uri: 'file:///workspace/mainwindow.cpp',
			text: `
void MainWindow::setup() {
	QObject::connect(worker, &Worker::finished, this, &MainWindow::refresh);
}
`,
		});

		assert.strictEqual(analysis.connections.length, 1);
		assert.strictEqual(analysis.connections[0].signal.className, 'Worker');
		assert.strictEqual(analysis.connections[0].signal.name, 'finished');
		assert.strictEqual(analysis.connections[0].slot.className, 'MainWindow');
		assert.strictEqual(analysis.connections[0].slot.name, 'refresh');
	});

	test('extracts emits inside their containing function', () => {
		const analysis = parseQtFile({
			uri: 'file:///workspace/mainwindow.cpp',
			text: `
void MainWindow::handleClicked() {
	emit(requestReload());
}
`,
		});

		assert.strictEqual(analysis.emits.length, 1);
		assert.strictEqual(analysis.emits[0].signal.name, 'requestReload');
		assert.strictEqual(analysis.emits[0].emitterFunction?.name, 'handleClicked');
	});

	test('extracts SIGNAL and SLOT macro signatures and object expressions', () => {
		const analysis = parseQtFile({
			uri: 'file:///workspace/legacy.cpp',
			text: `
void Legacy::setup() {
	connect(this->xyWidget, SIGNAL(DropMousePolygonId(int)), this, SLOT(GetMousePolygonId(int)));
}
`,
		});

		assert.strictEqual(analysis.connections.length, 1);
		assert.strictEqual(analysis.connections[0].signal.name, 'DropMousePolygonId');
		assert.strictEqual(analysis.connections[0].signal.signature, 'DropMousePolygonId(int)');
		assert.strictEqual(analysis.connections[0].signal.objectExpression, 'this->xyWidget');
		assert.strictEqual(analysis.connections[0].slot.name, 'GetMousePolygonId');
		assert.strictEqual(analysis.connections[0].slot.signature, 'GetMousePolygonId(int)');
		assert.strictEqual(analysis.connections[0].syntax, 'macro');
	});

	test('extracts empty-argument SIGNAL and SLOT macro signatures', () => {
		const analysis = parseQtFile({
			uri: 'file:///workspace/legacy.cpp',
			text: `
void Legacy::setup() {
	connect(contourWindow, SIGNAL(DropUpdateRs()), this, SLOT(GetFinishReadRsSignal()));
}
`,
		});

		assert.strictEqual(analysis.connections.length, 1);
		assert.strictEqual(analysis.connections[0].signal.name, 'DropUpdateRs');
		assert.strictEqual(analysis.connections[0].signal.signature, 'DropUpdateRs()');
		assert.strictEqual(analysis.connections[0].slot.name, 'GetFinishReadRsSignal');
		assert.strictEqual(analysis.connections[0].slot.signature, 'GetFinishReadRsSignal()');
	});
});

suite('Signal graph builder', () => {
	test('builds full flow from function emit through connect to downstream slot', () => {
		const analysis = parseQtFiles([
			{
				uri: 'file:///workspace/contour.cpp',
				text: `
void NeuStationContourWindow::GetUpdateRsSignal() {
	emit(DropUpdateRs());
}
`,
			},
			{
				uri: 'file:///workspace/docking.cpp',
				text: `
void NeuStationDockingWindow::setup() {
	connect(contourWindow, SIGNAL(DropUpdateRs()), this, SLOT(GetFinishReadRsSignal()));
	connect(this, SIGNAL(DropFinishReadRsSignal()), mainWindow, SLOT(GetFinishReadRsSignal()));
}

void NeuStationDockingWindow::GetFinishReadRsSignal() {
	emit(DropFinishReadRsSignal());
}
`,
			},
			{
				uri: 'file:///workspace/mainwindow.cpp',
				text: `
void NeuStationMainWindow::GetFinishReadRsSignal() {
}
`,
			},
		]);

		const graph = buildSignalGraph({
			analysis,
			symbol: 'GetUpdateRsSignal',
			currentFileUri: 'file:///workspace/contour.cpp',
			currentLine: 1,
			maxDepth: 6,
		});

		const labels = graph.nodes.map((node) => node.label);
		assert.ok(labels.includes('NeuStationContourWindow::GetUpdateRsSignal'));
		assert.ok(labels.some((label) => label.includes('DropUpdateRs')));
		assert.ok(labels.some((label) => label.includes('connect contourWindow::DropUpdateRs() -> contourWindow::GetFinishReadRsSignal()')));
		assert.ok(labels.includes('NeuStationDockingWindow::GetFinishReadRsSignal'));
		assert.ok(labels.some((label) => label.includes('DropFinishReadRsSignal')));
		assert.ok(labels.includes('NeuStationMainWindow::GetFinishReadRsSignal'));
	});

	test('builds upstream and downstream graph for a selected slot function', () => {
		const analysis = parseQtFiles([
			{
				uri: 'file:///workspace/mainwindow.cpp',
				text: `
void MainWindow::setup() {
	connect(button, &QPushButton::clicked, this, &MainWindow::handleClicked);
	connect(this, &MainWindow::requestReload, worker, &Worker::reload);
}

void MainWindow::handleClicked() {
	emit requestReload();
}
`,
			},
			{
				uri: 'file:///workspace/worker.cpp',
				text: `
void Worker::reload() {
}
`,
			},
		]);

		const graph = buildSignalGraph({
			analysis,
			symbol: 'handleClicked',
			currentFileUri: 'file:///workspace/mainwindow.cpp',
			currentLine: 6,
			maxDepth: 6,
		});

		const labels = graph.nodes.map((node) => node.label);
		assert.ok(labels.some((label) => label.includes('QPushButton::clicked')));
		assert.ok(labels.includes('MainWindow::handleClicked'));
		assert.ok(labels.some((label) => label.includes('MainWindow::requestReload')));
		assert.ok(labels.includes('Worker::reload'));
		assert.ok(graph.nodes.some((node) => node.label === 'MainWindow::handleClicked' && node.selected));
	});

	test('keeps same-named functions separated by class', () => {
		const analysis = parseQtFiles([
			{
				uri: 'file:///workspace/a.cpp',
				text: `
void A::setup() {
	connect(this, &A::done, this, &A::refresh);
}
void A::refresh() {}
`,
			},
			{
				uri: 'file:///workspace/b.cpp',
				text: `
void B::setup() {
	connect(this, &B::done, this, &B::refresh);
}
void B::refresh() {}
`,
			},
		]);

		const graph = buildSignalGraph({
			analysis,
			symbol: 'done',
			currentFileUri: 'file:///workspace/a.cpp',
			currentLine: 2,
			maxDepth: 3,
		});

		const labels = graph.nodes.map((node) => node.label);
		assert.ok(labels.includes('A::refresh'));
		assert.ok(!labels.includes('B::refresh'));
	});

	test('shows selected macro connect as signal to connect to slot', () => {
		const analysis = parseQtFile({
			uri: 'file:///workspace/xy.cpp',
			text: `
void MainWindow::setup() {
	connect(this->xyWidget, SIGNAL(DropMousePolygonId(int)), this, SLOT(GetMousePolygonId(int)));
}
void MainWindow::GetMousePolygonId(int id) {}
`,
		});

		const graph = buildSignalGraph({
			analysis,
			symbol: 'DropMousePolygonId',
			currentFileUri: 'file:///workspace/xy.cpp',
			currentLine: 2,
			maxDepth: 3,
		});

		const labels = graph.nodes.map((node) => node.label);
		assert.ok(labels.some((label) => label.includes('connect this->xyWidget::DropMousePolygonId(int) -> this->xyWidget::GetMousePolygonId(int)')));
		assert.ok(labels.includes('MainWindow::GetMousePolygonId'));
	});

	test('does not create a standalone signal node when SIGNAL origin is unknown', () => {
		const analysis = parseQtFiles([
			{
				uri: 'file:///workspace/dock.cpp',
				text: `
void NeuPlanImageDockWindow::setup() {
	connect(dockPanelManager(), SIGNAL(dockPanelActivated(DockWidgetPanel*)), this, SLOT(onDockPanelActivated(DockWidgetPanel*)));
}

void NeuPlanImageDockWindow::onDockPanelActivated(DockWidgetPanel* panel) {
}
`,
			},
		]);

		const graph = buildSignalGraph({
			analysis,
			symbol: 'dockPanelActivated',
			currentFileUri: 'file:///workspace/dock.cpp',
			currentLine: 2,
			maxDepth: 3,
		});

		const labels = graph.nodes.map((node) => node.label);
		assert.ok(labels.some((label) => label.includes('connect dockPanelManager()::dockPanelActivated(DockWidgetPanel*) -> dockPanelManager()::onDockPanelActivated(DockWidgetPanel*)')));
		assert.ok(labels.includes('NeuPlanImageDockWindow::onDockPanelActivated'));
		assert.ok(!labels.includes('dockPanelManager()::dockPanelActivated(DockWidgetPanel*)'));
	});

	test('resolves this receiver slot in the connect file before same-named slots elsewhere', () => {
		const analysis = parseQtFiles([
			{
				uri: 'file:///workspace/dock.cpp',
				text: `
void NeuPlanImageDockWindow::setup() {
	connect(dockPanelManager(), SIGNAL(dockPanelActivated(DockWidgetPanel*)), this, SLOT(onDockPanelActivated(DockWidgetPanel*)));
}

void NeuPlanImageDockWindow::onDockPanelActivated(DockWidgetPanel* panel) {
}
`,
			},
			{
				uri: 'file:///workspace/center.cpp',
				text: `
void NeuPlanCenterDockWindow::onDockPanelActivated(DockWidgetPanel* panel) {
}
`,
			},
		]);

		const graph = buildSignalGraph({
			analysis,
			symbol: 'dockPanelActivated',
			currentFileUri: 'file:///workspace/dock.cpp',
			currentLine: 2,
			maxDepth: 3,
		});

		const labels = graph.nodes.map((node) => node.label);
		assert.ok(labels.includes('NeuPlanImageDockWindow::onDockPanelActivated'));
		assert.ok(!labels.includes('NeuPlanCenterDockWindow::onDockPanelActivated'));
	});

	test('resolves this receiver slot in same class when implementation is in another file', () => {
		const analysis = parseQtFiles([
			{
				uri: 'file:///workspace/setup.cpp',
				text: `
void NeuStationContourWindow::setup() {
	connect(contourWindow, SIGNAL(DropBrushSizeChangeFromStyle(int)), this, SLOT(GetBrushSizeChangeFromStyle(int)));
}
`,
			},
			{
				uri: 'file:///workspace/slot.cpp',
				text: `
void NeuStationContourWindow::GetBrushSizeChangeFromStyle(int value) {
}
`,
			},
		]);

		const graph = buildSignalGraph({
			analysis,
			symbol: 'DropBrushSizeChangeFromStyle',
			currentFileUri: 'file:///workspace/setup.cpp',
			currentLine: 2,
			maxDepth: 3,
		});

		const labels = graph.nodes.map((node) => node.label);
		assert.ok(labels.some((label) => label.includes('connect contourWindow::DropBrushSizeChangeFromStyle(int) -> contourWindow::GetBrushSizeChangeFromStyle(int)')));
		assert.ok(labels.includes('NeuStationContourWindow::GetBrushSizeChangeFromStyle'));
	});
});
