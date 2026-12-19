## TypeScript and Development

Install the development dependencies and build once before reloading Hammerspoon:

```sh
npm install
npm run build
```

The plain JavaScript entry point loads the compiled TypeScript config from
`compiled/config.js`. Edit `config.ts` and the TypeScript modules in `lib/`, not
the generated files. All library modules are linted and strictly type-checked.
Imports retain `.js` extensions so the compiled CommonJS modules load correctly.

Raycast's Window Management gaps are read in-process from its newest Cloud Sync
settings snapshot (`lib/raycast-gaps.ts`) at startup and whenever the snapshots
change, so no Node installation is needed at runtime. Fullscreen windows are
skipped when resetting app layouts.

Start development mode with:

```sh
npm start
```

Development mode runs ESLint with auto-fixes, compiles, and requests a Hammerspoon
reload on startup and whenever source files are saved. Remaining lint or
TypeScript errors appear in the terminal and block that build and reload; the
watcher keeps running. Reload Hammerspoon once after the initial build to register
the `hammerspoon2://reload_config` callback, using the existing Cmd+Alt+Ctrl+/
shortcut or its menu. Subsequent successful builds reload automatically without
bringing Hammerspoon to the foreground. Press Ctrl+C to stop development mode.

Standalone checks are available with `npm run lint`, `npm run lint:fix`, and
`npm run typecheck`. Dependencies and compiled output are ignored by Git.

`npm run update:hammerspoon` installs the newest release (pre-releases included), then
refreshes `hammerspoon.d.ts`, builds and reloads. It keeps the old app until the new one
is in place, and refuses an app signed by a different team than the installed one
(`--allow-team-change` overrides). It authenticates to GitHub with `GITHUB_TOKEN` or
`gh auth token` when available. Other flags: `--force`, `--skip-build`, or a release tag.

The official `hammerspoon.d.ts` provides ambient Hammerspoon API types. Update it
when upgrading Hammerspoon 2. The updater queries `hs.appinfo.version` through
`hs2 --no-prompt` and downloads the matching published docs; pass a docs version
after `--` to override automatic detection:

```sh
npm run docs:typescript
npm run docs:typescript -- VERSION
```

The first line of `hammerspoon.d.ts` records the docs URL it came from; `npm start` and the
updater skip the download when it already matches (`--force` downloads again).

See the [Hammerspoon TypeScript guide](https://www.hammerspoon.org/2/main/js/typescript-guide.html).

## Window layouts

Per-app screens and sizes live in `~/dotfiles/config/layouts.json` (override the
path with `hs.userdefaults.set("layoutsPath", ...)`). Saving the file reloads it
and re-applies the layouts to all running apps, with no Hammerspoon reload needed.
An invalid edit logs an error and keeps the previous layouts. The top-level `ignoreTitles` lists window titles that are never moved. The `monitors` block names the displays used to detect the desk setup and to
place windows; a user default with the same key (for example
`hs.userdefaults.set("primaryMonitorName", ...)`) overrides it. Changing it
re-detects the desk setup. Each entry in `appGroups` has
`apps`, plus `screens` and `sizes` keyed by desk setup (`deskAlt`, `desk`,
`laptopWithSide`, `laptop`):

- `apps`: app names or bundle IDs; `"$browsers"` and `"$terminals"` expand to the
  file's top-level `browsers` and `terminals` lists (`name`, `bundleID`, and for
  browsers an optional `ignoreWindowTitles` of windows to leave alone).
- `screens`: `null` (primary/secondary default), a monitor name, ID or UUID, or a
  `"$primaryMonitorName"`, `"$secondaryMonitorMain"`, `"$secondaryMonitorAlt"` or
  `"$tertiaryMonitorNames"` reference to the file's `monitors` block.
- `sizes`: a preset from `lib/window-sizes.ts` (`"full"`, `"halves.left"`,
  `"thirds.right"`, ...) or a literal `[x, y, width, height]` on the 100×60 grid.

The top-level `windowRules` decide what happens to a *new* window of an app (the first
rule whose `apps` match wins; `$browsers` and `$terminals` work here too). Apps without a
rule are only placed on reset. A rule can set:

- `firstWindowOnly`: place the window only if it is the app's only window.
- `ignoreTitles`: window titles that are left alone.
- `titleContains`: place the window only when its title contains this text.
- `snapToPreset`: also snap windows that are close to a preset size to that preset.

An entry in `terminals` can have `fontSize` (`{ "default": 14, "tertiary": 20 }`), which
sets Terminal.app's font size through AppleScript when a window is placed (`tertiary`
applies on the `tertiaryMonitorNames` displays).

If the file is missing or invalid at startup, an error is logged and no layouts are applied.
Tests use their own copy in `tests/fixtures/layouts.json`.

## Wake and lock

After wake or unlock, and after a display change, layouts are re-applied once displays have
settled (3 s debounce; only a display change shows the desk setup alert). While the screen is locked, the default output device is
muted and restored on unlock, but only if it wasn't already muted. Disable the
muting from the Hammerspoon 2 console:
```
hs.userdefaults.set("muteOnLock", false)
```

## Permissions

The JavaScript config targets Hammerspoon 2. Desk mode is detected at startup
and whenever connected displays change, using the monitor names and IDs in the
`monitors` block of the layouts file (or their user-default overrides). A manual selection lasts until the next
display change or reload, for example in the Hammerspoon 2 console:
```
hs.userdefaults.set("deskSetup", "desk")
```

Window-created automation requires Accessibility permission for Hammerspoon 2.
After granting it in System Settings, reload the config.

If permissions remain stuck, remove and re-add Hammerspoon 2 under System
Settings > Privacy & Security > Accessibility or Automation, as appropriate.

For Reminders, run the following in the Hammerspoon 2 console to trigger its
Automation permission prompt:
```
hs.osascript.applescript('tell application "Reminders" to return default account')
	.then(result => console.log(result.success ? result.result : result.raw))
```
