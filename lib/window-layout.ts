import { overridable, setting, type Monitors } from './defaults.js';
import { sizes, type GridSize } from './window-sizes.js';

export type ScreenOptions = Record<string, string | number | (string | number)[] | null>;
export type SizeOptions = Record<string, GridSize>;

export interface WindowLayout {
	apps: string[];
	screens: ScreenOptions;
	sizes: SizeOptions;
}

export interface AppInfo {
	name: string;
	bundleID: string;
}

export interface Browser extends AppInfo {
	ignoreWindowTitles?: string[];
}

// Terminal.app font sizes, set through AppleScript when a window is placed.
export interface Terminal extends AppInfo {
	fontSize?: { default: number; tertiary: number };
}

// What to do with a newly created window of these apps (the first rule that matches an app wins). Apps without a rule are only placed on reset.
export interface WindowRule {
	apps: string[];
	firstWindowOnly: boolean;
	ignoreTitles: string[];
	titleContains: string | null;
	snapToPreset: boolean;
}

export interface LayoutFile {
	monitors: Monitors;
	browsers: Browser[];
	terminals: Terminal[];
	ignoreTitles: string[];
	windowRules: WindowRule[];
	windowLayout: WindowLayout[];
}

const monitorKeys = ['primaryMonitorName', 'secondaryMonitorMain', 'secondaryMonitorAlt', 'tertiaryMonitorNames'] as const;
type MonitorKey = typeof monitorKeys[number];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string | number {
	return typeof value === 'string' || typeof value === 'number';
}

function parseMonitors(value: unknown): Monitors {
	if (!isRecord(value)) throw new Error('missing "monitors" object');
	const { primaryMonitorName, secondaryMonitorMain, secondaryMonitorAlt, tertiaryMonitorNames } = value;
	for (const [key, name] of Object.entries({ primaryMonitorName, secondaryMonitorMain, secondaryMonitorAlt })) {
		if (typeof name !== 'string') throw new Error(`monitors.${key} must be a string`);
	}
	if (!Array.isArray(tertiaryMonitorNames) || !tertiaryMonitorNames.every(isIdentifier)) {
		throw new Error('monitors.tertiaryMonitorNames must be an array of strings or numbers');
	}
	return value as Monitors;
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function parseFontSize(value: unknown, where: string): Terminal['fontSize'] {
	if (!isRecord(value) || typeof value.default !== 'number' || typeof value.tertiary !== 'number') {
		throw new Error(`${where}.fontSize must have numeric default and tertiary sizes`);
	}
	return { default: value.default, tertiary: value.tertiary };
}

function parseApps(value: unknown, key: string, extras: { ignoreWindowTitles?: boolean; fontSize?: boolean }): (Browser & Terminal)[] {
	if (!Array.isArray(value)) throw new Error(`missing "${key}" array`);
	return value.map((entry: unknown, index) => {
		const where = `${key}[${index}]`;
		if (!isRecord(entry) || typeof entry.name !== 'string' || typeof entry.bundleID !== 'string') {
			throw new Error(`${where} must have a string name and bundleID`);
		}
		const app: Browser & Terminal = { name: entry.name, bundleID: entry.bundleID };
		if (extras.ignoreWindowTitles && entry.ignoreWindowTitles !== undefined) {
			if (!isStringArray(entry.ignoreWindowTitles)) throw new Error(`${where}.ignoreWindowTitles must be an array of strings`);
			app.ignoreWindowTitles = entry.ignoreWindowTitles;
		}
		if (extras.fontSize && entry.fontSize !== undefined) app.fontSize = parseFontSize(entry.fontSize, where);
		return app;
	});
}

function resolveApps(value: unknown, appGroups: Record<string, AppInfo[]>, where: string): string[] {
	if (!Array.isArray(value)) throw new Error(`${where}.apps must be an array`);
	return value.flatMap((entry: unknown) => {
		if (typeof entry !== 'string') throw new Error(`${where}.apps entries must be strings`);
		if (!entry.startsWith('$')) return [entry];
		const group = appGroups[entry.slice(1)];
		if (!group) throw new Error(`${where}.apps references unknown group ${entry}`);
		return group.flatMap(app => [app.bundleID, app.name]);
	});
}

function parseWindowRules(value: unknown, appGroups: Record<string, AppInfo[]>): WindowRule[] {
	if (!Array.isArray(value)) throw new Error('missing "windowRules" array');
	return value.map((entry: unknown, index): WindowRule => {
		const where = `windowRules[${index}]`;
		if (!isRecord(entry)) throw new Error(`${where} must be an object`);
		const { firstWindowOnly = false, ignoreTitles = [], titleContains = null, snapToPreset = false } = entry;
		if (typeof firstWindowOnly !== 'boolean') throw new Error(`${where}.firstWindowOnly must be true or false`);
		if (!isStringArray(ignoreTitles)) throw new Error(`${where}.ignoreTitles must be an array of strings`);
		if (titleContains !== null && typeof titleContains !== 'string') throw new Error(`${where}.titleContains must be a string`);
		if (typeof snapToPreset !== 'boolean') throw new Error(`${where}.snapToPreset must be true or false`);
		return { apps: resolveApps(entry.apps, appGroups, where), firstWindowOnly, ignoreTitles, titleContains, snapToPreset };
	});
}

function monitorReference(value: unknown): MonitorKey | null {
	if (typeof value !== 'string' || !value.startsWith('$')) return null;
	const key = value.slice(1);
	return monitorKeys.find(candidate => candidate === key) ?? null;
}

function resolveScreens(value: unknown, monitors: Monitors, where: string): ScreenOptions {
	if (!isRecord(value)) throw new Error(`${where}.screens must be an object`);
	const lookup = (key: MonitorKey): string | (string | number)[] => overridable(key, monitors[key]);
	const result: ScreenOptions = {};
	for (const [deskSetup, option] of Object.entries(value)) {
		const path = `${where}.screens.${deskSetup}`;
		const resolveName = (name: unknown): string | number => {
			if (!isIdentifier(name)) throw new Error(`${path} must be a monitor name, ID or $reference`);
			const key = monitorReference(name);
			if (typeof name === 'string' && name.startsWith('$') && !key) throw new Error(`${path} references unknown monitor ${name}`);
			if (!key) return name;
			const resolved = lookup(key);
			if (Array.isArray(resolved)) throw new Error(`${path} ${name} is a list; use it as the whole value`);
			return resolved;
		};
		const key = monitorReference(option);
		if (option === null) result[deskSetup] = null;
		else if (key) result[deskSetup] = lookup(key);
		else if (Array.isArray(option)) result[deskSetup] = option.map(resolveName);
		else result[deskSetup] = resolveName(option);
	}
	return result;
}

function resolveSize(value: unknown, where: string): GridSize {
	if (Array.isArray(value)) {
		if (value.length !== 4 || value.some(item => typeof item !== 'number')) {
			throw new Error(`${where} must be [x, y, width, height] numbers`);
		}
		return value as GridSize;
	}
	if (typeof value !== 'string') throw new Error(`${where} must be a size preset name or [x, y, width, height]`);
	let preset: unknown = sizes;
	for (const part of value.split('.')) preset = isRecord(preset) ? preset[part] : undefined;
	if (!Array.isArray(preset)) throw new Error(`${where} references unknown size preset "${value}"`);
	return preset as GridSize;
}

function resolveSizes(value: unknown, where: string): SizeOptions {
	if (!isRecord(value)) throw new Error(`${where}.sizes must be an object`);
	return Object.fromEntries(Object.entries(value).map(([deskSetup, size]) => [deskSetup, resolveSize(size, `${where}.sizes.${deskSetup}`)]));
}

export function parseLayoutFile(json: string): LayoutFile {
	const data: unknown = JSON.parse(json);
	if (!isRecord(data) || !Array.isArray(data.appGroups)) throw new Error('missing "appGroups" array');
	const monitors = parseMonitors(data.monitors);
	const browsers = parseApps(data.browsers, 'browsers', { ignoreWindowTitles: true });
	const terminals = parseApps(data.terminals, 'terminals', { fontSize: true });
	if (!isStringArray(data.ignoreTitles)) throw new Error('missing "ignoreTitles" array of strings');
	const windowRules = parseWindowRules(data.windowRules, { browsers, terminals });
	const windowLayout = data.appGroups.map((group: unknown, index): WindowLayout => {
		const where = `appGroups[${index}]`;
		if (!isRecord(group)) throw new Error(`${where} must be an object`);
		return {
			apps: resolveApps(group.apps, { browsers, terminals }, where),
			screens: resolveScreens(group.screens, monitors, where),
			sizes: resolveSizes(group.sizes, where)
		};
	});
	return { monitors, browsers, terminals, ignoreTitles: data.ignoreTitles, windowRules, windowLayout };
}

// The layouts file lives outside this repo; override its path with the `layoutsPath` user default.
export function loadLayoutFile(path: string = setting('layoutsPath')): LayoutFile {
	const json = hs.fs.read(path);
	if (json == null) throw new Error(`could not read ${path}`);
	return parseLayoutFile(json);
}

// Returns null (after logging) rather than throwing, so callers can keep their previous state.
export function loadLayoutFileSafely(): LayoutFile | null {
	try {
		return loadLayoutFile();
	} catch (error) {
		console.error(`[SDCWindows] Could not load window layouts: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
}
