# Performance swarm (2026-12-27)

**The end**, in the owner's words: "pick the code base apart, try to improve performance": latency, memory use and fewer bugs, in the engine and the UI. A peer claimed 10x. We report what was measured, per number, whatever it is.

**Not in this round:** exclusive-mode output (locks every other app out of the device, the owner's call), a new look, new features, the installer, the site, releasing.

## Baseline

Installed 0.4.1, engine running on two channels plus the mic, one 20 s sample, private memory:

| Process | % of one core | MB |
|---|---|---|
| Engine and shell (`freeseries-app`) | 5.9 | 15 |
| WebView2 browser | 2.9 | 40 |
| GPU | 3.2 | 144 |
| Renderer | 6.0 | 65 |
| Other helpers | 0.6 | 24 |

Added delay about 35 ms on every route, mic about 115 ms (docs/roadmap.md, "Latency"; read it before proposing anything there, several ideas are already measured and dead).

## Rules for every worker

- The installed app is the owner's live audio, playing now. Never stop, restart, freeze, upgrade or configure it. Never stop a process by name; stop only a process id you started.
- Never open a real audio device: no `cargo run`, none of the existing `examples/`, no Start in `npm run tauri:dev`, no `npm run upgrade`, no `cargo test -- --ignored`, no `tools/*.ps1`. Engine work is proven with synthetic buffers.
- Reading counters of the running processes (Get-Process, Get-Counter) is fine.
- Builds have starved live audio before: pass `-j 4` to cargo and don't loop builds.
- Benchmarks finish in about a minute, are release builds, report the best and median of several runs, and are repeated if another worker's build was running.
- Leave changes uncommitted. Don't touch `tools/compare-audio-app.ps1` or `.impeccable/`: another session's.
- Don't delete anything you did not create.
- A finding without a measurement or a reproduction is marked "unproven", not dressed up. "Nothing worth fixing here" is a good answer.

## Round 1: find (no product code changes)

Each finder writes `docs/qa/2026-12-27-<area>.md`: ranked findings, each with how to see it (command and output), what it costs a user, the file and line, the fix in a sentence, and the expected gain.

| Area | Files |
|---|---|
| dsp | `src/eq.rs strip.rs level.rs voice.rs spectrum.rs probe.rs`, the processing in `mic.rs`; may add `examples/dspbench.rs`, which opens no device |
| realtime | `src/native.rs wasapi.rs mic.rs`: delay, locks, allocation, logging and COM calls on the audio threads |
| control | `src/engine.rs routing.rs default_output.rs spatial.rs headset.rs idle.rs`: polling, races, leaks, wrong states |
| shell | `app/src-tauri/`: commands, IPC, startup, WebView2 processes and memory |
| ui | `app/src/`: renders, polls, canvas, CSS paint cost, bundle, state bugs |

## Round 2: build

Filled in as findings land.

| Piece | Files | From |
|---|---|---|
| Engine loop: long waits after a restart, sessions that die young, a failed listing, slider drags, endless tries | `src/engine.rs` | control 1, 2, 5, 8, 9. Done |
| Sound maths: silence that costs 14 times a voice, thumps between presets, mic clicks, NaN, silent sides skipped | `src/voice.rs eq.rs spectrum.rs probe.rs mic.rs` | dsp 1-5, 7. Done (575f9e8). Left out: SIMD, AVX2, cleaning a mono call once |
| Wrong states: a headset that is off counts as on, Windows' default stuck, one bad endpoint frees no app, HID listing every 2 s | `src/headset.rs routing.rs`, `app/src-tauri/src/handback.rs`, `follow_engine` in `lib.rs` | control 3, 4, 6, 10. Done |
| Changed outputs noticed at once: `Engine::look()` from the headset's event and `IMMNotificationClient` | `src/engine.rs`, `src/watch.rs`, `lib.rs` | control 7. Done, not tried with a real plug |
| Mic: corrections for nothing, a packet too long before the first word | `src/mic.rs` | realtime 4, 7. Done |
| Playback delay: one margin instead of two, no volume calls, a dead output is noticed | `src/native.rs wasapi.rs` | realtime 1, 2, 3, 6, 7. Done, in simulation only (0be4f1e, 889bdcc) |
| Shell: a minimised window stops painting, a failed update restarts the app, slow commands off the window's thread | `app/src-tauri/src/lib.rs update.rs` | shell 1, 3, 6. Done (34c4bf1), minimise seen in a real window |
| UI: loops at their own pace, drags that save 100 times a second, two state bugs | `app/src/` | ui 1-8, part of 9. Done |

Left for later: starting from a saved plan at logon (shell 4), `--disable-gpu` (shell, owner's call), closing the tray panel's webview after a minute (25 MB), the log on its own thread (realtime 5).

At most three workers at once, and none started while the full check runs (the PC reset itself at 19:43 on 2026-12-27).

## Round 3: QA

Three fresh workers who built none of it: one uses the app on the mock backend from the first start, one reads every label, prompt and error against what the app does, one reviews the engine and shell diff (`793b2fc..HEAD`) and tries to break it. Reports: `docs/qa/2026-12-27-qa-{use,words,engine}.md`. They change no product code; the lead fixes the worst.

## Round 4: fix

Engine and shell, by the lead: qa-engine 1, 4, 6, the volume read that failed, qa-words 2, 3, 7, 8, 11. UI, by a builder: all of qa-use, qa-words 1, 4, 5, 6, 9, 10. Left out: qa-engine 3, 5, 7, rare and listed in the roadmap.
