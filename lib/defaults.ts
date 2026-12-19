interface Settings {
	hotkeyCombo: string[];
	primaryMonitorName: string;
	secondaryMonitorMain: string;
	secondaryMonitorAlt: string;
	tertiaryMonitorNames: (string | number)[];
	terminalAppName: string;
	windowGap: number;
	deskSetup: string;
	muteOnLock: boolean;
	layoutsPath: string;
	innerGap?: number;
	outerGap?: number;
}

export const defaults: Settings = {
	hotkeyCombo: ['cmd', 'alt', 'ctrl'],
	// Monitor identifiers come from the `monitors` block of the layouts file (see applyMonitors).
	primaryMonitorName: '',
	secondaryMonitorMain: '',
	secondaryMonitorAlt: '',
	tertiaryMonitorNames: [],
	terminalAppName: 'Rex',
	windowGap: 8,
	deskSetup: 'laptop',
	muteOnLock: true,
	layoutsPath: '~/dotfiles/config/layouts.json'
};

// Displays re-enumerate for a few seconds after a change, wake or unlock; placing windows sooner often lands on a stale layout.
export const displaySettleDelay = 3;

export type Monitors = Pick<Settings, 'primaryMonitorName' | 'secondaryMonitorMain' | 'secondaryMonitorAlt' | 'tertiaryMonitorNames'>;

export function applyMonitors(monitors: Monitors) {
	Object.assign(defaults, monitors);
}

export function secondaryMonitorNames() {
	return [setting('secondaryMonitorMain'), setting('secondaryMonitorAlt')];
}
export const deskLabels: Record<string, string> = {
	desk: 'Desk',
	deskAlt: 'Desk (DELL)',
	laptopWithSide: 'Laptop with Side Monitor',
	laptop: 'Laptop'
};

export function matchesScreenIdentifier(screen: HSScreen, identifier: string | number): boolean {
	return screen.name === identifier || screen.id === identifier || screen.uuid === identifier;
}

export function detectDeskSetup(screens = hs.screen.all()): string {
	const matches = (identifier: string | number) => screens.some(screen => matchesScreenIdentifier(screen, identifier));
	const hasSideMonitor = setting('tertiaryMonitorNames').some(matches);
	if (matches(setting('secondaryMonitorMain'))) return 'desk';
	if (matches(setting('secondaryMonitorAlt'))) return 'deskAlt';
	return hasSideMonitor || screens.length > 1 ? 'laptopWithSide' : 'laptop';
}

// A user default overrides the given fallback.
export function overridable<Key extends keyof Settings>(key: Key, fallback: Settings[Key]): Settings[Key] {
	const value = hs.userdefaults.get(key) as Settings[Key] | null | undefined;
	return value ?? fallback;
}

export function setting<Key extends keyof Settings>(key: Key): Settings[Key] {
	return overridable(key, defaults[key]);
}
