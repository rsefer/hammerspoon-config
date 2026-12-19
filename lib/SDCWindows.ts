import { setting, secondaryMonitorNames, deskLabels, matchesScreenIdentifier, applyMonitors, detectDeskSetup, type Monitors } from './defaults.js';
import { sizes, gridWidth, gridHeight, type GridSize } from './window-sizes.js';
import { loadLayoutFileSafely, type Browser, type LayoutFile, type ScreenOptions, type SizeOptions, type Terminal, type WindowLayout, type WindowRule } from './window-layout.js';
import { initAlert } from './alerts.js';
import { readRaycastGaps, raycastSnapshotDirectory } from './raycast-gaps.js';

function matchesApp(names: string[], app: { name?: string | null; bundleID?: string | null }) {
	return names.some(name => name === app.name || name === app.bundleID);
}

export default class SDCWindows {
	currentDeskSetup: string;
	windowFilter: HSWindowFilter | null;
	windowListeners: Partial<Record<HSWindowFilterEvent, (window: HSWindow | null, appName: string | null) => void>>;
	raycastGaps: { innerGap: number; outerGap: number };
	gapRefreshEnabled: boolean;
	gapWatcher: HSPathWatcher | null;
	gapWatchTarget: string | null;
	layoutsWatcher: HSPathWatcher | null;
	lastGapRefreshError: string | null;
	pendingPlacements: Map<string, HSTimer>;
	deskSetupAlert: HSUIAlert | null;
	windowLayout: WindowLayout[];
	monitors: Monitors | null;
	browsers: Browser[];
	terminals: Terminal[];
	windowRules: WindowRule[];
	ignoreTitles: string[];

	// This class owns the desk setup; the `deskSetup` user default is only how it is read at startup, overridden by hand, and published.
	constructor(layoutFile: LayoutFile | null = loadLayoutFileSafely(), deskSetup: string = setting('deskSetup')) {
		this.currentDeskSetup = deskSetup;
		this.windowFilter = null;
		this.windowListeners = {};
		this.raycastGaps = {
			innerGap: setting('innerGap') ?? setting('windowGap'),
			outerGap: setting('outerGap') ?? setting('windowGap')
		};
		this.gapRefreshEnabled = false;
		this.gapWatcher = null;
		this.gapWatchTarget = null;
		this.layoutsWatcher = null;
		this.lastGapRefreshError = null;
		this.pendingPlacements = new Map();
		this.deskSetupAlert = null;
		this.windowLayout = [];
		this.monitors = null;
		this.browsers = [];
		this.terminals = [];
		this.windowRules = [];
		this.ignoreTitles = [];
		if (layoutFile) this.applyLayoutFile(layoutFile);
	}

	applyLayoutFile(layoutFile: LayoutFile) {
		applyMonitors(layoutFile.monitors);
		this.monitors = layoutFile.monitors;
		this.windowLayout = layoutFile.windowLayout;
		this.browsers = layoutFile.browsers;
		this.terminals = layoutFile.terminals;
		this.windowRules = layoutFile.windowRules;
		this.ignoreTitles = layoutFile.ignoreTitles;
	}

	isTerminalApp(app: { name?: string | null; bundleID?: string | null }) {
		return this.terminals.some(item => item.name === app.name || item.bundleID === app.bundleID);
	}

	// Keeps the previous layouts and monitors when the file can't be read or is invalid, so a bad edit never clears them.
	reloadLayouts() {
		const layoutFile = loadLayoutFileSafely();
		if (!layoutFile) return false;
		const monitorsChanged = JSON.stringify(layoutFile.monitors) !== JSON.stringify(this.monitors);
		this.applyLayoutFile(layoutFile);
		console.log('[SDCWindows] Reloaded window layouts');
		// Monitor changes can change the detected desk setup; resetting is otherwise enough.
		const deskSetup = detectDeskSetup();
		if (monitorsChanged && deskSetup !== this.currentDeskSetup) this.setDeskSetup(deskSetup);
		else this.resetAllApps(false);
		return true;
	}

	// Watches the layouts file's directory, since editors often replace the file rather than modify it.
	watchLayouts() {
		const path = setting('layoutsPath');
		const separator = path.lastIndexOf('/');
		const directory = separator > 0 ? path.slice(0, separator) : '.';
		const fileName = path.slice(separator + 1);
		try {
			this.layoutsWatcher = hs.fs.createPathWatcher(directory);
			this.layoutsWatcher.setCallback((paths, flags) => {
				const relevant = paths.some((changed, index) =>
					changed.slice(changed.lastIndexOf('/') + 1) === fileName ||
					flags[index]?.some(flag => ['mustScanSubDirs', 'userDropped', 'kernelDropped', 'rootChanged'].includes(flag))
				);
				if (relevant) this.reloadLayouts();
			}).start();
		} catch (error) {
			console.warn(`[SDCWindows] Could not watch ${path}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	layoutForApp(app: HSApplication | null) {
		if (!app) return null;
		return this.windowLayout.find(layout => matchesApp(layout.apps, app)) || null;
	}

	ruleForApp(app: { name?: string | null; bundleID?: string | null }) {
		return this.windowRules.find(rule => matchesApp(rule.apps, app)) || null;
	}

	chooseScreen(options?: ScreenOptions | null) {
		const deskSetup = this.currentDeskSetup;
		const desired = options ? options[deskSetup] : null;
		const names = Array.isArray(desired) ? desired : [desired];
		for (const name of names) {
			if (name == null) continue;
			const match = hs.screen.all().find(screen => matchesScreenIdentifier(screen, name));
			if (match) return match;
		}

		if (['desk', 'deskAlt'].includes(deskSetup)) {
			for (const name of secondaryMonitorNames()) {
				const match = hs.screen.all().find(screen => screen.name === name);
				if (match) return match;
			}
		}
		return hs.screen.primary();
	}

	chooseSize(options?: SizeOptions | null): GridSize {
		return (options && options[this.currentDeskSetup]) || sizes.center;
	}

	// The Dock can migrate between displays, so always reserve its space on the primary display only.
	usableFrame(screen: HSScreen) {
		const full = screen.fullFrame;
		const menuBar = screen.frame.y - full.y;
		let left = 0;
		let right = 0;
		let bottom = 0;
		if (screen.id === hs.screen.primary()?.id) {
			for (const candidate of hs.screen.all()) {
				const outer = candidate.fullFrame;
				const inner = candidate.frame;
				left = Math.max(left, inner.x - outer.x);
				right = Math.max(right, outer.x + outer.w - inner.x - inner.w);
				bottom = Math.max(bottom, outer.y + outer.h - inner.y - inner.h);
			}
		}
		return new HSRect(full.x + left, full.y + menuBar, full.w - left - right, full.h - menuBar - bottom);
	}

	layoutFrame(screen: HSScreen, size: GridSize) {
		const bounds = this.usableFrame(screen);
		const { innerGap, outerGap } = this.raycastGaps;
		const left = size[0] === 0 ? outerGap : innerGap / 2;
		const top = size[1] === 0 ? outerGap : innerGap / 2;
		const right = size[0] + size[2] >= gridWidth ? outerGap : innerGap / 2;
		const bottom = size[1] + size[3] >= gridHeight ? outerGap : innerGap / 2;
		const x = bounds.x + bounds.w * size[0] / gridWidth;
		const y = bounds.y + bounds.h * size[1] / gridHeight;
		const width = bounds.w * size[2] / gridWidth;
		const height = bounds.h * size[3] / gridHeight;
		return new HSRect(x + left, y + top, width - left - right, height - top - bottom);
	}

	// Reads Raycast's gaps in-process (a few KB of JSON); a failure keeps the previous gaps and is logged once.
	refreshRaycastGaps() {
		if (!this.gapRefreshEnabled) return;
		try {
			const gaps = readRaycastGaps();
			const changed = gaps.innerGap !== this.raycastGaps.innerGap || gaps.outerGap !== this.raycastGaps.outerGap;
			this.raycastGaps = gaps;
			this.lastGapRefreshError = null;
			if (changed) this.resetAllApps(false);
		} catch (error) {
			this.logGapRefreshError(error instanceof Error ? error.message : String(error));
		}
	}

	logGapRefreshError(message: string) {
		if (message !== this.lastGapRefreshError) {
			console.warn(`[SDCWindows] Could not refresh Raycast gaps: ${message}`);
		}
		this.lastGapRefreshError = message;
	}

	gridPosition(window: HSWindow): GridSize | null {
		const frame = window.frame;
		const screen = window.screen;
		if (!frame || !screen) return null;
		const bounds = this.usableFrame(screen);
		return [
			(frame.x - bounds.x) / bounds.w * gridWidth,
			(frame.y - bounds.y) / bounds.h * gridHeight,
			frame.w / bounds.w * gridWidth,
			frame.h / bounds.h * gridHeight
		];
	}

	isCloseToSize(window: HSWindow, size: GridSize) {
		const actual = this.gridPosition(window);
		return actual?.every((value, index) => Math.abs(value - size[index]) <= 5) ?? false;
	}

	closestPresetSize(window: HSWindow): GridSize | null {
		for (const value of Object.values(sizes)) {
			if (Array.isArray(value)) {
				if (this.isCloseToSize(window, value)) return value;
			} else {
				for (const candidate of Object.values(value)) {
					if (this.isCloseToSize(window, candidate)) return candidate;
				}
			}
		}
		return null;
	}

	windowMatchesFrame(window: HSWindow, screen: HSScreen, frame: HSRect) {
		const currentFrame = window.frame;
		return window.screen?.id === screen.id && currentFrame != null &&
			Math.abs(currentFrame.x - frame.x) <= 1 && Math.abs(currentFrame.y - frame.y) <= 1 &&
			Math.abs(currentFrame.w - frame.w) <= 1 && Math.abs(currentFrame.h - frame.h) <= 1;
	}

	placeWindow(window: HSWindow | null, screen: HSScreen | null, size: GridSize | null) {
		if (!window) window = hs.window.focusedWindow();
		if (!window || !window.screen) return;
		const targetScreen = screen || window.screen;
		if (!targetScreen || !size) return;

		const placementKey = `${window.pid}:${window.id}`;
		this.pendingPlacements.get(placementKey)?.stop();
		this.pendingPlacements.delete(placementKey);
		const changingScreens = window.screen.id !== targetScreen.id;
		const frame = this.layoutFrame(targetScreen, size);
		if (this.windowMatchesFrame(window, targetScreen, frame)) return;
		const appName = window.application && window.application.name;

		const fontSize = this.terminals.find(item => item.name === appName || item.bundleID === window.application?.bundleID)?.fontSize;
		if (appName && fontSize) {
			const tertiary = setting('tertiaryMonitorNames').some(name => matchesScreenIdentifier(targetScreen, name));
			hs.osascript.applescript(`tell application "${appName}" to set the font size of window 1 to ${tertiary ? fontSize.tertiary : fontSize.default}`);
		}
		window.frame = frame;
		if (!changingScreens) return;

		const movedWindow = window;
		const targetSize = size;
		const settlePlacement = (attempts: number) => {
			const timer = hs.timer.doAfter(0.2, () => {
				this.pendingPlacements.delete(placementKey);
				const destination = hs.screen.all().find(candidate => candidate.id === targetScreen.id);
				if (!destination || !movedWindow.screen || movedWindow.isFullscreen || movedWindow.application?.isRunning === false) return;
				const settledFrame = this.layoutFrame(destination, targetSize);
				if (this.windowMatchesFrame(movedWindow, destination, settledFrame)) return;
				movedWindow.frame = settledFrame;
				if (attempts > 1) settlePlacement(attempts - 1);
			});
			this.pendingPlacements.set(placementKey, timer);
		};
		settlePlacement(2);
	}

	appMove(app: HSApplication | null, screen: HSScreen | null, size: GridSize) {
		if (!app || !app.name || !app.isRunning) return;
		if (this.ignoreTitles.includes(app.name)) return;
		app.allWindows.forEach(window => {
			if (!window.isFullscreen) this.placeWindow(window, screen, size);
		});
	}

	applyLayoutTo(window: HSWindow, app: HSApplication) {
		const layout = this.layoutForApp(app);
		if (layout) this.placeWindow(window, this.chooseScreen(layout.screens), this.chooseSize(layout.sizes));
	}

	processCreatedWindow(window: HSWindow | null) {
		const app = window?.application;
		if (!window || !app || !app.isRunning || !this.layoutForApp(app)) return;
		const title = window.title ?? '';
		if (this.ignoreTitles.includes(title)) return;
		const rule = this.ruleForApp(app);
		if (!rule || rule.ignoreTitles.includes(title)) return;
		const browser = this.browsers.find(item => item.name === app.name || item.bundleID === app.bundleID);
		if (browser?.ignoreWindowTitles?.includes(title)) return;

		const place = (!rule.firstWindowOnly || app.allWindows.length === 1) &&
			(rule.titleContains === null || title.includes(rule.titleContains));
		if (place) this.applyLayoutTo(window, app);
		if (rule.snapToPreset) this.moveWindowIfCloseToPreset(window);
	}

	processTerminalMove(window: HSWindow | null) {
		const app = window?.application;
		if (!window || !app || !app.isRunning || !this.isTerminalApp(app)) return;
		this.moveWindowIfCloseToPreset(window);

		if (app.name !== setting('terminalAppName')) return;
		const screen = window.screen;
		const frame = window.frame;
		if (!screen || !frame) return;
		const tertiary = setting('tertiaryMonitorNames').some(name => matchesScreenIdentifier(screen, name));
		const screenFrame = this.usableFrame(screen);
		const width = frame.w / screenFrame.w;
		const height = frame.h / screenFrame.h;
		if (tertiary && ((width > 0.51 && width < 1) || (height > 0.5 && height < 0.97))) {
			this.placeWindow(window, screen, sizes.full);
		}
	}

	moveWindowIfCloseToPreset(window: HSWindow) {
		const size = this.closestPresetSize(window);
		if (size) this.placeWindow(window, window.screen, size);
	}

	resetAllApps(showAlert = true) {
		const deskSetup = this.currentDeskSetup;
		if (showAlert) {
			this.deskSetupAlert?.close();
			this.deskSetupAlert = initAlert(`Desk Setup: ${deskLabels[deskSetup] || deskSetup}`, { font: HSFont.body() });
		}
		const placements = new Map<number, { app: HSApplication; screen: HSScreen | null; size: GridSize }>();
		this.windowLayout.forEach(layout => {
			const screen = this.chooseScreen(layout.screens);
			const size = this.chooseSize(layout.sizes);
			layout.apps.forEach(name => {
				const app = hs.application.matchingName(name) || hs.application.matchingBundleID(name);
				if (app) placements.set(app.pid, { app, screen, size });
			});
		});
		placements.forEach(({ app, screen, size }) => this.appMove(app, screen, size));
	}

	handleDisplayChange() {
		const deskSetup = detectDeskSetup();
		if (deskSetup === this.currentDeskSetup) this.resetAllApps();
		else this.setDeskSetup(deskSetup);
	}

	setDeskSetup(value: unknown) {
		const oldValue = this.currentDeskSetup;
		if (typeof value !== 'string' || !value || value === oldValue) return;

		this.currentDeskSetup = value;
		deskLabels[value] = deskLabels[value] || value;
		hs.userdefaults.set('deskSetup', value);
		hs.userdefaults.set('deskSetupLabel', deskLabels[value]);
		this.resetAllApps();
	}

	// Watches the snapshot folder itself, or its nearest existing parent until Raycast creates it, so unrelated writes in
	// ~/Library/Application Support (browsers, editors, Raycast's own database) don't wake this config.
	watchRaycastSnapshots() {
		const snapshotDir = raycastSnapshotDirectory();
		let target = snapshotDir;
		while (target.length > 1 && !hs.fs.attributes(target)) target = target.slice(0, target.lastIndexOf('/')) || '/';
		if (target === this.gapWatchTarget) return;
		try {
			const watcher = hs.fs.createPathWatcher(target);
			watcher.setCallback((paths, flags) => {
				if (!this.gapRefreshEnabled) return;
				const relevant = paths.some((path, index) =>
					path === snapshotDir || path.startsWith(`${snapshotDir}/`) || snapshotDir.startsWith(`${path}/`) ||
					flags[index]?.some(flag => ['mustScanSubDirs', 'userDropped', 'kernelDropped', 'rootChanged'].includes(flag))
				);
				if (!relevant) return;
				this.watchRaycastSnapshots();
				this.refreshRaycastGaps();
			}).start();
			const previous = this.gapWatcher;
			this.gapWatcher = watcher;
			this.gapWatchTarget = target;
			previous?.destroy();
		} catch (error) {
			console.warn(`[SDCWindows] Could not watch Raycast snapshots: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	// One window filter replaces per-app Accessibility watchers: it covers every app (including ones launched later or
	// added to the layouts file), and reports moves only once a window has stopped changing.
	watchWindows() {
		const filter = hs.windowfilter.create({ default: {} });
		if (!filter) {
			console.warn('[SDCWindows] Could not create the window filter; new windows will not be placed automatically');
			return;
		}
		const created = (window: HSWindow | null) => {
			if (!window || !this.layoutForApp(window.application)) return;
			// Titles (used for terminal and TextEdit rules) can settle just after creation.
			hs.timer.doAfter(0.2, () => {
				if (this.windowFilter === filter) this.processCreatedWindow(window);
			});
		};
		const moved = (window: HSWindow | null) => {
			if (window && this.windowFilter === filter) this.processTerminalMove(window);
		};
		filter.on('windowCreated', created);
		filter.on('windowMoved', moved);
		this.windowListeners = { windowCreated: created, windowMoved: moved };
		this.windowFilter = filter;
	}

	unwatchWindows() {
		for (const [event, listener] of Object.entries(this.windowListeners)) {
			this.windowFilter?.off(event as HSWindowFilterEvent, listener);
		}
		this.windowListeners = {};
		this.windowFilter = null;
	}

	start() {
		if (this.windowFilter) return this;
		this.gapRefreshEnabled = true;
		this.watchRaycastSnapshots();
		this.refreshRaycastGaps();
		this.watchLayouts();
		this.watchWindows();
		this.resetAllApps(false);
		return this;
	}

	stop() {
		this.gapRefreshEnabled = false;
		for (const timer of this.pendingPlacements.values()) timer.stop();
		this.pendingPlacements.clear();
		if (this.gapWatcher) this.gapWatcher.destroy();
		if (this.layoutsWatcher) this.layoutsWatcher.destroy();
		this.gapWatcher = null;
		this.gapWatchTarget = null;
		this.layoutsWatcher = null;
		this.unwatchWindows();
		return this;
	}
}
