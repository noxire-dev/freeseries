---
name: verify-freeseries
description: Drive the FreeSeries UI in headless Chrome on its mock backend and screenshot it, to prove a change to app/src works. Use after any UI, settings or preset change, or when a UI bug is reported.
---

# Verify FreeSeries

Drives the real React UI with real mouse and key events against the mock backends in `app/src/api.ts`. No audio device, no Tauri, no installed app.

Run everything from the repo root.

## Launch

Nothing to launch by hand. `drive.mjs` starts its own Vite server on a free port, starts its own headless Chrome with a throwaway profile, and stops both. Needs `npm ci` in `app/` and Chrome (`CHROME=<path>` if it is elsewhere).

## Doctor

```
node .claude/skills/verify-freeseries/drive.mjs run "go /" "see button.nav::Devices" "shot doctor"
```

Exit 0 means the server, Chrome and the app all render.

## Drive

```
node .claude/skills/verify-freeseries/drive.mjs journeys            # all, about 6 min in one go; split over three runs, 2 min
node .claude/skills/verify-freeseries/drive.mjs journeys mic preset # some
node .claude/skills/verify-freeseries/drive.mjs run <step>...       # your own; the step list is at the top of drive.mjs
```

The viewport is 1040x700, the app's window. For the smallest window the app allows: `WIDTH=860 HEIGHT=600`.

`/?mac` shows the Mac app on any system (without it the preview is the Windows one, on a Mac too): macOS wording, the three app-audio channels, a MacBook's devices and BlackHole 2ch as the cable. With `&fresh` the channels are missing until Allow is pressed, with `&nocable` there is no BlackHole. The `mac-*` journeys run on it and fail on any word that belongs to Windows, tooltips included. It doesn't show the window's traffic lights, which macOS draws over the top left 78 px.

Mock switches, on the URL: `/?fresh` (nothing set up), `/?nocable` (no VB-CABLE), `/?cablefails` (it doesn't install), `/?shared` (Lowest delay is refused), `/?media`, `/?chat` (that channel's device exists), `/?update`, `/?offline` (a newer version; no answer from GitHub), `/?update&blocked` (its installer doesn't start), `/?stuck` (the headset is listed and won't open), `/?none` (every output that was picked is off), `/?resumed` (the shell already plays, as at a start with Windows), `/?listfail` (no device lists for 1.5 s, `=6000` for 6 s), `/?latecable`, `/?latertk`, `/?latefx` (listed after 3 s).

Hooks on `window`: `failSetup("why")` (the next install fails), `failMic("refused" | "missing" | "cable" | null)`, `unstick()`, `unplug("arctis", "cable")` (those are out, the rest is in), `failLists(true)`, `headsetSays({ online: false })`, `apps.open/close/fail/slow`, `agent(message)`; `defaultAsked` counts, `heard` is the last `setPreset`.

Add a journey to `journeys.mjs` for each UI bug reported: watch it fail, fix, watch it pass. The features are in [features/](features/README.md).

## Evidence

Screenshots go to a new temp folder, printed on the last line. To keep them, set `OUT` to an absolute path, for example `OUT="$PWD/.claude/skills/verify-freeseries/evidence"` (gitignored). Open them: a PASS says the selectors were found, not that the page looks right. A failed journey saves `FAIL-<name>.png`.

## Cleanup

Automatic, including after a failure. Screenshots stay. Never stop a `node`, `chrome` or `freeseries` process by name.

## What this cannot prove

The engine, the Tauri commands, the tray, the hotkeys, the real MCP endpoint, headset hardware, and anything about sound. Those need the checks in `check.ps1`, or a person at the dev build (see AGENTS.md). AutoEq is not mocked: the headphone picker downloads from GitHub.
