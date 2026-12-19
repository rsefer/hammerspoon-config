import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { default: SDCWindows } = require('../compiled/lib/SDCWindows.js');
const { detectDeskSetup, applyMonitors, secondaryMonitorNames } = require('../compiled/lib/defaults.js');
const { sizes } = require('../compiled/lib/window-sizes.js');
const { parseLayoutFile } = require('../compiled/lib/window-layout.js');

const testMonitors = {
	primaryMonitorName: 'PRIMARY-UUID',
	secondaryMonitorMain: 'Studio Display',
	secondaryMonitorAlt: 'DELL P2415Q',
	tertiaryMonitorNames: ['RTKFHD']
};

const testLists = {
	browsers: [{ name: 'Safari', bundleID: 'com.apple.Safari', ignoreWindowTitles: ['Updating'] }],
	terminals: [{ name: 'Terminal', bundleID: 'com.apple.Terminal' }],
	ignoreTitles: ['MenuBarCover'],
	windowRules: []
};

function fixture(rejections = 1) {
	const source = { id: 1, frame: { x: 0, y: 0, w: 1280, h: 800 }, fullFrame: { x: 0, y: 0, w: 1280, h: 800 } };
	const destination = { id: 2, frame: { x: 1280, y: 0, w: 2560, h: 1440 }, fullFrame: { x: 1280, y: 0, w: 2560, h: 1440 } };
	const screens = [source, destination];
	const timers = [];
	globalThis.HSRect = class {
		constructor(x, y, w, h) {
			Object.assign(this, { x, y, w, h });
		}
	};
	globalThis.hs = {
		userdefaults: { get: () => null },
		fs: { read: () => readFileSync(new URL('./fixtures/layouts.json', import.meta.url), 'utf8') },
		screen: { all: () => screens, primary: () => screens[0] },
		timer: {
			doAfter(delay, callback) {
				assert.equal(delay, 0.2);
				const timer = { callback, stopped: false, stop() { this.stopped = true; } };
				timers.push(timer);
				return timer;
			}
		},
		application: { runningApplications: () => [] }
	};
	const manager = new SDCWindows();
	let frame = { x: 0, y: 0, w: 1000, h: 700 };
	let writes = 0;
	const window = {
		pid: 10,
		id: 20,
		screen: source,
		application: { name: 'Code', isRunning: true },
		get frame() { return frame; },
		set frame(value) {
			writes++;
			this.screen = destination;
			frame = writes <= rejections ? { ...value, w: 1000, h: 700 } : value;
		}
	};
	return {
		manager, window, destination, screens,
		writes: () => writes,
		flush() {
			let callbacks = 0;
			while (timers.length) {
				assert.ok(callbacks++ < 10, 'retries must be bounded');
				const timer = timers.shift();
				if (!timer.stopped) timer.callback();
			}
		}
	};
}

test('desk setup detects an additional display even when its ID is not configured', () => {
	const state = fixture(0);
	state.screens[1].name = 'Side Display';
	assert.equal(detectDeskSetup(state.screens), 'laptopWithSide');
	assert.equal(detectDeskSetup(state.screens.slice(0, 1)), 'laptop');
});

test('apps target the RTKFHD display by name in laptop-with-side setup', () => {
	const state = fixture(0);
	state.screens[1].name = 'RTKFHD';
	state.manager.currentDeskSetup = 'laptopWithSide';
	const codeLayout = state.manager.windowLayout.find(layout => layout.apps.includes('Code'));
	assert.equal(state.manager.chooseScreen(codeLayout.screens), state.screens[1]);
});

test('cross-monitor placement corrects clamped sizes with bounded retries', () => {
	for (const rejections of [0, 1, 2, Infinity]) {
		const state = fixture(rejections);
		state.manager.placeWindow(state.window, state.destination, sizes.full);
		state.flush();
		assert.equal(state.writes(), Math.min(rejections + 1, 3));
		if (rejections !== Infinity) {
			assert.deepEqual(state.window.frame, state.manager.layoutFrame(state.destination, sizes.full));
		}
		assert.equal(state.manager.pendingPlacements.size, 0);
	}
});

test('Dock space stays reserved on the primary display at each Dock edge', () => {
	for (const dock of [
		{ name: 'bottom', frame: { x: 1280, y: 0, w: 2560, h: 1370 }, expected: { x: 0, y: 24, w: 1280, h: 706 } },
		{ name: 'left', frame: { x: 1350, y: 0, w: 2490, h: 1440 }, expected: { x: 70, y: 24, w: 1210, h: 776 } },
		{ name: 'right', frame: { x: 1280, y: 0, w: 2490, h: 1440 }, expected: { x: 0, y: 24, w: 1210, h: 776 } }
	]) {
		const state = fixture(0);
		const [primary, secondary] = state.screens;
		primary.frame = { x: 0, y: 24, w: 1280, h: 776 };
		secondary.frame = dock.frame;
		assert.deepEqual({ ...state.manager.usableFrame(primary) }, dock.expected, `${dock.name} Dock inset`);
		assert.deepEqual({ ...state.manager.usableFrame(secondary) }, { ...secondary.fullFrame }, 'secondary bounds remain unchanged');
	}
});

test('usable frame matches the built-in display menu bar and Dock insets', () => {
	const state = fixture(0);
	state.screens.splice(1);
	const [screen] = state.screens;
	screen.fullFrame = { x: 0, y: 0, w: 1512, h: 982 };
	screen.frame = { x: 0, y: 33, w: 1512, h: 901 };
	globalThis.hs.screen.primary = () => screen;
	assert.deepEqual({ ...state.manager.usableFrame(screen) }, { x: 0, y: 33, w: 1512, h: 901 });
	assert.deepEqual({ ...state.manager.layoutFrame(screen, sizes.full) }, { x: 8, y: 41, w: 1496, h: 885 });
});

test('correctly aligned windows receive no redundant frame writes', () => {
	const state = fixture(0);
	state.manager.placeWindow(state.window, state.destination, sizes.full);
	state.flush();
	state.manager.placeWindow(state.window, state.destination, sizes.full);
	state.flush();
	assert.equal(state.writes(), 1);
});

test('new Messages windows use the laptop layout', () => {
	const state = fixture(0);
	state.screens.splice(1);
	globalThis.hs.screen.primary = () => state.screens[0];
	const window = { ...state.window, title: 'Messages' };
	const app = {
		name: 'Messages', bundleID: 'com.apple.MobileSMS', isRunning: true,
		allWindows: [window], mainWindow: window
	};
	window.application = app;
	state.manager.processCreatedWindow(window);
	assert.deepEqual(window.frame, state.manager.layoutFrame(state.screens[0], sizes.halves.right));
});

test('reset places Messages even when name lookup matches its assistant extension', () => {
	const state = fixture(0);
	state.screens.splice(1);
	globalThis.hs.screen.primary = () => state.screens[0];
	const window = { ...state.window, title: 'Messages' };
	const app = {
		pid: 10, name: 'Messages', bundleID: 'com.apple.MobileSMS', isRunning: true,
		allWindows: [window], mainWindow: window
	};
	const helper = {
		pid: 11, name: 'Messages Assistant Extension',
		bundleID: 'com.apple.messages.AssistantExtension', isRunning: true, allWindows: []
	};
	window.application = app;
	globalThis.hs.application.matchingName = name => name === 'Messages' ? helper : null;
	globalThis.hs.application.matchingBundleID = bundleID => bundleID === app.bundleID ? app : null;
	state.manager.resetAllApps(false);
	assert.deepEqual(window.frame, state.manager.layoutFrame(state.screens[0], sizes.halves.right));
});

test('reset skips fullscreen windows but still places other windows', () => {
	const state = fixture(0);
	const fullscreen = { ...state.window, id: 21, isFullscreen: true };
	const originalFrame = fullscreen.frame;
	const app = {
		pid: 10, name: 'Code', bundleID: 'com.microsoft.VSCode', isRunning: true,
		allWindows: [fullscreen, state.window]
	};
	globalThis.hs.application.matchingName = name => name === 'Code' ? app : null;
	globalThis.hs.application.matchingBundleID = () => null;
	state.manager.resetAllApps(false);
	state.flush();
	assert.equal(fullscreen.frame, originalFrame);
	assert.equal(state.writes(), 1);
});

test('cross-monitor corrections stop if the window enters fullscreen', () => {
	const state = fixture();
	state.manager.placeWindow(state.window, state.destination, sizes.full);
	state.window.isFullscreen = true;
	state.flush();
	assert.equal(state.writes(), 1);
});

test('new placements cancel stale corrections', () => {
	const state = fixture();
	state.manager.placeWindow(state.window, state.destination, sizes.full);
	state.manager.placeWindow(state.window, state.destination, sizes.halves.left);
	state.flush();
	assert.equal(state.writes(), 2);
	assert.deepEqual(state.window.frame, state.manager.layoutFrame(state.destination, sizes.halves.left));
});

test('disconnection, app termination, and stop cancel corrections', () => {
	for (const reason of ['disconnect', 'terminate', 'stop']) {
		const state = fixture();
		state.manager.placeWindow(state.window, state.destination, sizes.full);
		if (reason === 'disconnect') state.screens.pop();
		if (reason === 'terminate') state.window.application.isRunning = false;
		if (reason === 'stop') state.manager.stop();
		state.flush();
		assert.equal(state.writes(), 1);
		assert.equal(state.manager.pendingPlacements.size, 0);
	}
});

const snapshotDir = '/home/test/Library/Application Support/com.raycast.macos/cloud-sync/settings-snapshots';

function gapFixture(watchedPath = snapshotDir) {
	const state = fixture(0);
	const snapshot = { gaps: { innerGap: 8, outerGap: 8 }, broken: false };
	const snapshotJSON = gaps => JSON.stringify({
		tables: { internal_extensions: [{ id: 'e:r:window-management', syncedMeta: gaps }] }
	});
	let callback;
	let layoutsCallback;
	let layoutsDestroyed = false;
	let destroyed = false;
	const watcher = {
		setCallback(fn) { callback = fn; return this; },
		start() { return this; },
		destroy() { destroyed = true; }
	};
	const layoutsWatcher = {
		setCallback(fn) { layoutsCallback = fn; return this; },
		start() { return this; },
		destroy() { layoutsDestroyed = true; }
	};
	const readLayouts = globalThis.hs.fs.read;
	globalThis.hs.fs = {
		homeDirectory: () => '/home/test',
		read(path) {
			if (path === `${snapshotDir}/new.json`) return snapshot.broken ? '{ not json' : snapshotJSON(snapshot.gaps);
			if (path === `${snapshotDir}/old.json`) return snapshotJSON({ innerGap: 99, outerGap: 99 });
			return readLayouts(path);
		},
		list: path => path === snapshotDir ? ['old.json', 'new.json', 'notes.txt'] : null,
		attributes: path => path.startsWith(watchedPath) || watchedPath.startsWith(path) ? { modificationDate: path.endsWith('new.json') ? 200 : 100 } : null,
		createPathWatcher(path) {
			if (path === '~/dotfiles/config') return layoutsWatcher;
			assert.equal(path, watchedPath);
			return watcher;
		}
	};
	globalThis.hs.application.matchingName = () => null;
	globalThis.hs.application.matchingBundleID = () => null;
	const filterListeners = {};
	globalThis.hs.windowfilter = {
		create(rules) {
			filterListeners.rules = rules;
			return {
				on(event, listener) { filterListeners[event] = listener; },
				off(event, listener) { if (filterListeners[event] === listener) delete filterListeners[event]; }
			};
		}
	};
	state.manager.start();
	return {
		...state, snapshot, filterListeners,
		changed(paths, flags = paths.map(() => [])) { callback(paths, flags); },
		layoutsChanged(paths, flags = paths.map(() => [])) { layoutsCallback(paths, flags); },
		destroyed: () => destroyed,
		layoutsDestroyed: () => layoutsDestroyed
	};
}

test('the newest Raycast snapshot sets the gaps, and only relevant changes re-read it', () => {
	const state = gapFixture();
	assert.deepEqual(state.manager.raycastGaps, { innerGap: 8, outerGap: 8 });
	state.snapshot.gaps = { innerGap: 12, outerGap: 16 };
	state.changed(['/home/test/Library/Application Support/unrelated/file']);
	assert.deepEqual(state.manager.raycastGaps, { innerGap: 8, outerGap: 8 });
	state.changed([`${snapshotDir}/new.json`]);
	assert.deepEqual(state.manager.raycastGaps, { innerGap: 12, outerGap: 16 });
	state.snapshot.gaps = { innerGap: 20, outerGap: 4 };
	state.changed([snapshotDir], [['mustScanSubDirs']]);
	assert.deepEqual(state.manager.raycastGaps, { innerGap: 20, outerGap: 4 });
	state.manager.stop();
	assert.equal(state.destroyed(), true);
});

test('a failed gap refresh keeps the previous gaps, warns once, and recovers', () => {
	const state = gapFixture();
	state.snapshot.gaps = { innerGap: 10, outerGap: 11 };
	state.changed([`${snapshotDir}/new.json`]);
	state.snapshot.broken = true;
	const originalWarn = console.warn;
	const warnings = [];
	console.warn = message => warnings.push(message);
	try {
		state.changed([`${snapshotDir}/new.json`]);
		state.changed([`${snapshotDir}/new.json`]);
	} finally {
		console.warn = originalWarn;
	}
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /Could not refresh Raycast gaps/);
	assert.deepEqual(state.manager.raycastGaps, { innerGap: 10, outerGap: 11 });
	state.snapshot.broken = false;
	state.snapshot.gaps = { innerGap: 6, outerGap: 7 };
	state.changed([`${snapshotDir}/new.json`]);
	assert.deepEqual(state.manager.raycastGaps, { innerGap: 6, outerGap: 7 });
	state.manager.stop();
});

test('invalid gap values are rejected and stopping ignores later snapshot changes', () => {
	const state = gapFixture();
	const originalWarn = console.warn;
	console.warn = () => {};
	try {
		state.snapshot.gaps = { innerGap: -1, outerGap: 8 };
		state.changed([`${snapshotDir}/new.json`]);
		assert.deepEqual(state.manager.raycastGaps, { innerGap: 8, outerGap: 8 });
	} finally {
		console.warn = originalWarn;
	}
	state.manager.stop();
	state.snapshot.gaps = { innerGap: 20, outerGap: 20 };
	state.changed([`${snapshotDir}/new.json`]);
	assert.deepEqual(state.manager.raycastGaps, { innerGap: 8, outerGap: 8 });
});

test('one window filter places new layout-app windows after a short settle and ignores other apps', () => {
	const state = gapFixture();
	state.screens.splice(1);
	globalThis.hs.screen.primary = () => state.screens[0];
	assert.deepEqual(Object.keys(state.filterListeners).sort(), ['rules', 'windowCreated', 'windowMoved']);
	const messages = { ...state.window, title: 'Kathryn' };
	messages.application = { name: 'Messages', bundleID: 'com.apple.MobileSMS', isRunning: true, allWindows: [messages], mainWindow: messages };
	const stranger = { ...state.window, title: 'Doc', frame: { x: 0, y: 0, w: 100, h: 100 } };
	stranger.application = { name: 'NoLayoutApp', bundleID: 'com.example.none', isRunning: true, allWindows: [stranger], mainWindow: stranger };
	state.filterListeners.windowCreated(stranger, 'NoLayoutApp', 'windowCreated');
	state.filterListeners.windowCreated(null, null, 'windowCreated');
	state.filterListeners.windowCreated(messages, 'Messages', 'windowCreated');
	state.flush();
	assert.deepEqual(messages.frame, state.manager.layoutFrame(state.screens[0], sizes.halves.right));
	assert.deepEqual(stranger.frame, { x: 0, y: 0, w: 100, h: 100 });
	state.manager.stop();
});

test('window moves only re-snap terminal windows', () => {
	const state = gapFixture();
	const snapped = [];
	state.manager.moveWindowIfCloseToPreset = window => snapped.push(window.application.name);
	const rex = { ...state.window, application: { name: 'Rex', isRunning: true } };
	const code = { ...state.window, application: { name: 'Code', isRunning: true } };
	state.filterListeners.windowMoved(code, 'Code', 'windowMoved');
	state.filterListeners.windowMoved(rex, 'Rex', 'windowMoved');
	assert.deepEqual(snapped, ['Rex']);
	state.manager.stop();
});

test('stopping removes the window listeners and cancels pending created-window work', () => {
	const state = gapFixture();
	state.screens.splice(1);
	globalThis.hs.screen.primary = () => state.screens[0];
	const messages = { ...state.window, title: 'Kathryn' };
	messages.application = { name: 'Messages', bundleID: 'com.apple.MobileSMS', isRunning: true, allWindows: [messages], mainWindow: messages };
	const before = { ...messages.frame };
	const created = state.filterListeners.windowCreated;
	created(messages, 'Messages', 'windowCreated');
	state.manager.stop();
	assert.equal(state.filterListeners.windowCreated, undefined);
	assert.equal(state.filterListeners.windowMoved, undefined);
	state.flush();
	assert.deepEqual(messages.frame, before);
	assert.equal(state.manager.start().windowFilter !== null, true);
	state.manager.stop();
});

test('layout JSON resolves groups, monitor settings and size presets', () => {
	fixture(0);
	const { monitors, windowLayout: [layout] } = parseLayoutFile(JSON.stringify({
		monitors: testMonitors,
		...testLists,
		appGroups: [{
			apps: ['$terminals', 'Code'],
			screens: { desk: '$secondaryMonitorAlt', laptop: null, side: '$tertiaryMonitorNames' },
			sizes: { desk: 'thirds.left2', laptop: [0, 0, 50, 60] }
		}]
	}));
	assert.deepEqual(layout.apps, ['com.apple.Terminal', 'Terminal', 'Code']);
	assert.deepEqual(monitors, testMonitors);
	assert.deepEqual(layout.screens, { desk: 'DELL P2415Q', laptop: null, side: ['RTKFHD'] });
	assert.deepEqual(layout.sizes.desk, sizes.thirds.left2);
	assert.deepEqual(layout.sizes.laptop, [0, 0, 50, 60]);
});

test('layout JSON rejects unknown groups, settings and size presets', () => {
	fixture(0);
	const parse = group => parseLayoutFile(JSON.stringify({ monitors: testMonitors,
		...testLists, appGroups: [{ apps: [], screens: {}, sizes: {}, ...group }] }));
	assert.throws(() => parse({ apps: ['$nope'] }), /unknown group/);
	assert.throws(() => parse({ screens: { desk: '$nope' } }), /unknown monitor/);
	assert.throws(() => parse({ sizes: { desk: 'halves.nope' } }), /unknown size preset/);
	assert.throws(() => parse({ sizes: { desk: [0, 0] } }), /\[x, y, width, height\]/);
});

test('a missing layouts file leaves the manager with no layouts instead of throwing', () => {
	const state = fixture(0);
	globalThis.hs.fs.read = () => null;
	const errors = [];
	const original = console.error;
	console.error = message => errors.push(message);
	try {
		assert.deepEqual(new SDCWindows().windowLayout, []);
	} finally {
		console.error = original;
	}
	assert.match(errors[0], /Could not load window layouts/);
	assert.ok(state.manager.windowLayout.length > 0);
});

test('editing the layouts file reloads layouts and re-applies them; bad edits keep the old ones', () => {
	const state = gapFixture();
	const app = { pid: 10, name: 'Code', bundleID: 'com.microsoft.VSCode', isRunning: true, allWindows: [state.window] };
	globalThis.hs.application.matchingName = name => name === 'Code' ? app : null;
	const original = state.manager.windowLayout;
	const log = console.log;
	const error = console.error;
	console.log = () => {};
	console.error = () => {};
	try {
		state.layoutsChanged(['/home/test/dotfiles/config/other.json']);
		assert.equal(state.manager.windowLayout, original);

		globalThis.hs.fs.read = () => JSON.stringify({
			monitors: state.manager.monitors,
			...testLists,
			appGroups: [{ apps: ['Code'], screens: { laptop: null }, sizes: { laptop: 'halves.left' } }]
		});
		state.layoutsChanged(['/home/test/dotfiles/config/layouts.json']);
		assert.equal(state.manager.windowLayout.length, 1);
		assert.equal(state.writes(), 1);

		globalThis.hs.fs.read = () => '{ not json';
		state.layoutsChanged(['/home/test/dotfiles/config/layouts.json']);
		assert.equal(state.manager.windowLayout.length, 1);
	} finally {
		console.log = log;
		console.error = error;
	}
	state.manager.stop();
	assert.equal(state.layoutsDestroyed(), true);
});

test('layout JSON requires valid monitors', () => {
	fixture(0);
	const parse = monitors => parseLayoutFile(JSON.stringify({ monitors, ...testLists, appGroups: [] }));
	assert.throws(() => parseLayoutFile(JSON.stringify({ appGroups: [] })), /monitors/);
	assert.throws(() => parse({ ...testMonitors, primaryMonitorName: 5 }), /primaryMonitorName must be a string/);
	assert.throws(() => parse({ ...testMonitors, tertiaryMonitorNames: 'RTKFHD' }), /tertiaryMonitorNames/);
	assert.deepEqual(parse(testMonitors).monitors, testMonitors);
});

test('monitors from the layouts file drive desk setup detection, and user defaults still override', () => {
	const state = fixture(0);
	applyMonitors({ ...testMonitors, secondaryMonitorMain: 'Desk Display' });
	state.screens[1].name = 'Desk Display';
	assert.equal(detectDeskSetup(state.screens), 'desk');
	assert.deepEqual(secondaryMonitorNames(), ['Desk Display', 'DELL P2415Q']);
	globalThis.hs.userdefaults.get = key => key === 'secondaryMonitorMain' ? 'Other' : null;
	assert.equal(detectDeskSetup(state.screens), 'laptopWithSide');
	applyMonitors(testMonitors);
});

test('changing monitors in the layouts file re-detects the desk setup', () => {
	const state = gapFixture();
	state.screens[1].name = 'New Display';
	const defaults = {};
	globalThis.hs.userdefaults.set = (key, value) => { defaults[key] = value; };
	globalThis.HSFont = { body: () => null };
	const alert = { font: () => alert, duration: () => alert, padding: () => alert, show: () => alert };
	globalThis.hs.ui = { alert: () => alert };
	globalThis.hs.application.runningApplications = () => [];
	const log = console.log;
	console.log = () => {};
	try {
		assert.equal(state.manager.currentDeskSetup, 'laptop');
		globalThis.hs.fs.read = () => JSON.stringify({
			monitors: { ...testMonitors, secondaryMonitorMain: 'New Display' },
			...testLists,
			appGroups: []
		});
		state.layoutsChanged(['/home/test/dotfiles/config/layouts.json']);
	} finally {
		console.log = log;
		applyMonitors(testMonitors);
	}
	assert.equal(state.manager.currentDeskSetup, 'desk');
	assert.equal(defaults.deskSetup, 'desk');
});

test('layout JSON requires valid browser, terminal and ignored-title lists', () => {
	fixture(0);
	const parse = lists => parseLayoutFile(JSON.stringify({ monitors: testMonitors, ...testLists, ...lists, appGroups: [] }));
	assert.deepEqual(parse({}).browsers, testLists.browsers);
	assert.throws(() => parse({ browsers: undefined }), /"browsers"/);
	assert.throws(() => parse({ terminals: [{ name: 'Rex' }] }), /terminals\[0\]/);
	assert.throws(() => parse({ browsers: [{ name: 'A', bundleID: 'a', ignoreWindowTitles: 'x' }] }), /ignoreWindowTitles/);
	assert.throws(() => parse({ ignoreTitles: 'MenuBarCover' }), /ignoreTitles/);
});

test('browser, terminal and ignored-title lists come from the layouts file', () => {
	const state = fixture(0);
	const manager = state.manager;
	assert.ok(manager.isTerminalApp({ name: 'Rex' }));
	assert.ok(manager.isTerminalApp({ bundleID: 'com.mitchellh.ghostty' }));
	assert.ok(!manager.isTerminalApp({ name: 'Safari' }));
	assert.deepEqual(manager.ignoreTitles, ['MenuBarCover']);
	assert.deepEqual(manager.browsers.find(browser => browser.name === 'Orion').ignoreWindowTitles, ['Untitled', 'Completions']);
	const [, secondaryScreen] = state.screens;
	const window = { title: 'Updating Vivaldi', frame: { x: 0, y: 0, w: 100, h: 100 }, screen: secondaryScreen };
	const app = { name: 'Vivaldi', bundleID: 'com.vivaldi.Vivaldi', isRunning: true, allWindows: [window], mainWindow: window };
	window.application = app;
	manager.processCreatedWindow(window);
	assert.deepEqual(window.frame, { x: 0, y: 0, w: 100, h: 100 });
});

function createdWindow(state, app, title, siblings = 0) {
	const window = { ...state.window, title };
	window.application = { isRunning: true, mainWindow: window, ...app, allWindows: [window, ...Array(siblings).fill({})] };
	return window;
}

test('window rules limit which new windows are placed', () => {
	const state = fixture(0);
	state.screens.splice(1);
	globalThis.hs.screen.primary = () => state.screens[0];
	const textEdit = { name: 'TextEdit', bundleID: 'com.apple.TextEdit' };
	const expected = state.manager.layoutFrame(state.screens[0], sizes.halves.right);
	const original = { ...state.window.frame };

	for (const [title, siblings] of [['Open', 0], ['Untitled', 1]]) {
		const window = createdWindow(state, textEdit, title, siblings);
		state.manager.processCreatedWindow(window);
		assert.deepEqual(window.frame, original, `${title} with ${siblings} other windows is left alone`);
	}
	const window = createdWindow(state, textEdit, 'Untitled');
	state.manager.processCreatedWindow(window);
	assert.deepEqual(window.frame, expected);

	const code = createdWindow(state, { name: 'Code', bundleID: 'com.microsoft.VSCode' }, 'main.ts');
	state.manager.processCreatedWindow(code);
	assert.deepEqual(code.frame, original, 'apps without a rule are only placed on reset');
});

test('terminal rules place titled windows and snap windows near a preset', () => {
	const state = fixture(0);
	state.screens.splice(1);
	globalThis.hs.screen.primary = () => state.screens[0];
	const snapped = [];
	state.manager.moveWindowIfCloseToPreset = window => snapped.push(window.title);
	const ghostty = { name: 'Ghostty', bundleID: 'com.mitchellh.ghostty' };
	const plain = createdWindow(state, ghostty, 'zsh');
	state.manager.processCreatedWindow(plain);
	assert.equal(plain.frame.w, 1000, 'a terminal window without the marker title is not placed');
	const marked = createdWindow(state, ghostty, 'build ⌥⌘1');
	state.manager.processCreatedWindow(marked);
	assert.deepEqual(marked.frame, state.manager.layoutFrame(state.screens[0], sizes.halves.right));
	assert.deepEqual(snapped, ['zsh', 'build ⌥⌘1']);
});

test('Terminal font size follows the layouts file and the target display', () => {
	const state = fixture(0);
	const scripts = [];
	globalThis.hs.osascript = { applescript: script => scripts.push(script) };
	const terminal = { name: 'Terminal', bundleID: 'com.apple.Terminal' };
	state.screens[1].name = 'RTKFHD';
	const window = createdWindow(state, terminal, 'bash');
	state.manager.placeWindow(window, state.screens[1], sizes.full);
	state.manager.placeWindow(window, state.screens[0], sizes.full);
	state.manager.placeWindow(createdWindow(state, { name: 'Ghostty', bundleID: 'com.mitchellh.ghostty' }, 'zsh'), state.screens[0], sizes.full);
	assert.deepEqual(scripts, [
		'tell application "Terminal" to set the font size of window 1 to 20',
		'tell application "Terminal" to set the font size of window 1 to 14'
	]);
});

test('layout JSON validates window rules and terminal font sizes', () => {
	fixture(0);
	const parse = (windowRules, terminals = testLists.terminals) => parseLayoutFile(JSON.stringify({
		monitors: testMonitors, ...testLists, terminals, windowRules, appGroups: []
	}));
	assert.deepEqual(parse([{ apps: ['$terminals'], titleContains: 'x' }]).windowRules, [
		{ apps: ['com.apple.Terminal', 'Terminal'], firstWindowOnly: false, ignoreTitles: [], titleContains: 'x', snapToPreset: false }
	]);
	assert.throws(() => parseLayoutFile(JSON.stringify({ monitors: testMonitors, ...testLists, windowRules: undefined, appGroups: [] })), /"windowRules"/);
	assert.throws(() => parse([{ apps: ['$nope'] }]), /unknown group/);
	assert.throws(() => parse([{ apps: [], firstWindowOnly: 'yes' }]), /firstWindowOnly/);
	assert.throws(() => parse([{ apps: [], ignoreTitles: 'Open' }]), /ignoreTitles/);
	assert.throws(() => parse([{ apps: [], titleContains: 3 }]), /titleContains/);
	assert.throws(() => parse([{ apps: [], snapToPreset: 1 }]), /snapToPreset/);
	assert.throws(() => parse([], [{ name: 'Terminal', bundleID: 'a', fontSize: { default: 14 } }]), /fontSize/);
	assert.deepEqual(parse([], [{ name: 'Terminal', bundleID: 'a', fontSize: { default: 14, tertiary: 20 } }]).terminals[0].fontSize, { default: 14, tertiary: 20 });
});

test('the manager owns the desk setup and ignores the user default after startup', () => {
	const state = fixture(0);
	assert.equal(new SDCWindows(null, 'desk').currentDeskSetup, 'desk');
	globalThis.hs.userdefaults.get = key => key === 'deskSetup' ? 'desk' : null;
	const layout = state.manager.windowLayout.find(item => item.apps.includes('Code'));
	assert.deepEqual(state.manager.chooseSize(layout.sizes), sizes.full);
	state.manager.currentDeskSetup = 'desk';
	assert.deepEqual(state.manager.chooseSize(layout.sizes), sizes.halves.right);
});

test('display changes settle before the layout is re-applied', () => {
	const { debounce } = require('../compiled/lib/debounce.js');
	const state = fixture(0);
	const timers = [];
	globalThis.hs.timer.doAfter = (delay, callback) => {
		const timer = { delay, callback, stopped: false, stop() { this.stopped = true; } };
		timers.push(timer);
		return timer;
	};
	let calls = 0;
	const change = debounce(() => calls++, 3);
	change.call();
	change.call();
	change.call();
	assert.deepEqual(timers.map(timer => timer.stopped), [true, true, false]);
	assert.equal(timers[2].delay, 3);
	timers[2].callback();
	assert.equal(calls, 1);
	change.call();
	change.cancel();
	assert.equal(timers.at(-1).stopped, true);
	assert.equal(calls, 1);

	const resets = [];
	state.manager.resetAllApps = () => resets.push('reset');
	state.manager.setDeskSetup = value => resets.push(value);
	state.manager.handleDisplayChange();
	assert.deepEqual(resets, ['laptopWithSide'], 'a different setup is switched to');
	resets.length = 0;
	state.manager.currentDeskSetup = 'laptopWithSide';
	state.manager.handleDisplayChange();
	assert.deepEqual(resets, ['reset'], 'the same setup is re-applied');
	state.screens[1].name = 'Studio Display';
	state.manager.handleDisplayChange();
	assert.deepEqual(resets, ['reset', 'desk']);
});

test('the Raycast watcher follows the nearest existing folder down to the snapshots', () => {
	const supportDir = '/home/test/Library/Application Support';
	const raycastDir = `${supportDir}/com.raycast.macos`;
	const state = fixture(0);
	const existing = new Set([supportDir]);
	const watchers = [];
	globalThis.hs.fs = {
		homeDirectory: () => '/home/test',
		read: () => null,
		list: path => path === snapshotDir ? ['new.json'] : null,
		attributes: path => existing.has(path) ? { modificationDate: 1 } : null,
		createPathWatcher(path) {
			const watcher = { path, destroyed: false, setCallback(fn) { this.callback = fn; return this; }, start() { return this; }, destroy() { this.destroyed = true; } };
			watchers.push(watcher);
			return watcher;
		}
	};
	const warn = console.warn;
	console.warn = () => {};
	try {
		state.manager.gapRefreshEnabled = true;
		state.manager.watchRaycastSnapshots();
		state.manager.watchRaycastSnapshots();
		assert.deepEqual(watchers.map(watcher => watcher.path), [supportDir], 'one watcher while Raycast has no folder');

		existing.add(raycastDir);
		watchers[0].callback([raycastDir], [[]]);
		assert.deepEqual(watchers.map(watcher => watcher.path), [supportDir, raycastDir]);
		assert.equal(watchers[0].destroyed, true);

		for (const path of [`${raycastDir}/cloud-sync`, snapshotDir]) existing.add(path);
		watchers[1].callback([`${raycastDir}/cloud-sync`], [[]]);
		assert.deepEqual(watchers.map(watcher => watcher.path).at(-1), snapshotDir);
		assert.equal(watchers[1].destroyed, true);
		assert.equal(watchers.filter(watcher => !watcher.destroyed).length, 1);
	} finally {
		console.warn = warn;
	}
	state.manager.stop();
	assert.equal(watchers.every(watcher => watcher.destroyed), true);
});
