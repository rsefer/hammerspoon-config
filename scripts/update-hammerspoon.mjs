import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = 'Hammerspoon/Hammerspoon2';
const appName = 'Hammerspoon 2';
const appPath = `/Applications/${appName}.app`;
const root = fileURLToPath(new URL('..', import.meta.url));

const args = process.argv.slice(2);
const includePre = args.includes('--pre');
const force = args.includes('--force');
const skipBuild = args.includes('--skip-build');
const allowTeamChange = args.includes('--allow-team-change');
const requested = args.find(arg => !arg.startsWith('--'));

function run(cmd, cmdArgs, options = {}) {
	const result = spawnSync(cmd, cmdArgs, { encoding: 'utf8', stdio: options.inherit ? 'inherit' : 'pipe', cwd: root, ...options });
	if (result.error) throw new Error(`${cmd}: ${result.error.message}`);
	if (result.status !== 0 && !options.allowFailure) {
		throw new Error(`${cmd} ${cmdArgs.join(' ')} failed (${result.status}): ${result.stderr?.trim() ?? ''}`);
	}
	return result;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// GITHUB_TOKEN, else the token of a logged-in `gh`, else anonymous (60 requests an hour).
function githubToken() {
	if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
	const result = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' });
	return result.status === 0 ? result.stdout.trim() : '';
}

async function fetchRelease() {
	const headers = { Accept: 'application/vnd.github+json' };
	const token = githubToken();
	if (token) headers.Authorization = `Bearer ${token}`;
	let url = `https://api.github.com/repos/${repo}/releases/latest`;
	if (requested) url = `https://api.github.com/repos/${repo}/releases/tags/${requested}`;
	else if (includePre) url = `https://api.github.com/repos/${repo}/releases?per_page=1`;
	const response = await fetch(url, { headers });
	if (!response.ok) throw new Error(`GitHub API ${url}: ${response.status} ${response.statusText}`);
	const body = await response.json();
	return Array.isArray(body) ? body[0] : body;
}

function installedVersion() {
	const plist = `${appPath}/Contents/Info.plist`;
	if (!existsSync(plist)) return null;
	const result = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', plist], { allowFailure: true });
	return result.status === 0 ? result.stdout.trim() : null;
}

// The signing team of an app bundle, from `codesign -dv` (which prints to stderr).
function teamIdentifier(app) {
	const result = run('codesign', ['-dv', app], { allowFailure: true });
	return /^TeamIdentifier=(.+)$/m.exec(result.stderr ?? '')?.[1] ?? null;
}

async function quitApp() {
	const running = () => run('osascript', ['-e', `application "${appName}" is running`]).stdout.trim() === 'true';
	if (!running()) return false;
	console.log(`[update] Quitting ${appName}…`);
	run('osascript', ['-e', `tell application "${appName}" to quit`], { allowFailure: true });
	for (let i = 0; i < 20 && running(); i++) await sleep(500);
	if (running()) {
		run('pkill', ['-x', appName], { allowFailure: true });
		await sleep(1000);
	}
	return true;
}

async function waitForIpc() {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		if (run('hs2', ['--no-prompt'], { input: 'hs.appinfo.version', allowFailure: true }).status === 0) return;
		await sleep(500);
	}
	throw new Error(`${appName} IPC did not come up in 30s. Ensure the config calls hs.ipc.start().`);
}

const release = await fetchRelease();
const version = release.tag_name;
const current = installedVersion();
console.log(`[update] Latest: ${version}${release.prerelease ? ' (pre-release)' : ''}; installed: ${current ?? 'none'}`);

const asset = release.assets.find(a => /^Hammerspoon-2-.*\.zip$/.test(a.name) && !/dSYM/i.test(a.name));
if (!asset) throw new Error(`No app zip found in release ${version}`);

if (current === version && !force) {
	console.log('[update] Already up to date; skipping install (use --force to reinstall).');
} else {
	const tmp = await mkdtemp(join(tmpdir(), 'hs2-'));
	try {
		const zipPath = join(tmp, asset.name);
		console.log(`[update] Downloading ${asset.name}…`);
		const response = await fetch(asset.browser_download_url);
		if (!response.ok) throw new Error(`Download failed: ${response.status} ${response.statusText}`);
		await writeFile(zipPath, Buffer.from(await response.arrayBuffer()));

		const extractDir = join(tmp, 'out');
		run('ditto', ['-x', '-k', zipPath, extractDir]);
		const apps = (await readdir(extractDir)).filter(name => name.endsWith('.app'));
		if (apps.length !== 1) throw new Error(`Expected one .app in zip, found: ${apps.join(', ') || 'none'}`);
		const newApp = join(extractDir, apps[0]);

		const verify = run('codesign', ['--verify', '--deep', '--strict', newApp], { allowFailure: true });
		if (verify.status !== 0) throw new Error(`Code signature check failed: ${verify.stderr.trim()}`);

		// A valid signature only proves the zip is signed by someone; the installed app tells us who we trust.
		const newTeam = teamIdentifier(newApp);
		const oldTeam = existsSync(appPath) ? teamIdentifier(appPath) : null;
		if (oldTeam && newTeam !== oldTeam && !allowTeamChange) {
			throw new Error(`The new app is signed by team ${newTeam ?? 'unknown'}, not the installed app's ${oldTeam}. Use --allow-team-change if that is expected.`);
		}
		console.log(`[update] Signed by team ${newTeam ?? 'unknown'}${oldTeam ? (newTeam === oldTeam ? ' (matches installed)' : ' (changed, allowed)') : ''}.`);

		// Copy next to the destination first (same volume) so a failed copy never costs us the working app,
		// then swap by renaming and keep the old app until the new one is in place.
		const staged = `/Applications/.${appName}.new.app`;
		const backup = `/Applications/.${appName}.old.app`;
		await rm(staged, { recursive: true, force: true });
		await rm(backup, { recursive: true, force: true });
		run('ditto', [newApp, staged]);
		await quitApp();
		const hadApp = existsSync(appPath);
		if (hadApp) await rename(appPath, backup);
		try {
			await rename(staged, appPath);
		} catch (error) {
			if (hadApp) await rename(backup, appPath);
			throw error;
		}
		await rm(backup, { recursive: true, force: true });
		console.log(`[update] Installed ${appPath}`);
	} finally {
		await rm(tmp, { recursive: true, force: true });
	}
}

// Launch (or relaunch) so hs2/IPC is available, then refresh types and rebuild.
run('/usr/bin/open', ['-g', '-a', appPath]);
await waitForIpc();

console.log('[update] Updating hammerspoon.d.ts…');
run('node', ['scripts/update-hammerspoon-types.mjs', version], { inherit: true });

if (!skipBuild) {
	console.log('[update] Building…');
	run('npm', ['run', 'build'], { inherit: true });
	run('/usr/bin/open', ['-g', 'hammerspoon2://reload_config'], { allowFailure: true });
	console.log('[update] Requested config reload.');
}
console.log('[update] Done.');
