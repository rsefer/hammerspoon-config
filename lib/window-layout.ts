import { setting } from './defaults.js';
import { sizes, type GridSize } from './window-sizes.js';
import { browsers } from './browsers.js';
import { terminals } from './terminals.js';

export type ScreenOptions = Record<string, string | number | (string | number)[] | null>;
export type SizeOptions = Record<string, GridSize>;

export interface WindowLayout {
	apps: string[];
	screens: ScreenOptions;
	sizes: SizeOptions;
}

type ScreenSetting = 'primaryMonitorName' | 'secondaryMonitorMain' | 'secondaryMonitorAlt' | 'tertiaryMonitorNames';
const screenSettings: ScreenSetting[] = ['primaryMonitorName', 'secondaryMonitorMain', 'secondaryMonitorAlt', 'tertiaryMonitorNames'];

const appGroups: Record<string, string[]> = {
	browsers: browsers.flatMap(app => [app.bundleID, app.name]),
	terminals: terminals.flatMap(app => [app.bundleID, app.name])
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveApps(value: unknown, where: string): string[] {
	if (!Array.isArray(value)) throw new Error(`${where}.apps must be an array`);
	return value.flatMap((entry: unknown) => {
		if (typeof entry !== 'string') throw new Error(`${where}.apps entries must be strings`);
		if (!entry.startsWith('$')) return [entry];
		const group = appGroups[entry.slice(1)];
		if (!group) throw new Error(`${where}.apps references unknown group ${entry}`);
		return group;
	});
}

function resolveScreenName(value: unknown, where: string): string | number {
	if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${where} must be a string or number`);
	if (typeof value !== 'string' || !value.startsWith('$')) return value;
	const key = value.slice(1) as ScreenSetting;
	if (!screenSettings.includes(key)) throw new Error(`${where} references unknown setting ${value}`);
	const resolved = setting(key);
	if (Array.isArray(resolved)) throw new Error(`${where} ${value} is a list; use it as the whole value`);
	return resolved;
}

function resolveScreens(value: unknown, where: string): ScreenOptions {
	if (!isRecord(value)) throw new Error(`${where}.screens must be an object`);
	const result: ScreenOptions = {};
	for (const [deskSetup, option] of Object.entries(value)) {
		const path = `${where}.screens.${deskSetup}`;
		if (option === null) {
			result[deskSetup] = null;
		} else if (typeof option === 'string' && option.startsWith('$') && screenSettings.includes(option.slice(1) as ScreenSetting)) {
			result[deskSetup] = setting(option.slice(1) as ScreenSetting);
		} else if (Array.isArray(option)) {
			result[deskSetup] = option.map((name: unknown) => resolveScreenName(name, path));
		} else {
			result[deskSetup] = resolveScreenName(option, path);
		}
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

export function parseWindowLayout(json: string): WindowLayout[] {
	const data: unknown = JSON.parse(json);
	if (!isRecord(data) || !Array.isArray(data.appGroups)) throw new Error('missing "appGroups" array');
	return data.appGroups.map((group: unknown, index) => {
		const where = `appGroups[${index}]`;
		if (!isRecord(group)) throw new Error(`${where} must be an object`);
		return {
			apps: resolveApps(group.apps, where),
			screens: resolveScreens(group.screens, where),
			sizes: resolveSizes(group.sizes, where)
		};
	});
}

// Layouts live outside this repo; the path can be overridden with the `layoutsPath` user default.
export function loadWindowLayout(path: string = setting('layoutsPath')): WindowLayout[] {
	const json = hs.fs.read(path);
	if (json == null) throw new Error(`could not read ${path}`);
	return parseWindowLayout(json);
}
