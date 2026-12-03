interface Terminal {
	name: string;
	bundleID: string;
}

export const terminals: Terminal[] = [
	{ name: 'Terminal', bundleID: 'com.apple.Terminal' },
	{ name: 'iTerm2', bundleID: 'com.googlecode.iterm2' },
	{ name: 'Ghostty', bundleID: 'com.mitchellh.ghostty' },
	{ name: 'Rex', bundleID: 'com.superlogical.rex' }
];

export function isTerminalApp(app: { name?: string | null; bundleID?: string | null }): boolean {
	return terminals.some(item => item.name === app.name || item.bundleID === app.bundleID);
}
