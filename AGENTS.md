# FreeSeries

A free Sonar alternative for Windows: parametric EQ that sits after the user's own Atmos or DTS, a Game / Media / Chat mixer with per-app routing, AutoEq headphone correction, an RNNoise mic through VB-CABLE, an Arctis Nova Pro plugin and a local MCP endpoint an agent can tune the sound through. AGPL-3.0. [README.md](README.md) is the user-facing description, [PRODUCT.md](PRODUCT.md) the audience and purpose, [DESIGN.md](DESIGN.md) the look.

## The layout

| Where | What |
|---|---|
| `src/` | The audio engine crate. EQ, mixing, routing, mic, headset protocol. `cargo run` is a CLI for it. |
| `src/platform/`, `app/src-tauri/src/platform/`, `app/src/platform/` | What each system does its own way: sound, the shell, the interface's words. See [Core and platforms](#core-and-platforms). |
| `app/src-tauri/` | The Tauri 2 shell: commands, setup, autostart, the MCP server, handing the Windows default back. |
| `app/src/` | The React UI. `App.tsx` holds the state, `views.tsx` the pages, `presets.tsx` the preset menu and what is under the EQ, `Flyout.tsx` the panel over the tray icon, `VoiceSetup.tsx` with `voicetune.ts` "Set up my voice", `backup.ts` the settings file, `api.ts` the Tauri and mock backends. |
| `examples/` | Hardware probes and measurement tools (`latency.rs`, `soak.rs`, `wakes.rs`, `miclatency.rs`). `dspbench.rs` (cost of the sound maths) and `feedsim.rs` (playback delay under load) open no device. |
| `tools/` | PowerShell for load and stall tests, `readme-shots.mjs` for the README screenshots, `release.mjs` for versions and who gets a release, `fresh-pc/` for the install test in CI. |
| `app/src-tauri/resources/` | The two drivers, exactly as their makers publish them, and the scripts that install and remove them. `remove.ps1 -Device -Cable -DryRun` says what it would remove; without `-DryRun` it is the live setup. |
| `site/` | The landing page for `freeseries.mirako.computer`: plain HTML, CSS and one script, no build. Look at it with `python -m http.server 5210 -d site`. Its claims come from the README, so change both. Deploying is public: ask the owner first. |
| `docs/roadmap.md` | A dated log of what was built, what was measured and what is still unproven. Read it before trusting a number. |

## Core and platforms

The core is everything outside the `platform/` folders and is the same for everyone. It never asks which system it runs on: no `cfg(windows)`, `cfg(target_os)` or `MAC` there. Each `platform/` has one folder or file per system with the same names in it, and one `mod.rs` or `index.ts` that picks. A new system is one more of each.

| Part | What a system provides |
|---|---|
| `src/platform/` | `Native` (plays the mix), `Devices`, `Routing`, `mic`, `watch`, `idle_for`, `hid_path`, `wake` |
| `app/src-tauri/src/platform/` | setup, start at login, the default output, what the window needs, a few texts |
| `app/src/platform/` | `SYSTEM`: the words, and what there is to offer (`spatial`, `ownDevice`, ...) |

`npm run check` fails when the core asks. Exceptions, listed in `tools/release.check.mjs`: the engine's CLI (`src/main.rs`) has two Windows-only commands, one test in `files.rs` has a Windows path, and `MAC` stays for the preview's made-up devices (`api.ts`).

## Trying a change without touching the live setup

The installed app is the user's live audio. It runs in the tray and owns the Windows default output. Never stop a FreeSeries process by name, and never assume the thing you started is the only one running.

```
cd app && npm run dev          # the UI alone in a browser, mock backend, no audio. ?nocable fakes a PC without VB-CABLE.
cd app && npm run tauri:dev    # "FreeSeries dev": a second app beside the installed one, its own identifier and settings
```

The dev build never opens the mic path, because that would fight the installed app for the cable, and it does not register autostart.

Before any soak or tone run, read the installed app's last `engine Running` line and send the dev engine somewhere else. The tone tools measure whatever is on the output they listen to, so a shared output or a channel carrying live audio gives numbers that are about the other app, not about your change.

## Checks

```
pwsh -File check.ps1    # all of it: about 15 s warm, 3 min on a cold target/
```

It runs, and stops at the first failure:

```
cargo test                            # the engine: EQ math, mixing, routing, headset protocol, mic
cd app && npm run check               # eqmath, agent protocol, tray menu, device order, ear test, release rules, core and platforms
cd app && npm run build               # tsc, which is the only type check the UI gets
cd app/src-tauri && cargo test --lib  # the shell: token auth, elevation, default handback
```

`.githooks/pre-commit` runs it. In a new clone: `git config core.hooksPath .githooks`, then `npm ci` in `app/`.

CI (`.github/workflows/build.yml`) runs the tests on every push to master and builds the NSIS installer. A manual run (`gh workflow run build`) also puts it on a fresh PC: `tools/fresh-pc` installs the real app, clicks through setup, updates it from an older version, kills it, uninstalls it, and checks each time what Windows plays into. Those scripts refuse to run outside CI.

## On a Mac

`./check.sh` is `check.ps1` without the `examples/`, which build only on Windows; the commit hook picks the right one. It needs macOS 14.4 and Rust. In the preview, `/?mac` shows the Mac app. CI builds the `.dmg`; see Releasing for when it is published.

- `platform/windows/default.rs` in the shell (default output, hand-back, watchdog) has no Mac counterpart. It needs none: when FreeSeries is gone, macOS plays the apps normally.
- The system audio permission belongs to the program that started the engine: in a terminal that is the terminal. Without it a tap gives silence and no error, so `permission.rs` asks first.
- A change in shared code can break the Windows build unseen. `rustup target add x86_64-pc-windows-msvc`, then `cargo check --target x86_64-pc-windows-msvc --all-targets` checks the engine's types from here. CI does the rest.

## Releasing

The app is one program per system, with the core built into it. So a change to the core is a new version of every system's app, and a change in `platform/` is a new version of that system's app only. The tag says which:

| Tag | Who gets it | When |
|---|---|---|
| `v0.5.0` | everyone | the core changed |
| `windows-v0.5.1`, `macos-v0.5.1` | that system only | nothing but that system's own files changed |

`node tools/release.mjs` says what changed since the last releases and which of the two that needs.

1. `node tools/release.mjs 0.5.0`, or `node tools/release.mjs windows 0.5.1`, writes the version everywhere it stands. The number has to be above every version that system had; systems may skip numbers.
2. A section in `CHANGELOG.md`, which becomes the release notes: `## 0.5.0`, or `## Windows 0.5.1` / `## macOS 0.5.1`.
3. Push master, run the workflow by hand, and wait for the fresh-PC job.
4. Push the tag. CI refuses one that breaks these rules, repeats all checks and publishes. Publishing is public: ask the owner first.

- **Every release holds the newest files of every system.** GitHub has one "latest", and the download links and installed copies ask that one. What a release didn't build is carried over from the one before. Installed copies ask for their own system's file, `latest.json` on Windows and `latest-macos.json` on a Mac, so a Mac release offers nothing to Windows. Never publish a release by hand without them.
- **The Mac joins a release once the `APPLE_*` secrets are set** (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`, from a paid Apple Developer account). Until then a `v` release is Windows only and a `macos-v` tag is refused.
- What only one system's build needs is in `tauri.windows.conf.json` and `tauri.macos.conf.json`; a release for one system puts its version there.

The installer is built from our copy of Tauri's template (`app/src-tauri/windows/installer.nsi`), one change marked `FreeSeries:`, and of its messages (`English.nsh`), with the three about a running app reworded. Moving the Tauri CLI means fetching both for that version again.

Updates are signed with a key that is only in the owner's `~/.tauri/freeseries.key` and in the repository secret `TAURI_SIGNING_PRIVATE_KEY`. Without that key installed copies can never be updated again. Don't mark a release as a pre-release: GitHub's "latest" skips those.

Never skip, delete or loosen a check to get a pass. If a check is wrong, say so and show why.

## Proving a UI change

```
node .claude/skills/verify-freeseries/drive.mjs journeys   # about 6 min, or 2 min as three runs side by side; mock backend, prints where the screenshots are
```

Open the screenshots. How to add a journey and what this cannot prove: [the skill](.claude/skills/verify-freeseries/SKILL.md).

## Ways to hurt the live setup

- Pressing Start in `npm run tauri:dev` plays real audio. It leaves the Windows default output alone.
- `cargo run` and the programs in `examples/` open real audio devices, except `dspbench` and `feedsim`.
- `npm run upgrade` replaces the installed app.
- `setup.ps1`, and `remove.ps1` without `-DryRun`, install and remove real drivers.
- `cargo test -- --ignored` writes to the real Task Scheduler.

Ask before any of these.

## Surfaces a change has to hit

A behaviour is usually reachable from more than one place. When you change one, say in the report which of these applied:

- The page in `app/src/views.tsx` and whatever state it needs in `App.tsx`.
- The tray menu and the panel over the tray icon (`app/src/tray.ts`, `Flyout.tsx`, `flyout.rs`) and the hotkeys, which act on the Game channel.
- The MCP agent (`app/src/agent.ts`, `app/src-tauri/src/agent.rs`) and its `get_state`.
- Saved settings in `app/src/store.ts`, including a migration when the shape changes, and the check for it in `backup.ts` (a new field makes older files miss it unless it has a default).
- `docs/roadmap.md` for what was measured, and `README.md` when the user-visible behaviour or a published number changes.

A fork, `freeseries-linux` on branch `linux-port`, consumes the engine code and the settings shape. Shared files in `src/` have a second reader. Its Linux code belongs in the `platform/` folders when it comes back here.

## Finishing a change

1. `check.ps1` passes, and you saw it pass. A UI change also passes the journeys.
2. Anything visible was seen in a screenshot, in every state it has. `tools/readme-shots.mjs` re-shoots the README set.
3. `docs/roadmap.md` has a dated entry for what was built and what is still unproven on hardware.
4. The docs that describe the behaviour say the new behaviour.
5. A measured number in the README matches the measurement it came from, and the roadmap says how it was measured.
