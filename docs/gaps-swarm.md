# Gaps swarm (2026-12-28)

**The end**, in the owner's words: "tackle issues like this we still have gaps in", "update the readme with new pictures from app", "is there no contribution.md". "Issues like this" are the eight in `docs/roadmap.md`, "A second look at the same code (2026-12-28)": cases where something ordinary goes wrong (a PC sleeps, a device list fails, Windows refuses once, somebody clicks Cancel) and FreeSeries ends up silent, on the wrong output, or saying something untrue.

**Not in this round:** new features, a new look, the site, releasing, installing over the owner's app, the 22 ms lead.

## Rules for every worker

- The installed app is the owner's live audio, playing now. Never stop, restart, freeze, upgrade or configure it, and never write to its folders. Never stop a process by name; stop only a process id you started.
- Never open a real audio device: no `cargo run`, nothing in `examples/` except `dspbench` and `feedsim`, no Start in `npm run tauri:dev`, no `npm run upgrade`, no `cargo test -- --ignored`, no `tools/*.ps1`. Never change the Windows default output, a scheduled task, a driver or the registry.
- Reproduce with a test on fakes, or in the UI's mock backend. Reading the installed app's logs in `%LOCALAPPDATA%\dev.freeseries.app\logs` is fine and useful.
- cargo with `-j 4`. Run only your own area's tests; the full check is the lead's.
- Leave changes uncommitted. Don't touch `tools/compare-audio-app.ps1` or `.impeccable/`. Don't delete anything you did not create.
- Tests never wait on real time beyond a fraction of a second.
- Don't name or describe forks anywhere.
- A finding you could not reproduce is marked "unproven". "Nothing worth fixing here" is a good answer. Don't list what `docs/qa/2026-12-27-*.md` or the roadmap already says is fixed.

## Round 1: find (no product code) and write

Finders write `docs/qa/2026-12-28-<area>.md`, at most eight findings, worst for a user first: what happens to them, how to see it (a failing test in a code block, or a journey step), file and line, the fix in a sentence.

| Area | Files | Look for |
|---|---|---|
| playback | `src/engine.rs native.rs wasapi.rs watch.rs default_output.rs`, `app/src-tauri/src/handback.rs resume.rs`, `follow_engine` and `let_go` in `lib.rs` | sleep and wake, unplug and replug, a device under a new id, an output that goes silent twice, quit during a restart, a default Windows changed meanwhile. The three left-overs named in the roadmap under "QA by three fresh workers" |
| voice | `src/mic.rs voice.rs headset.rs routing.rs spatial.rs`, the mic parts of `lib.rs` | the same for the mic, the cable, the headset, app pinning and spatial sound |
| shell | the rest of `app/src-tauri/` with `resources/` and `windows/`: setup, installer, update, autostart, agent, files | interrupted, refused, cancelled, twice at once, odd paths and user names, offline |
| use | `app/src/`, driven with `.claude/skills/verify-freeseries` | a stranger's first week: every state where the page says something that isn't so, a control that does nothing, a change that gets lost |

| Writing | Files |
|---|---|
| CONTRIBUTING and templates | `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/`, `.github/pull_request_template.md` |
| README and pictures | `README.md`, `docs/screenshots/`, `tools/readme-shots.mjs` |

## Round 2: build

Shared by several pieces: `app/src-tauri/src/lib.rs` and `app/src/App.tsx`. Small additions only, read again just before each edit.

| Piece | Built |
|---|---|
| Playback and hand-back | playback 2, 3, 4, 6, 7, 8, and the tooltip of 5. Finding 1 (volume) came last, after the owner's yes |
| Mic | voice 3, 4, 6, 7 |
| Devices and pages | voice 1, 2, 5; use 1 to 8 |
| Shell | shell 1 to 7 |

## Round 3: check and fix

Three workers who built none of it: one uses the app, one reads every word, one reviews the engine and shell. Their lists are `docs/qa/2026-12-28-qa-{use,words,engine}.md`. Everything on them is fixed.
