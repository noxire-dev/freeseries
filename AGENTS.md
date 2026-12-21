# FreeSeries

A free Sonar alternative for Windows: parametric EQ that sits after the user's own Atmos or DTS, a Game / Media / Chat mixer with per-app routing, AutoEq headphone correction, an RNNoise mic through VB-CABLE, an Arctis Nova Pro plugin and a local MCP endpoint an agent can tune the sound through. AGPL-3.0. [README.md](README.md) is the user-facing description, [PRODUCT.md](PRODUCT.md) the audience and purpose, [DESIGN.md](DESIGN.md) the look.

## The layout

| Where | What |
|---|---|
| `src/` | The audio engine crate. WASAPI, EQ, mixing, routing, mic, headset protocol. `cargo run` is a CLI for it. |
| `app/src-tauri/` | The Tauri 2 shell: commands, setup, autostart, the MCP server, handing the Windows default back. |
| `app/src/` | The React UI. `App.tsx` holds the state, `views.tsx` the pages, `api.ts` the Tauri and mock backends. |
| `examples/` | Hardware probes and measurement tools (`latency.rs`, `soak.rs`, `wakes.rs`, `miclatency.rs`). |
| `tools/` | PowerShell for load and stall tests, and `readme-shots.mjs` for the README screenshots. |
| `docs/roadmap.md` | A dated log of what was built, what was measured and what is still unproven. Read it before trusting a number. |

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
cargo test                            # 28, the engine: EQ math, mixing, routing, headset protocol, mic
cd app && npm run check               # eqmath, agent protocol, tray menu, device order, ear test
cd app/src-tauri && cargo test --lib  # 5, the shell: token auth, elevation, default handback
cd app && npm run build               # tsc, which is the only type check the UI gets
```

CI (`.github/workflows/build.yml`) runs all four on every push to master and builds the NSIS installer. A release is still a manual `gh release`.

## Surfaces a change has to hit

A behaviour is usually reachable from more than one place. When you change one, say in the report which of these applied:

- The page in `app/src/views.tsx` and whatever state it needs in `App.tsx`.
- The tray menu (`app/src/tray.ts`) and the hotkeys, which act on the Game channel.
- The MCP agent (`app/src/agent.ts`, `app/src-tauri/src/agent.rs`) and its `get_state`.
- Saved settings in `app/src/store.ts`, including a migration when the shape changes.
- `docs/roadmap.md` for what was measured, and `README.md` when the user-visible behaviour or a published number changes.

A fork, `freeseries-linux` on branch `linux-port`, consumes the engine code and the settings shape. Shared files in `src/` now have a second reader; Windows-only paths are cfg-gated there.

## Finishing a change

1. The checks above pass, and you saw them pass.
2. Anything visible was seen in a screenshot, in every state it has. `tools/readme-shots.mjs` re-shoots the README set.
3. `docs/roadmap.md` has a dated entry for what was built and what is still unproven on hardware.
4. The docs that describe the behaviour say the new behaviour.
5. A measured number in the README matches the measurement it came from, and the roadmap says how it was measured.
