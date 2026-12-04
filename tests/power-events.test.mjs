import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { startPowerEvents } = require('../compiled/lib/power-events.js');

function fixture({ muteOnLock = true, canMute = true } = {}) {
	const listeners = new Map();
	const timers = [];
	const device = {
		uid: 'speakers',
		_muted: false,
		get muted() { return this._muted; },
		set muted(value) { if (canMute) this._muted = value; }
	};
	globalThis.hs = {
		userdefaults: { get: key => key === 'muteOnLock' ? muteOnLock : null },
		power: {
			on: (event, listener) => listeners.set(event, listener),
			off: (event, listener) => { if (listeners.get(event) === listener) listeners.delete(event); }
		},
		audiodevice: {
			defaultOutputDevice: () => device,
			findDeviceByUID: uid => uid === device.uid ? device : null
		},
		timer: {
			doAfter(delay, callback) {
				const timer = { delay, callback, stopped: false, stop() { this.stopped = true; } };
				timers.push(timer);
				return timer;
			}
		}
	};
	let refreshes = 0;
	const stop = startPowerEvents(() => refreshes++);
	return {
		device, stop, listeners, timers,
		refreshes: () => refreshes,
		fire: event => listeners.get(event)(),
		flush() { for (const timer of timers.splice(0)) if (!timer.stopped) timer.callback(); }
	};
}

test('wake events coalesce into one delayed layout refresh', () => {
	const state = fixture();
	state.fire('systemDidWake');
	state.fire('screensDidWake');
	assert.equal(state.timers.filter(timer => !timer.stopped).length, 1);
	assert.equal(state.refreshes(), 0);
	state.flush();
	assert.equal(state.refreshes(), 1);
});

test('lock mutes output and unlock restores it and refreshes the layout', () => {
	const state = fixture();
	state.fire('screensDidLock');
	assert.equal(state.device.muted, true);
	state.fire('screensDidUnlock');
	assert.equal(state.device.muted, false);
	state.flush();
	assert.equal(state.refreshes(), 1);
});

test('output that was already muted stays muted after unlock', () => {
	const state = fixture();
	state.device.muted = true;
	state.fire('screensDidLock');
	state.fire('screensDidUnlock');
	assert.equal(state.device.muted, true);
});

test('muting on lock can be disabled', () => {
	const state = fixture({ muteOnLock: false });
	state.fire('screensDidLock');
	assert.equal(state.device.muted, false);
});

test('devices without a mute control are left alone', () => {
	const state = fixture({ canMute: false });
	state.fire('screensDidLock');
	state.fire('screensDidUnlock');
	assert.equal(state.device.muted, false);
});

test('stop removes listeners and cancels a pending refresh', () => {
	const state = fixture();
	state.fire('systemDidWake');
	state.stop();
	assert.equal(state.listeners.size, 0);
	state.flush();
	assert.equal(state.refreshes(), 0);
});
