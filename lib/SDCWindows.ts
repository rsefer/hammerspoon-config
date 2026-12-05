import { setting, secondaryMonitorNames, deskLabels, matchesScreenIdentifier, applyMonitors, detectDeskSetup, type Monitors } from './defaults.js';
import { sizes, gridWidth, gridHeight, type GridSize } from './window-sizes.js';
import { loadLayoutFileSafely, type AppInfo, type Browser, type LayoutFile, type ScreenOptions, type SizeOptions, type WindowLayout } from './window-layout.js';
import { initAlert } from './alerts.js';

export default class SDCWindows {
	currentDeskSetup: string;
	appListener: ((app: HSApplication | null) => void) | null;
	appTerminateListener: ((app: HSApplication | null) => void) | null;
	watchedApps: Map<number, {
		element: HSAXElement;
		notifications: string[];
		listener: (notification: string, element: HSAXElement) => void;
	}>;
	raycastGaps: { innerGap: number; outerGap: number };
	gapRefreshEnabled: boolean;
	gapRefreshPending: boolean;
	gapRefreshQueued: boolean;
	gapRefreshGeneration: number;
	gapRefreshTask: HSTask | null;
	gapWatcher: HSPathWatcher | null;
	layoutsWatcher: HSPathWatcher | null;
	lastGapRefreshError: string | null;
	pendingPlacements: Map<string, HSTimer>;
	deskSetupAlert: HSUIAlert | null;
	windowLayout: WindowLayout[];
	monitors: Monitors | null;
	browsers: Browser[];
	terminals: AppInfo[];
	ignoreTitles: string[];

	constructor(layoutFile: LayoutFile | null = loadLayoutFileSafely()) {
		this.currentDeskSetup = setting('deskSetup');
		this.appListener = null;
		this.appTerminateListener = null;
		this.watchedApps = new Map();
		this.raycastGaps = {
			innerGap: setting('innerGap') ?? setting('windowGap'),
			outerGap: setting('outerGap') ?? setting('windowGap')
		};
		this.gapRefreshEnabled = false;
		this.gapRefreshPending = false;
		this.gapRefreshQueued = false;
		this.gapRefreshGeneration = 0;
		this.gapRefreshTask = null;
		this.gapWatcher = null;
		this.layoutsWatcher = null;
		this.lastGapRefreshError = null;
		this.pendingPlacements = new Map();
		this.deskSetupAlert = null;
		this.windowLayout = [];
		this.monitors = null;
		this.browsers = [];
		this.terminals = [];
		this.ignoreTitles = [];
		if (layoutFile) this.applyLayoutFile(layoutFile);
	}

	applyLayoutFile(layoutFile: LayoutFile) {
		applyMonitors(layoutFile.monitors);
		this.monitors = layoutFile.monitors;
		this.windowLayout = layoutFile.windowLayout;
		this.browsers = layoutFile.browsers;
		this.terminals = layoutFile.terminals;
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
		hs.application.runningApplications().forEach(app => this.watchApp(app));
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
		return this.windowLayout.find(layout => layout.apps.some(name => name === app.name || name === app.bundleID)) || null;
	}

	chooseScreen(options?: ScreenOptions | null) {
		const deskSetup = setting('deskSetup');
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
		return (options && options[setting('deskSetup')]) || sizes.center;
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

	refreshRaycastGaps() {
		if (!this.gapRefreshEnabled) return;
		if (this.gapRefreshPending) {
			this.gapRefreshQueued = true;
			return;
		}

		const generation = this.gapRefreshGeneration;
		const helperPath = `${hs.appinfo.configDir}/compiled/lib/external/raycast-window-gaps.js`;
		const homePath = hs.fs.homeDirectory();
		const nodePath = `${homePath}/.local/share/fnm/aliases/default/bin`;
		const inheritedPath = hs.appinfo.environment.PATH || '/usr/bin:/bin:/usr/sbin:/sbin';
		const environment = {
			HOME: homePath,
			PATH: [nodePath, '/opt/homebrew/bin', '/usr/local/bin', inheritedPath].join(':')
		};
		let stdout = '';
		let stderr = '';

		try {
			this.gapRefreshPending = true;
			this.gapRefreshTask = hs.task.create(
				'/usr/bin/env',
				['node', helperPath, '--json'],
				(exitCode, reason) => {
					if (generation !== this.gapRefreshGeneration) return;
					this.gapRefreshTask = null;
					this.gapRefreshPending = false;
					if (!this.gapRefreshEnabled) return;

					try {
						if (exitCode !== 0) {
							this.logGapRefreshError(stderr.trim() || `helper exited with ${reason}`);
							return;
						}
						const gaps = JSON.parse(stdout) as { innerGap: number; outerGap: number };
						if (!Number.isFinite(gaps.innerGap) || !Number.isFinite(gaps.outerGap) || gaps.innerGap < 0 || gaps.outerGap < 0) {
							throw new Error('helper returned invalid gap values');
						}
						const changed = gaps.innerGap !== this.raycastGaps.innerGap || gaps.outerGap !== this.raycastGaps.outerGap;
						this.raycastGaps = { innerGap: gaps.innerGap, outerGap: gaps.outerGap };
						this.lastGapRefreshError = null;
						if (changed) this.resetAllApps(false);
					} catch (error) {
						this.logGapRefreshError(error instanceof Error ? error.message : String(error));
					} finally {
						if (this.gapRefreshQueued) {
							this.gapRefreshQueued = false;
							this.refreshRaycastGaps();
						}
					}
				},
				environment,
				(stream, output) => {
					if (stream === 'stdout') stdout += output;
					else stderr += output;
				}
			);
			this.gapRefreshTask.start();
		} catch (error) {
			this.gapRefreshPending = false;
			this.gapRefreshTask = null;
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

		if (appName === 'Terminal') {
			const tertiary = setting('tertiaryMonitorNames').some(name => matchesScreenIdentifier(targetScreen, name));
			const terminalFontSize = tertiary ? 20 : 14;
			hs.osascript.applescript(`tell application "Terminal" to set the font size of window 1 to ${terminalFontSize}`);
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

	processCreatedWindow(app: HSApplication | null, element: HSAXElement | null) {
		if (!app || !app.isRunning) return;
		const title = element && element.title;
		const window = app.allWindows.find(candidate => candidate.title === title) || app.mainWindow;
		if (!window || this.ignoreTitles.includes(window.title ?? '')) return;

		const browser = this.browsers.find(item => item.name === app.name || item.bundleID === app.bundleID);
		if (browser) {
			if (browser.ignoreWindowTitles && browser.ignoreWindowTitles.includes(window.title ?? '')) return;
			const layout = this.layoutForApp(app);
			if (layout) this.placeWindow(window, this.chooseScreen(layout.screens), this.chooseSize(layout.sizes));
			return;
		}

		if (app.name === 'Messages' || app.bundleID === 'com.apple.MobileSMS') {
			const layout = this.layoutForApp(app);
			if (layout) this.placeWindow(window, this.chooseScreen(layout.screens), this.chooseSize(layout.sizes));
			return;
		}

		if (['TextEdit', 'Obsidian'].includes(app.name ?? '')) {
			if (app.allWindows.length === 1 && window.title !== 'Open') {
				const layout = this.layoutForApp(app);
				if (layout) this.placeWindow(window, this.chooseScreen(layout.screens), this.chooseSize(layout.sizes));
			}
			return;
		}

		if (this.isTerminalApp(app)) {
			if (window.title?.includes('⌥⌘1')) {
				const layout = this.layoutForApp(app);
				if (layout) this.placeWindow(window, this.chooseScreen(layout.screens), this.chooseSize(layout.sizes));
			}
			this.moveWindowIfCloseToPreset(window);
		}
	}

	processTerminalMove(app: HSApplication | null, element: HSAXElement | null) {
		if (!app || !app.isRunning) return;
		const window = app.allWindows.find(candidate => candidate.title === (element && element.title)) || app.mainWindow;
		if (!window) return;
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

	watchApp(app: HSApplication | null, retries = 2) {
		if (!app || this.watchedApps.has(app.pid) || !this.layoutForApp(app)) return;
		const element = app.axElement();
		if (!element) return;

		const notifications = [hs.ax.notificationTypes.windowCreated];
		const isTerminal = this.isTerminalApp(app);
		if (isTerminal) notifications.push(hs.ax.notificationTypes.windowMoved);
		const listener = (notification: string, windowElement: HSAXElement) => {
			if (notification === hs.ax.notificationTypes.windowCreated) {
				hs.timer.doAfter(0.2, () => this.processCreatedWindow(app, windowElement));
			} else if (notification === hs.ax.notificationTypes.windowMoved && isTerminal) {
				hs.timer.doAfter(0.2, () => this.processTerminalMove(app, windowElement));
			}
		};

		try {
			hs.ax.on(element, notifications, listener);
			this.watchedApps.set(app.pid, { element, notifications, listener });
		} catch (error) {
			// Apps that are still launching (or briefly unresponsive) fail with kAXErrorCannotComplete; try again shortly.
			if (retries > 0) {
				hs.timer.doAfter(2, () => {
					if (app.isRunning) this.watchApp(app, retries - 1);
				});
				return;
			}
			console.warn(`[SDCWindows] Could not watch ${app.name}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	unwatchApp(app: HSApplication | null) {
		if (!app) return;
		const watcher = this.watchedApps.get(app.pid);
		if (!watcher) return;
		hs.ax.off(watcher.element, watcher.notifications, watcher.listener);
		this.watchedApps.delete(app.pid);
	}

	resetAllApps(showAlert = true) {
		const deskSetup = setting('deskSetup');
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

	setDeskSetup(value: unknown) {
		const oldValue = this.currentDeskSetup;
		if (typeof value !== 'string' || !value || value === oldValue) return;

		this.currentDeskSetup = value;
		deskLabels[value] = deskLabels[value] || value;
		hs.userdefaults.set('deskSetup', value);
		hs.userdefaults.set('deskSetupLabel', deskLabels[value]);
		this.resetAllApps();
	}

	start() {
		if (this.appListener) return this;
		this.gapRefreshEnabled = true;
		this.gapRefreshGeneration += 1;
		const supportDir = `${hs.fs.homeDirectory()}/Library/Application Support`;
		const snapshotDir = `${supportDir}/com.raycast.macos/cloud-sync/settings-snapshots`;
		try {
			this.gapWatcher = hs.fs.createPathWatcher(supportDir);
			this.gapWatcher.setCallback((paths, flags) => {
				const relevant = paths.some((path, index) =>
					path === snapshotDir || path.startsWith(`${snapshotDir}/`) || snapshotDir.startsWith(`${path}/`) ||
					flags[index]?.some(flag => ['mustScanSubDirs', 'userDropped', 'kernelDropped', 'rootChanged'].includes(flag))
				);
				if (relevant) this.refreshRaycastGaps();
			}).start();
		} catch (error) {
			console.warn(`[SDCWindows] Could not watch Raycast snapshots: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.refreshRaycastGaps();
		this.watchLayouts();
		this.appListener = app => this.watchApp(app);
		this.appTerminateListener = app => this.unwatchApp(app);
		hs.application.on('didLaunch', this.appListener);
		hs.application.on('didTerminate', this.appTerminateListener);
		hs.application.runningApplications().forEach(app => this.watchApp(app));
		this.resetAllApps(false);
		return this;
	}

	stop() {
		this.gapRefreshEnabled = false;
		this.gapRefreshGeneration += 1;
		for (const timer of this.pendingPlacements.values()) timer.stop();
		this.pendingPlacements.clear();
		if (this.gapWatcher) this.gapWatcher.destroy();
		if (this.layoutsWatcher) this.layoutsWatcher.destroy();
		if (this.gapRefreshTask) this.gapRefreshTask.terminate();
		this.gapWatcher = null;
		this.layoutsWatcher = null;
		this.gapRefreshTask = null;
		this.gapRefreshPending = false;
		this.gapRefreshQueued = false;
		if (this.appListener) hs.application.off('didLaunch', this.appListener);
		if (this.appTerminateListener) hs.application.off('didTerminate', this.appTerminateListener);
		for (const app of hs.application.runningApplications()) this.unwatchApp(app);
		this.appListener = null;
		this.appTerminateListener = null;
		this.watchedApps.clear();
		return this;
	}
}
