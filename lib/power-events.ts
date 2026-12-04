import { setting } from './defaults.js';

type PowerEvent = Parameters<typeof hs.power.on>[0];

// Displays re-enumerate for a few seconds after wake or unlock; placing windows sooner often lands on a stale layout.
const refreshDelay = 3;

export function startPowerEvents(refreshLayout: () => void) {
	let refreshTimer: HSTimer | null = null;
	let mutedDeviceUID: string | null = null;

	const scheduleRefresh = () => {
		refreshTimer?.stop();
		refreshTimer = hs.timer.doAfter(refreshDelay, () => {
			refreshTimer = null;
			refreshLayout();
		});
	};

	const muteOutput = () => {
		if (!setting('muteOnLock') || mutedDeviceUID) return;
		const device = hs.audiodevice.defaultOutputDevice();
		if (!device || device.muted) return;
		device.muted = true;
		// Devices without a mute control stay unmuted; only remember what we actually changed.
		if (device.muted) mutedDeviceUID = device.uid;
	};

	const restoreOutput = () => {
		if (!mutedDeviceUID) return;
		const device = hs.audiodevice.findDeviceByUID(mutedDeviceUID);
		mutedDeviceUID = null;
		if (device) device.muted = false;
	};

	const handlers: [PowerEvent, () => void][] = [
		['systemDidWake', scheduleRefresh],
		['screensDidWake', scheduleRefresh],
		['screensDidLock', muteOutput],
		['screensDidUnlock', () => {
			restoreOutput();
			scheduleRefresh();
		}]
	];

	const registered: typeof handlers = [];
	for (const handler of handlers) {
		try {
			hs.power.on(...handler);
			registered.push(handler);
		} catch (error) {
			console.warn(`[SDCWindows] Could not watch ${handler[0]}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	return () => {
		for (const [event, listener] of registered) hs.power.off(event, listener);
		refreshTimer?.stop();
		refreshTimer = null;
	};
}
