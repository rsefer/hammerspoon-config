import SDCWindows from './lib/SDCWindows.js';
import { applyMonitors, defaults, deskLabels, detectDeskSetup, displaySettleDelay } from './lib/defaults.js';
import { debounce } from './lib/debounce.js';
import { loadLayoutFileSafely } from './lib/window-layout.js';
import { initAlert } from './lib/alerts.js';
import { startPowerEvents } from './lib/power-events.js';

hs.ipc.start();

if (!hs.appinfo.versionAtLeast('1.0.0-beta.10')) {
	console.warn(`Hammerspoon 2 ${hs.appinfo.version} is older than 1.0.0-beta.10, which this config targets.`);
}

// Layout placement sets many window frames at once and re-checks them 0.2 s later; animating them would race that check.
hs.window.animationDuration = 0;

// Monitor identifiers come from the layouts file, so load it before detecting the desk setup.
const layoutFile = loadLayoutFileSafely();
if (layoutFile) applyMonitors(layoutFile.monitors);

const initialDeskSetup = detectDeskSetup();
hs.userdefaults.set('deskSetup', initialDeskSetup);
hs.userdefaults.set('deskSetupLabel', deskLabels[initialDeskSetup]);
const sdcWindows = new SDCWindows(layoutFile, initialDeskSetup);

if (hs.permissions.checkAccessibility()) {
	sdcWindows.start();
} else {
	hs.permissions.requestAccessibility();
	console.warn('Grant Accessibility permission to Hammerspoon 2, then reload this config.');
}

hs.hotkey.bind(defaults.hotkeyCombo, '/', () => {
	console.log('Hammerspoon is reloading');
	hs.reload();
});
hs.hotkey.bind(defaults.hotkeyCombo, '\\', () => sdcWindows.resetAllApps());
hs.urlevent.bind('reset_all_apps', () => sdcWindows.resetAllApps());
hs.urlevent.bind('reload_config', () => hs.reload());

// Docks and displays fire several change events while they re-enumerate; wait for them to settle before placing windows.
const displayChange = debounce(() => sdcWindows.handleDisplayChange(), displaySettleDelay);
hs.screen.on('change', displayChange.call);
hs.userdefaults.on('deskSetup', value => sdcWindows.setDeskSetup(value));
// Re-apply layouts after wake/unlock (display changes are handled above); mute output while locked.
const stopPowerEvents = startPowerEvents(() => sdcWindows.resetAllApps(false));

hs.onShutdown = () => {
	stopPowerEvents();
	displayChange.cancel();
	sdcWindows.stop();
};

initAlert(`Configuration loaded: ${deskLabels[sdcWindows.currentDeskSetup] || deskLabels.laptop}`, { font: HSFont.body() });
console.log('Hammerspoon 2 config loaded');
