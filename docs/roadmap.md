# Roadmap

Wishlist from the first day of real use (2026-09-20), in the order I'd build it. Nothing here is started.

## 1. Outputs that follow you (built 2026-09-20, headset-off switch untested on hardware)

One feature, three symptoms:

- **No virtual-device picker.** freeseries only works with its own virtual endpoint, so find the FxSound device by name and hide that choice. Keep the picker as a fallback when no such device exists (VB-Cable users).
- **Per-device correction.** Each output remembers its own headphone correction. (Until 2026-09-20 it also held the sound preset; see "Where the sound lives" below.)
- **Auto-switch.** A priority list of outputs. Headset turns off -> audio moves to the monitor and its EQ; headset comes back -> audio moves back. The engine already notices a dead output (`Status::Reconnecting`); today it retries the same device forever instead of falling to the next one.

This is also the robustness story: a missing headset must never mean silent audio.

## 2. Setup wizard (built 2026-09-20, real install path untested)

`app/src-tauri/resources/setup.ps1` installs the vendored, Microsoft-signed fxvad package (one UAC prompt) and names the endpoint "freeseries". The app opens the wizard by itself when no virtual device exists, watches for the device becoming the Windows default, then hands over to Devices. Verified: the script on Windows PowerShell 5.1 (dry run and rename), the elevation command line (unit test), the whole flow against the preview's simulated fresh PC. **Not verified:** the elevated install from inside the app, because the only test machine already has the driver.

Found on the way: renaming an endpoint (`PKEY_Device_DeviceDesc`) needs **no** admin rights, so it never prompts. The "(FxSound Audio Enhancer)" suffix is the driver's interface name and stays.

Still open: a one-click "make it default" (needs the undocumented `IPolicyConfig` COM interface that EarTrumpet and SoundSwitch use; today the wizard deep-links to Sound settings and detects the result), and uninstall.

## 3. Editor and UI pass (first pass done 2026-09-20)

Done since: a live spectrum analyser behind the curve (`src/spectrum.rs`: a tap on the processed audio, an own radix-2 FFT run off the audio thread, 96 log bands; drawn on a canvas outside React). Its display range (-84 to -12 dBFS after a 4.5 dB/octave tilt) was tuned against synthetic data only and wants a look with real music.

The EQ editor needs love and the app reads as an open-source project. Do it as a proper design pass with the `impeccable` skill, not piecemeal.

**Done 2026-12-18: the Catalog Sleeve redesign** (picked by the user from prototypes in `.impeccable/mocks/proto/`; the system is in `DESIGN.md`). Matte black, hairlines, square corners, one hue per channel. The menus were reorganised the way Sonar does it: the sidebar is Mixer, then one page per channel (Game, Media, Chat) with its colour and current preset, then Mic, Devices, Plugins, and Settings at the bottom. The Presets page is gone: a channel's presets are a picker in its own toolbar (built in, yours, save, import, copy, Flat), and the Mixer's preset buttons open the same picker. The band editor is a table under the graph (type, frequency, gain, Q per band, preamp beside them) instead of chips and a vertical preamp fader. The analyser draws the last ~3 s as stacked hairlines. The Mic EQ now shows the outgoing voice's spectrum (`mic_spectrum`, already in the backend for the agent). Checked in the browser preview at 1040x700 (`.impeccable/review/build/`); the README screenshot still shows the old look.

The same day the strict look was softened ("The Sleeve, Softened" in `DESIGN.md`): 10 px panels, 6 px controls, sentence-case labels, rounded switches. The analyser's ~3 s of stacked history was dropped for one live line, which the user found tiring to look at.

**Done 2026-12-18: agent feedback.** An agent that tuned a headset with the user asked for six things:
- `preview_eq`, `get_preset`, and `save_preset` with bands: work out and store curves without touching the live sound.
- `get_state` shows spatial sound (Windows only says on or off, not Atmos or DTS) and what FreeSeries set on the headset. It can't read the headset's onboard EQ; the tool says so.
- `listen` takes a channel and a stage: per-channel taps before and after the channel's EQ (`ChannelDsp::tap`, both backends).
- Presets that follow the output: an optional rule per output and channel (`SavedOutput.presets`, `followOutput` in `store.ts`), set in the preset menu or with `set_device_preset`. Only a real change of output fires it; an unsaved edit is kept as "(before switching output)". The design from 2026-09-20 below stands: the sound still belongs to the channel.
- Blind A/B (`compare_presets`, `end_comparison`, and "Compare blind" in the preset menu). Loudness is pink noise through the curve, K-weighted (`loudnessDb` in `eqmath.ts`). The louder preset is turned down through the channel volume, so Loud mode, which skips negative preamps, still matches.
- Ear test (Devices, `ear_test`). `src/probe.rs` swaps the mix for noise bands before the output EQ, capped at -15 dBFS RMS. `eartest.ts` runs the staircase and compares with ISO 226:2003 at 60 phon. **Not heard on hardware yet**: the probe is unit-tested for level, gaps and fades, and the flow was clicked through in the browser preview only.

## Done 2026-09-20 (second batch)

- **Where the sound lives (changed 2026-09-20).** A sound preset belongs to a channel, a headphone correction to an output, and nothing else carries an EQ. Before, the output held a sound preset too and the Mixer let a channel name a second one: both ran in series, so a user with "PSense Game" on the channel and "PSense Media" on the output got two curves and two preamps, 10.6 dB down (found when the user reported low volume; every Windows endpoint volume measured 100% with `examples/volumes.rs`). Now the Equalizer and the Presets page work on one channel, picked with a Game / Chat / Media switch in the toolbar; the Mixer strip's picker sets the same curve and its thumbnail opens the editor on that channel. The engine is unchanged: channel presets travel in the plan (a plan with the same devices retunes the running session), the output preset is the correction alone. Saved settings migrate (`store.ts`, checked by `npm run check`): a channel's own pick wins, otherwise the main channel inherits what the first output played. The editor still draws the active output's correction as a dashed reference line, and headroom is worked out over correction plus sound. The analyser shows the whole mix, not the channel being edited. **Checked in the browser preview only.**
- **Starter sound presets** written for freeseries: Footsteps, Bass boost, Voice clarity, Late night, each with a preamp that cancels its loudest point.
- **Import / export** in Equalizer APO `ParametricEQ.txt` text: import from a file, copy the current sound to the clipboard.
- **Soft limiter** after the EQ (`eq::limit`): identity below -1 dBFS, bends towards full scale above it, no look-ahead so no latency.
- **Tray menu (2026-10-17).** Right-click the tray icon: Play on (every output, the one in use ticked), Game preset (every preset), EQ on, Mic on (when a cable and a mic are set), Audio processing, Quit. The UI owns the menu: `tray.ts` builds the list from the same state the pages show, `set_tray_menu` rebuilds the native menu whenever it changes, and a click comes back as a "tray" event with the item id, acted on through the same setters as a click in the window. Checked by `npm run check` (the list) and `cargo check`; **not yet clicked in the real app**.
- **Global hotkeys**: Ctrl+Shift+F9 / F10 previous / next Game preset (always the Game channel, whichever page is open; ignored during a blind test), Ctrl+Shift+F11 EQ on / off. Not Ctrl+Alt (that is AltGr on European layouts). A shortcut another app already owns is reported in Settings instead of failing the launch. **Untested in the real app**: the Rust side compiles, nothing has pressed the keys yet.

- **Agent access (built 2026-09-20).** An AI agent can tune the EQ with the user: an MCP endpoint (Streamable HTTP with plain JSON responses, spec 2025-11-25, no event stream) on 127.0.0.1:47630 (47631 in a dev build), off until switched on in Settings, which also hands out the `claude mcp add` command. `app/src-tauri/src/agent.rs` is only the HTTP edge, on std alone: loopback bind, a bearer token, foreign `Origin` or `Host` refused (a web page can reach 127.0.0.1; the MCP spec asks for exactly this), POST only. Every JSON-RPC message goes to the webview as an "agent-request" event and the answer comes back through `agent_reply`, because the state lives in the UI: the tools (`app/src/agent.ts`: get_state, listen, set_eq, use_preset, save_preset, search_headphones, use_headphone_correction) change it through the same setters as a click. set_eq validates and clamps like the editor, and without a preamp picks the one that puts the loudest point at 0 dB. A hand-tuned, unsaved curve is filed as "<name> (before agent)" before an agent replaces it (since 2026-12-19 every way of loading a preset does this, as "<name> (unsaved)"). Setup, routing and anything elevated are out of an agent's reach. Checked: the HTTP edge by a Rust test, the protocol and set_eq by `npm run check`, all tools against the whole app in the browser preview. **Run end to end 2026-09-21** with curl against the dev build: handshake, tool list and get_state come back with the user's real channels, 401 without the token, 403 with a web origin. Still unproven: `listen` while the window sits in the tray, where WebView2 slows timers to about one a second.

- **Upgrading without uninstalling (2026-09-21).** The installer never needed the old version removed: over an existing install it shows a page whose second option is "Do not uninstall", and it has the update mode Tauri's own updater uses. `npm run upgrade` (`app/scripts/upgrade.ps1`) builds and runs it with `/P /UPDATE /NS /R`: no pages, settings and shortcuts stay, the app restarts. Flags read out of the generated `installer.nsi`; **the script has not been run**. It closes every `freeseries-app.exe`, a dev build included. Version 0.3.0 from here on, so an upgrade is an upgrade and not a same-version reinstall. An in-app updater (`tauri-plugin-updater`) is the next step and waits on two things that are the owner's: a public place for releases (there is no git remote yet) and a signing key only they hold.

- **Headset modules (2026-09-21).** Per-headset hardware support is a table, one file per headset, community-maintained except the Arctis Nova Pro Wireless (the only one we own). Replaces `arctis.rs`. The ChatMix dial drives the Game / Media balance; battery and mic mute show on the output strip. Details, the protocol and how to add a headset: `docs/headsets.md`. Microphone processing research and the route to try first (VB-CABLE as the virtual mic, our own capture APO as the fallback): `docs/mic.md`. Later, on the same kind of seam: clip capture with one track per channel (the engine already has every channel separately).

- **The cushion follows the load (2026-11-02).** A week of log checks showed 5-10 audible dropouts a day while gaming, each one capture packet 10-30 ms late, more than the 12 ms cushion, and one 120 ms HDMI stall nothing reasonable covers. `Cushion` (wasapi.rs): a second in which playback ran dry deepens the cushion by 10 ms, up to 32 ms; every quiet minute takes 10 ms back off. `Feed::mix_into` now returns the dry count, and the feed builds the deeper cushion the way it rebuilds a used-up one. The cost is 10-20 ms of latency only while the PC is loaded. Tested with the rig; not yet run on the PC.
- **Devices page: monitors that change id, a headset that is off (2026-10-26).** The user's HDMI monitor came back from every restart as a new endpoint (five different ids for it in the log), so its saved entry went red and a second "Odyssey" sat under Add. `adoptRenamed` (devices.ts, checked by `npm run check`) moves a saved entry whose id is gone onto the listed device of the same name, correction kept, as long as that device isn't saved already. And the dot was green for the Arctis while the headset was off, because its base station keeps the endpoint listed; the engine already knew (it had moved to the monitor). The Devices page now gets the headset's model while it reports itself off and shows that output red, the same rule as the engine's `Presence`.
- **Devices page slimmed (2026-10-17).** The user: too much text, no way to see which outputs are there, the correction confusing. Each output row now carries a dot, green when Windows lists the device and red when it doesn't (the one playing glows and says so), and only the controls that act on it: Play here / Unpin, reorder, remove. The two long hints are one sentence each. The correction left the rows for its own section under the list, for the output in use (the one playing, else the one that would play): name, the correction or None, Remove, Find yours / Change opening the AutoEq search in place. The Mixer's output strip still opens that section. Checked in the browser preview with a playing, an online and an offline output.
- **Where the correction lives in the UI (2026-09-28).** The user picked an AutoEq correction on the Presets page and could not find it in the Mixer: two kinds of preset on one page, and the Mixer showed the correction as one small line on the output strip while every channel strip had a picker for its sound. Now a correction is chosen on the Devices page, on the output it belongs to (a "No correction" / name link on each output row opens the AutoEq search under the list, titled with the output); the Presets page holds sounds only and says where corrections live; the Mixer's output strip draws the correction curve the way channel strips draw their sound, with the name under it, and clicking it opens Devices on that output. Checked in the browser preview.

Still to do from the same list: switch the sound preset when a game launches (needs foreground-process watching and a rules UI), README / updater / code signing for a public release.

## 4. Sonar preset import

**Built 2026-12-30** from Sonar's own database, see "Coming from Sonar". Still open: a shared community-config link. It leads to a JSON file with the same content, on a server we have not asked. Such a preset can be opened in GG and then imported from there.

## 5. Game / Media / Chat channels, mic EQ

Measured 2026-09-20 with `examples/process_probe.rs` (child process plays tones, parent captures its process-tree loopback and the endpoint loopback at once):

- Windows' per-process loopback returns the app's **raw stream**: a stereo tone comes back bit-for-level (-20.0 dBFS, L only); of a 7.1 stream it returns the front pair only (back-left: silence). It is pre-mix and pre-spatial, so it can never carry the Atmos/DTS render.
- It is taken **after** the session volume: muting the app in the mixer silences the endpoint loopback *and* the per-process capture. So "mute it on the endpoint, capture it per process" doesn't work, and neither does subtracting captures from the mix (the spatial renderer doesn't pass stereo bit-exactly).

What that leaves, best first:

1. **A second instance of the same signed driver. VERIFIED 2026-09-20.** `setup.ps1 -AddInstance` (elevated) created `ROOT\MEDIA\0002` from the package already installed: status OK, its own endpoint, and `examples/probe.rs` shows the two loopbacks are fully independent (a tone played into one reads -20.0 dBFS on its own loopback and digital silence on the other, both ways). Endpoints are named per instance without admin rights: "freeseries", "freeseries Media", then "freeseries Chat" (Media came second from 2026-09-21: music next to a game matters to more people than voice chat does; the balance slider sits between the main channel and whichever is second). From the same day the name people read is spelled "FreeSeries": the endpoints ("FreeSeries", "FreeSeries Media", "FreeSeries Chat"), the product name and the UI copy; crate, exe, paths, the logon task and the MCP server key stay lowercase. `setup.ps1` renames an endpoint that carries one of our names in the old spelling, so an upgrade fixes itself (run on the user's PC: both endpoints renamed, a second run changes nothing, the live engine never noticed). The main endpoint stays plain "FreeSeries" rather than "FreeSeries Game": most people never add a channel, and it is the one to make the default. The extra endpoints can't be hidden from Windows: a disabled endpoint can't be played into, and that is how an app gets onto a channel. The Devices page says so instead, and shows whether FreeSeries is the Windows default. This is Sonar's own model with no new driver to sign.

   **Built 2026-09-20.** The engine captures every channel's device in one session, applies that channel's EQ and volume, sums them and runs the output's EQ and the limiter over the mix (`src/wasapi.rs`). Hardware check through the CLI (`freeseries run 0,1 2`): a tone into either device arrives at the output at -19.9 dBFS, a 24 s soak shows 0 dropouts and 0 phase jumps, latency 13-31 ms per run. The app has a Mixer page (Game/Chat balance, per-channel volume, mute and EQ) and an "Add the chat device" action that runs `setup.ps1 -AddInstance` behind one UAC prompt. **Untested in the real app**, and that action has only ever been run by hand.

   **Apps into channels, built 2026-09-20.** `src/routing.rs` drives the per-app output device of the Windows volume mixer through the undocumented `Windows.Media.Internal.AudioPolicyConfig` (layout and IIDs from EarTrumpet; same vtable on Windows 11 and on Windows 10 before 21H2, different IID). Measured with a test process: pinned to "freeseries Chat" its tone reads -20.0 dBFS there and silence on the main device, the pin survives a relaunch (Windows stores it per app), un-pinning sends it back to the default. Two limits found: an app can only be pinned once it has an audio session (`E_INVALIDARG` before that), and an app moves when it next opens a stream (real apps reopen at once; a stream that ignores the invalidation stays put). The Mixer page has a board: a lane per channel, drag an app across, all processes of the same executable move together, with a per-app select as the keyboard route.

   **Quitting hands apps back (2026-09-21).** Windows keeps an app pinned to a channel's device whether FreeSeries runs or not, so after Quit those apps stayed silent even once the user pointed Windows back at their headphones; the way out was to reopen, drag everything off Media and quit again. Now the tray's Quit un-pins every app that sits on one of our virtual devices (`routing::release`, tested with a fake; a user's own pin to a real device is left alone), and the UI remembers which channel an app belongs on (`assignments` in the saved settings, by app name) and pins it again whenever audio is running: at the next start, and for apps that open later (checked every 5 s; pins found from before this existed are taken over once). Checked in the browser preview and by the Rust test; **the real quit has not been run**. **The Windows default follows the engine (2026-09-21):** see "Handing the default back" below. Limits: only apps that are running at Quit can be released (Windows offers no way to list pins of apps that aren't), a crash or a kill releases nothing.

   **Console, built 2026-09-20.** The Mixer page is a mixing console: one strip per channel (EQ thumbnail and picker, its apps, fader, mute, name plate), an output strip, and a Game/Chat crossfader. The whole strip is the drop target. Live peak meters come from the engine (`Dsp::levels()`, per channel after EQ and volume, plus "out" for the mix after the limiter), polled 20 times a second and painted outside React. Apps show their real icon (`routing::icon_of`, `SHGetFileInfoW` to RGBA; checked by eye against Spotify, Discord and Chrome with `examples/icon_dump.rs`). **Checked in the browser preview only**: a real mouse drag, the meters and the icons have not been seen inside the Tauri window.

2. **Mixer-only channels** as the fallback: group apps into Game/Chat/Media and drive their Windows session volumes (`ISimpleAudioVolume`, what the Volume Mixer does). Works with Atmos/DTS and adds no latency, but no per-channel EQ.

Mic processing (noise suppression, mic EQ) needs a virtual *capture* device; fxvad's capture pin is disabled in its signed INF. Parked.

## Handing the default back (2026-09-21)

The one failure every voice of the council named: the engine goes away and the PC is silent, because Windows still plays into our virtual device. Now the Windows default follows the engine. While it plays, the default is ours; when it stops, quits, crashes or is killed, every role (Console, Multimedia, Communications) that pointed at one of our devices moves to the output the engine was playing on, and the roles we moved come back when the engine runs again, unless the user has pointed them elsewhere in the meantime.

- `src/default_output.rs`: reading the default is documented API; setting it is `IPolicyConfig::SetDefaultEndpoint` (undocumented, what the Sound control panel uses; GUIDs and vtable slot 13 from EarTrumpet's source). `hand_back` / `take_back` decide first and move second, because Windows 11 drags Multimedia along when Console moves (seen on hardware, pinned in the test).
- `app/src-tauri/src/handback.rs`: the policy with its state in `handback.json` (app data) behind a `Store` trait. A watcher thread follows `Engine::status()`; Quit hands back on its way out; and for a death without a say, the app starts a second copy of its own exe as `--watchdog <pid> <state file>`, which waits for the app's process to end and then hands back. It shares nothing with the app but the file.
- A development build does none of this: the default belongs to the installed app running next to it.
- Checked on this PC: the setter (FreeSeries -> headphones -> FreeSeries, all three roles, `cargo run -- default [device#]`), and the real watchdog process against a stand-in that was killed: the default moved to the headphones within the 5 s I waited, the watchdog exited, the state file recorded it. **Not yet run: the installed app doing it by itself** (Stop, Quit, End task, and the take-back at the next start); that needs the next install.
- The installer closes every `freeseries-app.exe` by name, which includes the watchdog (good: it would otherwise hold the exe open), so an upgrade does not hand back; the app restarts right after.

## Latency (measured 2026-09-20 with `examples/latency.rs`)

The tool plays quiet noise into the virtual device, records the loopback of that device and of the output, and cross-correlates them on WASAPI's own capture timestamps. Self-against-self reads 0.0 ms.

- 0.1.1 as installed, FxSound -> Arctis: **64 ms**. Most of that was backlog: audio that queued up while the streams started (capture runs first) and was never given back. It varied from start to start.
- With the queue trimming in `src/wasapi.rs` (drop whatever is always left over, keep an 8 ms cushion), FxSound -> monitor: **25-27 ms**, the same on every start. Not yet measured on the Arctis route.
- Asking cpal for one-period buffers changed nothing. ~25 ms is the floor of shared-mode WASAPI at its 10 ms period: one period to capture, one to render, plus the cushion.

Measured again 2026-09-21 on the real route, installed app, three runs each within 0.2 ms: main channel -> Arctis Nova Pro Wireless **30 ms**, Media channel -> Arctis **51 ms**. A dev engine of the current code to the monitor reads 20 ms (main) and 21 ms (Media), so the 20 ms the Media channel loses on the installed build is unexplained: re-measure after the next install before chasing it.

**What the "glitch" lines in the log really were (2026-09-21, second and final reading).**

Two readings of the same log lines were wrong before this one, and both are kept here as a warning. First "a glitch every three minutes from clock drift" (the intervals run from 12 s to 35 min). Then "the tray app's capture thread is starved by builds, 5 runs of 5": every one of those five "witness" results was the test tone of `tools/glitch-under-load.ps1` itself starting and stopping on the installed app's Media channel. The user's run against the new build showed it: one "media capture glitch" in the second the tone began.

The group "2x capture glitch, dropped 4 ms" then, a while later, "playback ran dry N times" is **a sound starting and a sound stopping** on a channel, nothing else. Loopback delivers nothing while an endpoint is silent; when a sound starts, WASAPI flags the first packets as discontinuities (logged as glitches), they arrive as a burst (extra delay), and when the sound ends the queue empties while the channel still counts as talking (logged as running dry). Two of those three were only noise in the log. One was real: about a second after **every** sound that starts from silence, the old code cut the burst's 4 ms out of the middle of it.

Fixed in `src/wasapi.rs` (`Feed::mix_into`, pulled out of the playback closure so it can be tested with a ramp signal and a fake clock):
- A channel waking from silence holds its first samples until the cushion is queued (twice it until 2026-10-02), so the sound starts without holes and nothing of it is lost.
- Built-up delay is never cut out any more. It is **eased out**: the channel plays 0.5 % fast (2 % for more than 10 ms of backlog), interpolating between samples, until the measured excess is gone, and lands exactly on a sample again so that normal playback stays a bit-exact copy. Test: `a_sound_that_starts_from_silence_is_never_cut` (red before: samples missing a second in).
- ~~A real capture stall costs one gap: the audio that arrives late is dropped where the silence already is.~~ **Reverted 2026-09-22.** On the Arctis route this ran in a loop: a late packet ran playback dry, the "late" audio was cut, the queue was back below what the jitter needed, the next packet ran dry again. Measured on the installed app with a 30 s tone: 502 cuts, 31 dry seconds, 1343 phase jumps; the user heard it as crackling all evening. The queue now deepens to whatever the jitter needs (that is what the once-a-second easing measures against) and nothing is ever cut; a stall is one gap. Tests: `jitter_is_absorbed_by_a_deeper_queue_never_by_cutting`, `a_capture_stall_is_one_gap_and_the_delay_eases_out`.
- Discontinuities while a channel wakes are not reported; running dry is only reported for a channel that is still talking when the second is over.
- Audio threads join the Windows "Pro Audio" class (`AvSetMmThreadCharacteristicsW`, no dependency). Measured in the installed app: its two audio threads at priority 24, everything else at 8 to 10. Standard practice; no glitch on this PC has been shown to need it.

Measured on hardware (dev engine, Media -> monitor, tone started and stopped three times): the log shows only "easing out N ms", and `examples/soak.rs` reads 0 level dropouts and 0 phase jumps. That tool was blind before: it played 1 kHz, and a cut of whole milliseconds is whole cycles of 1 kHz. It now plays 1130 Hz and flags a change in how fast the phase moves, so a steady slide (drift, easing) passes and a cut does not. It still skips the first second of a run, which is where the old build's 4 ms cut fell, so the old cut was shown by the log and the unit test, not by this tool.

**Verified in the installed app (build of 19:46, 2026-09-21):** three audio threads at priority 24; the user's run of `tools/glitch-under-load.ps1` (60 s of tone under a from-scratch build) left nothing in the log but "easing out 17 ms" and "7 ms" where the tone began: no glitch, no dry, no cut.

**Open: about 19 ms that belong to one channel and are not in our queue.** Installed build, settled 6 s before measuring, repeatable to 0.3 ms: Game -> Arctis 48 ms, Media -> Arctis 29 ms. In the morning's build it was the other way round (30 and 51). The engine reports no excess for either channel, so the time is spent outside `Feed`: not in cpal's capture loop (it drains every packet on each wake), and cpal's capture timestamps are no help (callback and capture time read identical). A dev engine on both channels -> monitor read 37 and 32 ms today against 20 and 21 in the morning, so there is session-to-session variation of the same size too. Likely in how much audio sits in the WASAPI endpoint buffers, which cpal gives no control over (it fills whatever render space is available). This is an argument for the backend below rather than something to chase through cpal.

**Low-latency spike, 2026-09-22 (`examples/lowlat.rs`).** Two findings.
1. `IAudioClient3` buys nothing here: every endpoint on this PC (fxvad, NVIDIA HDMI, Realtek, the Arctis over USB) reports min = default = max = 10 ms. The drivers don't offer smaller engine periods, and `InitializeSharedAudioStream` refuses the loopback flag anyway (`AUDCLNT_E_INVALID_STREAM_FLAG`), so loopback capture stays on the plain initialise.
2. **The 10 ms period is not where the latency is.** A bare passthrough on raw WASAPI (loopback capture, event-driven render, one thread, a queue capped at two periods, no EQ) measured **7.2 to 8.0 ms** added latency Media -> monitor, where the cpal engine reads 20 to 37 ms on the same route (and 29 / 48 ms to the Arctis). 25 s of tone through it: 0 dropouts, 0 phase jumps, 0 dropped frames, 0 dry frames once audio was flowing. The 12 to 40 ms the current engine spends are in how cpal fills the render buffer (whatever is free, and the 22 ms WASAPI buffer is mostly free) and in queues between its two threads.

So the backend is worth building and is simpler than planned: own WASAPI, no IAudioClient3, one render-event-paced thread per session that drains every channel's loopback and mixes straight into the render buffer, with `Feed`'s priming and easing kept (the spike had none and got away with it only because its cap of two periods just drops the excess). Target on the evidence: ~8 ms plus the cushion, the same on every channel, since one thread reads all channels at the same moment. Both endpoints must share the mix format (the spike requires it; the engine's ponytail note about resampling stands).

**Native backend, built 2026-09-22 (`src/native.rs`).** WASAPI direct, one thread per session woken by the render event: drains every channel's loopback, channel EQ and volume, mix, output EQ, limiter, render buffer. Same `Feed` (priming, easing) as the cpal backend, which stays in the tree (`FREESERIES_CPAL=1` in the CLI runs it); the app uses the native one. 19 engine tests unchanged. Measured, both channels -> monitor, settled: **main 9.4 ms** (cpal read 20-37 on this route), 25 s tone 0 dropouts 0 phase jumps, 0 dry. Wake jitter up to 3.4 ms against a 12 ms margin.

Two things found on the way, both outside the backend:
- The Media channel reads ~16-20 ms more than the main one on every backend, including the raw spike with no queue at all (device 0 -> monitor 1-11 ms, device 1 -> monitor 24 ms), while both channels hold the same 7-8 ms leftover in their queues. So it is the second fxvad instance's loopback (or its position stamps that `latency.rs` relies on), not the engine. Unverified beyond that; a microphone measurement would settle whether it is real delay or a stamp offset.
- Running `latency.rs` right before `soak.rs` leaves the virtual device's loopback slipping for a while: the tone tool alone, with no engine in the path, then shows phase jumps (4, 6, 17 in three runs; 0 in five runs without the preamble). Two afternoons of "the engine glitches" readings had that preamble. Proven by dumping the engine's input and output: the jumps were already in the input. Noted at the top of both tools.

**Measured in the installed app on the Arctis, 2026-09-23, and the numbers above are wrong.** The loopback-referenced tool flatters the HDMI route by about 25 ms (the output loopback's stamps sit at different points of the device path per device), which is where "9 ms" came from. `latency.rs` now has a `render` mode whose reference is the noise itself, stamped with the time cpal's playback clock says each buffer plays (`OutputCallbackInfo::timestamp().playback`); with a consistent reference the *difference* between routes is trustworthy even if the absolute stamps aren't. By that reference: noise straight into the monitor 26 ms, straight into the Arctis 41, straight into the FreeSeries virtual device 36 (fxvad's own path is 10 ms slower than a real device). Through FreeSeries: monitor 62-72 (native) and 62-64 (cpal), Arctis 67-81. The bare passthrough with no queue reads 59 to the monitor. So **FreeSeries adds about 35 ms on every route with either backend**, and about 25 of that is structural: a second pass through the audio engine at 10 ms periods plus the virtual device's own tap; the rest is the 8 ms cushion and the queue. The native backend gained nothing measurable. It stays because it is one thread with no cpal on the audio path, it logs the output buffer state per session, and its tone runs are clean on both routes; the render fill is capped at two periods (a no-op on the devices seen: they hold one period at wake). The 10 ms target in `docs/latency-target.md` is not reachable with shared-mode WASAPI at 10 ms periods; the honest claim is "about 35 ms, the same as the cost of a second shared-mode pass, and below the headset's own radio link".

**Exclusive-mode output, tried 2026-09-23: it removes about 31 ms.** `examples/lowlat.rs run <from> <to> x` opens the output in exclusive mode at the driver's minimum period (the HDMI monitor: 3.33 ms, 16-bit PCM; float is refused in exclusive mode) and self-times every write: the capture stamp of the frame against the render clock's play position for it, the same sum in both modes. Shared: 13.9 ms. Exclusive: -17.2 ms (the fxvad loopback stamp marks its own render position, later than the mix, so absolute values are off; the 31 ms difference is what counts). Nothing dropped, nothing dry, tone into it clean. An external check is impossible: an exclusive stream makes the endpoint refuse every other client, loopback recorders included, so only a microphone or a cable loop can confirm it. What exclusive costs: nothing else can play to that endpoint while FreeSeries runs (by design everything plays into FreeSeries; on Stop and Quit the handback frees it), Windows' own volume, meter and loopback for that endpoint stop working (volume keys keep working: they act on the FreeSeries device, which is the default, before our loopback), and a device whose driver refuses exclusive mode needs the shared path as fallback. Whether to ship it is the owner's call.

What would move it otherwise: `IAudioClient3` small periods (none of the drivers here offer them), or an APO instead of a loopback pass (docs/mic.md lists why an APO is the wrong shape for us). A microphone measurement is still the number for the site.

**Earlier plan, superseded by the above:** our own WASAPI backend on `IAudioClient3`, which lets shared-mode streams run at the driver's minimum period (often ~3 ms) instead of 10 ms. `AudioBackend` is already the seam for it. Target: ~10 ms. Whether fxvad and the user's outputs support small periods is unverified.

## Observed, not yet acted on

- **Glitches under heavy CPU load.** The installed app logged three capture glitches at 12:59 on 2026-09-20 while a Rust build was saturating the CPU, and none in the quiet 75 minutes before. The capture and playback callbacks share a mutex'd queue and run at whatever priority cpal gives them. If this shows up while gaming, the fix is the lock-free ring buffer already flagged in `src/wasapi.rs`, plus checking the audio threads register with MMCSS ("Pro Audio").

## "Weird broken sound" while playing (2026-10-02)

Read from ten days of the installed app's log (build of 2026-09-22 18:10, native backend) and from the PC.

**A click every few minutes: the cushion was smaller than one packet.** The log is a steady trickle of `playback ran dry 1 times`, alone or next to `capture glitch`, in clusters seconds apart and then quiet for minutes. A per-wake trace of a dev engine shows why. Loopback hands audio over in whole 10 ms packets, and the virtual device's clock slides against the output's, so the moment a packet lands drifts across the moment we wake. At that crossing a wake finds no new packet (and one nearby finds two). With 8 ms in hand and 10 ms needed, that wake is a 2 ms hole. Worse, nothing ever put the cushion back: after one dry moment the trace shows the queue running with 2 ms left over, for good, so the next crossing is an 8 ms hole. `examples/wakes.rs` ran next to the installed app for 15 minutes: 90 001 wakes on the Arctis and on the monitor, none later than 15 ms, while the app logged dry moments. So it is not late wakes, not USB, not thread starvation.

Fixed in `Feed`:
- `CUSHION_MS` 8 -> 12: one whole period plus 2 ms. Costs 4 ms of delay.
- A cushion that got used up is eased back in by playing 0.5 % slower (the same reader that eases delay out, with the sign turned). Logged as `N ms of cushion left: easing it back in`: in the next build's log that line should stand where `ran dry 1 times` stood.
- A channel waking from silence starts at the cushion, no longer at twice it: the same three packets as before, so sounds start no later.
- Test: `a_wake_without_a_packet_is_not_a_gap_and_the_cushion_is_rebuilt`.

**Capture glitches: the default loopback buffer holds two packets.** 1056 frames, 22 ms, on every endpoint (`examples/spatial.rs` prints it). Three packets are waiting whenever a wake comes a little late at a crossing, and the third is lost. The native backend now asks for 200 ms (honoured: the log line says `room for 200 ms of capture`); room is not delay. `tools/stall.ps1` freezes a dev engine for 60 and 30 ms: before, `capture glitch`; after, no glitch and no dry moment, only the new `the output woke the engine late 1 times ... worst 62 ms` line. The glitch line now says how many frames were lost and how late the wake was, so the next log can tell our lateness from Windows' own engine hiccuping.

**The big bursts were the PC.** 2026-10-01 11:40 (64 + 70 glitches in five seconds) is the minute the machine hung and was reset: Kernel-Power 41, the xHCI incident already in the pc-optimizer notes. Two more unclean shutdowns: 09-24 19:46 and 09-25 17:19.

**`audio session died: main capture: 0x88890004`** four times (three within two minutes on 10-01 21:38): the FreeSeries endpoint was reconfigured under us (format or spatial setting changed). The engine reopens within the same second. Nothing in the Windows logs says who did it. Not chased.

**"Sound feels weird": spatial sound is on twice whenever audio plays on the monitor.** `ISpatialAudioClient::GetMaxDynamicObjectCount` is 0 with spatial sound off and 128 with any format on; the format itself is in the endpoint's `{8a845654-d6c3-4cd7-b4eb-243d4bd99032},2` property. On this PC: FreeSeries = Dolby Atmos for Headphones (not DTS), FreeSeries Media = off, Arctis = off, **Odyssey monitor = DTS Headphone:X, Realtek speakers = Dolby Atmos for Speakers**. The engine falls back to the monitor whenever the headset is off (it was on the monitor all evening from 22:20), and there Atmos-for-headphones output goes through DTS Headphone:X again. `DeviceInfo.spatial` now carries this and the Devices page warns when the FreeSeries device and a chosen output both have it on. Type-checked, not looked at in a browser (the Chrome tools would not attach).

**The tone tool lies while the PC is in use.** `soak` measures everything on the output it listens to. Tonight the installed app was itself on the monitor, so every Media -> monitor run measured two engines' copies of the tone beating against each other (levels from -25 to -29 dBFS, hundreds of "dropouts"). And with music on the Media channel the tone dips in the music's rhythm with no engine in the path at all (`soak 1 1`). Before a run: read the installed app's last `engine Running` line and render the dev engine somewhere else; trust the engine's own log over the tone when the channel carries live audio. Clean runs tonight, Media -> Arctis endpoint: 30 s, 0 dropouts, 0 phase jumps.

Not done: the installed app still runs the old build. `npm run upgrade` puts this in.

## Microphone (2026-10-11 to 2026-10-13)

Route A built: real mic -> RNNoise -> VB-CABLE's input; apps pick CABLE Output. CLI (`mics`, `mic`),
`examples/miclatency.rs`, Tauri commands and a Mic page. Numbers, the cable's registry surprise and
what is left to trim: `docs/mic.md`, "Step 2 results".

## UI council (2026-12-19)

Three rounds, Claude Opus and GPT Sol, looks / usability out of 10. Opus: 7 / 6, 8 / 7, 8 / 7.5 ("not yet", until the two preset faults below were fixed; they are, with checks, but no fourth round was run). Sol: 7.5 / 6, 8 / 7, 8.5 / 8 ("ship"). Both said to stop restyling.

- **Unsaved curves are kept** under a free name whenever something loads over them, an output's rule included (it used to overwrite the previous backup). An agent's curve is kept when a person loads over it, not when the agent retunes it. Imports go straight into Yours.
- **A preset can't take a built-in's name** (UI and agent): lookups by name found the built-in. Presets stored that way before are renamed on load ("Footsteps 2").
- Flat is in the tray and the hotkey cycle. A blind test on a muted channel says so. EQ and level are marked as applying to all channels.
- Left alone: a label on the analyser line, wider pages at 1600 px, a stronger scrollbar.

## Microphone list (2026-12-19)

The Mic page has the same ordered list as the outputs (`DeviceOrder` in views.tsx, one component for both): order of preference, pin with "Use this", switch automatically or stay on the first. `pickMic` (devices.ts, checked) decides; the Rust mic path is unchanged and still gets one route. A headset that is switched off is skipped although Windows still lists its mic. The mic list is asked for again every 5 s while the preferred one is not in use. The rail names the mic in use, because a fallback goes live by itself; the tray has "Talk into" once there are two. Noise removal, volume and the mic EQ are shared by all mics, except that NVIDIA Broadcast always gets no noise removal. Settings with a single mic migrate.

## What the window costs in the tray (2026-12-21)

Looked at the UI because the app reads as heavy. Two separate questions, and only one of them had an answer worth having.

**Memory: nothing to fix in the UI.** (Corrected the same day: these are working sets, which count shared pages once per process, taken with the window hidden. With the window open, a production UI and nothing playing, the tree holds about 80 MB of private memory, of which the renderer is 16.) The whole app tree is about 184 MB: renderer 62, the WebView2 browser process 36, GPU 37, network and storage services 17, the Rust side 26. The UI's own share is tiny. Measured over CDP against a production build: 2 MB of JS heap, 162 DOM nodes, 160 listeners. Driving every page 360 times moved the heap to 3.2 MB and left nodes and listeners exactly where they started, so there is no leak and nothing to trim. Sampling the installed app every 5 s for 200 s gave a flat line. `--enable-low-end-device-mode` in `additionalBrowserArgs` was tried and changed nothing (renderer 102.7 MB against 102-105 MB on the dev build), so it was reverted. The rest is WebView2's floor. `--disable-gpu` would drop a 37 MB process but software-renders the analyser canvas; untested, and not obviously worth it.

**CPU: a real waste, now fixed.** `window.hide()` hides the Win32 window and leaves the WebView2 controller marked visible, so animation frames kept firing and the GPU process kept compositing a window nobody could see. Measured on the installed app sitting in the tray: renderer 8.8% of a core, GPU 5.6%. `hide_main` now hides the webview as well (`controller.SetIsVisible(false)` by way of Tauri's `Webview::hide`). Dev build, Mixer page: 12.0% of a core shown, 1.4% hidden, with the GPU process at exactly 0.00%. The comments in `views.tsx` and `EqGraph.tsx` claiming the loops stop by themselves in the tray were wrong before this and are right now.

A boot launch (`--minimized`) never hid the webview at all, so it painted for the life of the app. Setup now hides it on that path too: measured 1.2% of a core for a launch whose window was never opened. Scripts keep running while the webview is hidden, which matters because the tray menu, the hotkeys, the headset events and the MCP agent all reach the UI by `emit` and the UI acts on them. That rules out `ICoreWebView2_3::TrySuspend`, which would free most of the renderer's 62 MB but freezes JS: the app would stop answering the tray and the agent, which is most of what it does while in the tray.

Checked by screenshot that the window paints after hide then show, and on its first show after a boot launch. Not tried on hardware: whether a minimize (rather than a close) deserves the same treatment; it still paints while minimized.

## What the open window costs (2026-12-21)

Profiled the running app over CDP (a `--remote-debugging-port` in `additionalBrowserArgs`, added for the measurement and reverted). Over 12 s, dev build, nothing playing:

| | before | after |
|---|---|---|
| Mixer, script | 261 ms | 6 ms |
| Mixer, whole task time | 530 ms (4.4% of a core) | 63 ms (0.5%) |
| Channel page, script | 354 ms | 31 ms |
| Channel page, whole task time | 685 ms (5.7%) | 261 ms (2.2%) |

Layout and style recalculation were already zero on both pages and stayed there: the meters paint through `clip-path` on their own elements and the analyser owns a canvas, so neither goes near React. The cost was elsewhere.

**React re-rendered the whole app once a second for a value that never changed.** `engine.snapshot()` comes back over IPC, so `s.status` is a fresh object every call even when it says `{"state":"stopped"}` both times; `setStatus` saw a new reference and reconciled the tree. Confirmed from the page: two `invoke('snapshot')` calls in a row are equal by value and different by identity. `unchanged` in `api.ts` keeps the old object when the new one stringifies the same, and guards the status poll, the mic snapshot poll, the device and mic lists, and the Mixer's app list. On the dev profile this was about 90 ms of the Mixer's 261 and 126 ms of the channel page's 354; the dev build of React is heavier than the production one, so the real share is smaller.

**Two loops ran with nothing to show.** The Mixer's meters asked for levels 20 times a second whether or not the engine was running, and the analyser asked for a spectrum 30 times a second the same way. Both now stop when nothing is playing: the meters fall back to the empty bar the stylesheet gives them, and `spectrum()` answers null without an IPC call, which the graph already draws as a clear.

Checked against the mock backend in a production build, with audio running: the meter bars get a `clip-path` that changes between samples, and the analyser canvas draws (80841 lit pixels of 774x506). Not measured: the open window with audio actually playing, because the dev engine would have to take an output the installed app is using. The meter and spectrum polls are legitimate work in that state; what stays removed is the re-render.

Left alone: the analyser's animation frame still turns at 30 Hz while stopped, clearing an already clear canvas, at 14 ms per 12 s.

## Hidden timers (2026-12-21)

Hiding the webview in the tray had a side effect the first check missed, because it only watched for a few seconds. Chromium slows the timers of a hidden page to one a minute. Measured in a debug build with the production UI, hidden for eight minutes: a 5 s timer fired every 5 s for under a minute, then every 60 s. Placing newly started apps on their channel, the search for a lost output or mic, and the status poll behind the tray menu all run on such timers. Never released: the installed app predates it.

`IntensiveWakeUpThrottling` is now disabled in `additionalBrowserArgs` (both Tauri configs). Same run, side by side: every gap stayed at 5 s. The args replace wry's defaults, so they repeat them; check them against wry when Tauri is upgraded.

Also fixed: the Mic page kept asking for a spectrum after the mic was switched off, because its status is not polled then and stayed at running.

## Apps that ignore their channel (2026-12-21)

Discord sat in the Media strip while its sound moved the Game meter. The meters were right. `examples/sessions.rs` lists every app's audio sessions per device with their peaks: Discord was pinned to Media and playing on Game, because its own output setting named the Game device. An app that opens a device by itself is out of reach of Windows' per-app pin.

- The Mixer now says so under the app (`AudioApp.playing`, `straysInto` in devices.ts, checked). Only our own channels count: a recorder on real speakers looks the same to Windows as an app playing into them. Seen in the dev app against the live Discord case.
- The pin covers the communications role as well. Discord's "Default" output asks for that one, and it used to escape: tested with a silent process, before the change it stayed on the Windows communications device, after it moved with the pin. Apps already assigned get the third role once per process.
- The rule for the user: leave an app's output on Default and route it here. That only works if the Windows device for calls is a sane one. VB-CABLE had taken it on the test PC, so Default led to the mic cable and picking "FreeSeries" by name was the way out. When the engine starts and that device is the cable, `calls_off_cable` points it at the normal Windows output; any other device is the user's choice and stays.
- Not tried on hardware: Discord itself on Default with all of this, and whether it moves mid-call when dragged to another channel. Needs the installed build, a dev build leaves the Windows defaults alone.

## Panel (2026-12-21)

Four simulated people used the UI on the mock backend and read a draft landing page: a first-timer, a happy Sonar user, a Razer owner on calls all day, a headphone hobbyist. None would switch today. Three of the four stopped at the same place: there is no installer.

Fixed, each reproduced first and seen in a screenshot after:

- With automatic switching off and a device pinned, the Mic and Devices pages still said "Only the first one is used". They now name the one in use (journey `mic-pinned`).
- "EQ on / EQ off" wrapped and clipped once a preset was edited. "Waiting for Windows..." stuck out of the Mixer column.
- The mock never added the Chat device, so three channels could not be previewed (journey `chat`). The README shots now show Chat.
- Said in the app now: Stop and Quit give Windows its output back, arrow keys move an EQ point, the agent can measure the mic, FreeSeries Mic is the one to pick in Teams too.
- "Sonar makes you switch Atmos off" was too strong: it is documented for Sonar's own spatial audio only. README and architecture.md corrected.

Open:

- No release build. This is what stops people first.
- Import is folded at the bottom of the preset menu, there is no paste, and Tab in the band table goes across bands, not down one.
- "Waiting for Windows..." ending without a new channel shows nothing if the driver reports success but no device appears. Only seen on the old mock.

## Balance choice, and Chat without Media (2026-12-21)

A second panel (first-timer, Sonar user, keyboard user) got stuck on Chat being offered only after Media, and again on the balance ignoring Chat.

- The balance has a choice, Media or Chat, beside the Mixer's slider and on the headset's plugin page: one setting (`balanceWith`), so the slider, the ChatMix dial and the headset's display always agree. The default is Chat. With only one of the two channels, that one is used. The channel on neither side keeps its own volume.
- Media and Chat are both offered from the start and either can come first. `setup.ps1 -Channel Chat` hands the new device that name; only "media" and "chat" get through to the elevated script (tested).
- Devices said "Takes over when audio starts" on a PC where it doesn't: Start only takes the Windows default back if FreeSeries had it before. It now says "Not in use while audio is stopped", and setup says you choose the default once.
- Checked on the mock (journeys `chat-first`, `balance-with`) and with a dry run of the script. Not tried on hardware: a real Chat install, and the dial against Chat.

Open from that panel: the EQ has no undo, and headset settings are hard to find under Plugins.

## Panel of the whole app (2026-12-22)

Five simulated people on the mock backend: a first-timer who set it up from zero, a Sonar user rebuilding their setup, someone on calls all day, a keyboard-only user in the smallest window, an EQ hobbyist trying to lose work. Two would keep it installed (the first-timer, the Sonar user), none would drop what they use today.

Fixed, each with a journey or a check that failed or was seen failing first:

- Work could be lost. Saving under a name already in use replaced that preset without a word, and deleting one was final. Both now say so and offer Undo; a deleted preset takes its device rules along, and Undo brings them back. An edited preset of your own has "Save changes to".
- The EQ, the mic's EQ included, has Undo: a button and Ctrl+Z, per channel, up to 100 steps, gone when the app closes. A drag is one step (`pushUndo`).
- An output taken off the list keeps its correction, rules and ear test (`removed` in the settings) and gets them back when it is added again.
- "Stopped" was the only status while the mic was live. The sidebar now shows the mic on its own, and says "Playback stopped" for the other. The Mic page says what apps hear while it is off, marks where normal speech should peak (-18 to -6 dBFS, a rule of thumb, not measured here), and "Hear yourself" needs an output.
- Every measurement of a headphone model said "In use". The one picked is remembered by its path; corrections picked before today show none as in use until picked again.
- A muted channel says so in the sidebar and on its page.
- Typed values: "1.2k" and "2.5 kHz" work, Escape puts the old value back. The balance slider no longer sticks in the middle with the arrow keys.
- Keyboard: the focus follows an app moved between channels and stays put after adding a device, deleting a preset, starting or ending a blind test. It is visible on app rows and number fields.
- Settings says how to remove everything. The audio device is under Device Manager, not under Apps as the uninstaller's comment had it.

Not a bug: "dropping an app on a channel's fader does nothing". The driver let go within a frame of arriving; held for 0.3 s the whole column takes it.

Open: no rename or paste for presets; Tab goes across the bands, not down one; the log is written for developers.

## Presets in the Mixer, an EQ per game (2026-12-23)

- The Mixer's preset button opens the preset menu where it is, and you stay in the Mixer.
- A preset can be tied to an app (`appPresets` in the settings, "When an app opens" in the preset menu, `set_app_preset` for an agent). Opening the app loads it into the app's channel. Closing the app brings back the sound from before, unless another preset was picked meanwhile. Tuning done during the game is kept as a preset.
- The sound to go back to is saved (`held`), so a game closed while FreeSeries is off still gives its channel back at the next start of audio.
- Several such apps on one channel: the one opened last wins. An output with a preset of its own that starts playing during a game doesn't replace the game's; its preset is there when the game closes.
- "Open" means the app has an audio session, looked at every 5 s while audio runs. One missed look is forgiven, so closing shows after 5 to 10 s. A game loads its preset when it first opens its audio, not when its process starts.

Checked: the rules in `eqmath.check.ts`, both flows as journeys on the mock backend at 1040x700 and 860x600. Unproven: a real game. In particular whether some games drop their audio session for more than 5 s while running (loading, alt-tab), which would take the preset away and load it again.

## Spatial sound from FreeSeries (2026-12-27)

`Windows.Media.Audio.SpatialAudioDeviceConfiguration` reads and sets a device's format. Microsoft's page says only the app that owns a format may set it. Measured here (Windows 11 build 26300, unelevated, unpackaged): FreeSeries Media went off, Windows Sonic, Atmos for Headphones, DTS Headphone:X and off again, each `Succeeded` in 60 to 250 ms and read back as set. Reading a device takes 5 to 8 ms (`examples/spatial_switch.rs`).

- `src/spatial.rs`, a menu per channel in the Mixer, "Game spatial sound" in the tray, `set_spatial_sound` and per-channel formats in `get_state` for an agent. The format is Windows' setting and isn't stored; it is read again every 5 s, every 30 s while the window is closed.
- An app's rule can carry a format beside or instead of a preset (`appSpatial`, `heldSpatial`), with the same rules for going back.
- Devices turns it off on an output that adds it to a channel's, instead of sending people to Windows' settings.
- Fixed with it: switching restarts the channel's device, the running session dies (0x88890004) and the first reopen fails for a moment. The engine took that for a broken headset and moved to the monitor for a second. It now tries the output it was on ten times, 100 ms apart, before the next one gets the audio.

Checked: the rules, the tray and the agent in `eqmath.check.ts`, the reopening in `engine.rs`, the pages as journeys at 1040x700 and 860x600. Unproven: whether a running game picks up a new format without a restart.

After the upgrade, from the installed app's log (2026-12-27, 02:36 to 02:40): seven switches made in the Mixer or in Windows. Each time the session died and was back on the same output within the same second, so the engine's fix holds. The same log shows Windows refusing two formats it calls supported on a FreeSeries device: Atmos for speakers with `NotSupportedOnAudioEndpoint`, DTS:X Ultra as not licensed. Windows' documentation lists both as "Built-in Speakers". A channel now offers only the formats for headphones: Windows Sonic, Atmos Headphones, DTS Headphone:X.

The Mixer fills a big window (it stopped at 250px a strip and 760px of height). Journey `mixer-big`, seen failing on the old styles; looked at in 1280x1000, 1500x900, 1720x760, 1920x1040 and 2549x1386.

## Evening out, Chat noise, backup, the tray panel (2026-12-27)

**Bugs fixed**
- The limiter was skipped with the EQ off, so two loud channels clipped in the mix. It always runs now: at full scale with the EQ off, -1 dBFS with it on (`src/strip.rs`, one chain for both backends).
- Settings that couldn't be read were overwritten by the next save. They are kept, the app says so and can write them to a file.
- An Equalizer APO file lost its unknown filters (HP, NO...) without a word. The preset menu names them. Widths in octaves (`BW Oct`) are read.
- The wheel over a point on the graph also scrolled the page. Journey `wheel-width`, seen failing on the old code.
- Windows can give a device its factory name back, which turned Media into a stranger. Device ids are remembered while the names are right, and a device that lost its name gets it back. Only devices we know by id are renamed. **The renaming itself was only run dry.**
- Also: the loudest point of a curve missed narrow bands (`peakDb`).

**Even out loudness** (`src/level.rs`), per channel and for the mic. One amount: pivot -18 dBFS, up to 10 dB of lift, none for near silence, attack 5 ms, release 200 ms. At full, -3 dBFS comes out at -13.1 and -35 dBFS at -25.0. Bit-exact when off. The constants were chosen by numbers; **nobody has listened to it yet**.

**Remove noise on Chat** (`src/voice.rs`, `CallCleaner`), RNNoise on what the others say. Only at 48 kHz, and it delays Chat by 10 to 20 ms while on. **Not heard on a real call yet.**

Cost per 10 ms of one stereo channel, release build: 8 us with both off, 18 us evening out, 106 us noise removal (worst 518), 128 us both.

**Backup** (`app/src/backup.ts`). A file with everything but this PC's own: the agent's token, the picked virtual device, what is running. A file is checked field by field and taken over whole or not at all. Undo is there until you leave Settings. A channel on a game's preset is saved with the sound it goes back to.

**The tray panel** (`flyout.rs`, `Flyout.tsx`). A left click opens it; the app is a double click or the button in it. It holds no state: the main window pushes what to show and gets clicks back as tray ids. Seen in the dev build with made-up state: 130 ms to the first open, about 20 ms after, closing on a click elsewhere, painted on screen. Two bugs only that run could show: a hidden webview gets no resize events, and a window being made reports that it lost the focus. Unproven: a real click on the icon, icons in the overflow menu, a second screen with another scale.

Surfaces: pages, tray panel, agent (`set_channel_cleanup`, `set_mic` even_out, `get_state`, `get_mic`), settings. The tray menu and the hotkeys didn't get the two amounts.

**Shortcuts you choose** (Settings, `shortcuts.ts`). Click the keys, press new ones; Esc keeps the old, the x leaves an action without any. A shortcut is taken from every app, so combinations that type, copy or close a window are refused with the reason. Ours are let go while recording, or Windows would keep them from the page. Checked: the rules, that Windows' parser takes every key offered, and the flow as journey `shortcuts`. **Not pressed in the real app.**

**A shorter preset menu.** One's own presets come first. App rules, the device's preset, comparing and importing are folded, one open at a time, and a closed fold says what is set in it. "Hide" takes the built-in presets out of the menu and its lists, the tray menu and the next / previous shortcuts (`offered` in `store.ts`). The one in use stays listed; rules and the agent still find them all by name. Shown by default. Without them the menu fits 860x600; with them it fits the channel page at 1040x700 but still scrolls a little in the Mixer. Journey `preset-hide`.

**Install, updates and a round of engine fixes (2026-12-27, for 0.4.0).** People find the repository on GitHub, and there was nothing to download.

- Setup is two steps: install the device, choose what you listen on. Start then points Windows at FreeSeries itself. Installing a device no longer lets Windows move its default onto it, and FxSound's own device is left alone.
- Updates: `tauri-plugin-updater`, signed, from the latest GitHub release. One look a day, installed only on a click. `tools/fresh-pc` tries it all in CI on a fresh Windows (see AGENTS.md, Releasing).
- Quit, sign-out, shutdown, an update and uninstalling hand the Windows default back before the app ends.
- Engine: EQ changes crossfade over 10 ms; volume and mute ramp; a channel at another sample rate is converted instead of dropped; mono and 5.1/7.1 outputs get the right channels; a leak in every device listing is closed; a lost device is noticed when its events just stop; denormals and NaN can't stay in a filter.
- An output that Windows lists but won't open is named in the rail, on Devices, in the tray and in one notification, and is tried less and less often (2 s to 30 s) while another plays. It used to be dropped without a word: on this PC the Arctis answered 0x887C003A after a resume from sleep until it was replugged. A mic that won't open hands over to the next in the list and is taken back when it opens.
- A preset tied to an output is taken off again on an output without a rule (`outputHeld` in `store.ts`, saved, left out of the backup). The monitor's curve used to stay on the headphones, which sounded thin.
- Mic: a microphone on an interface's second input is found, and "hear yourself" comes back after its output was gone.
- Ear test: its noise bands were up to 2.3 dB too quiet in the treble. **Results saved before 0.4.0 carry that error; the test has to be done again.**
- Setup no longer switches System Restore on where it was off.

**Proven on a clean Windows Server 2025 in CI,** with a virtual cable for speakers: install, setup, the driver, an update that keeps the output and plays again, a crash and an uninstall that hand the default back. It found that setup failed when the app was started from a PowerShell 7 window.

**0.4.1, the same day.** The installer offered to uninstall the old version first, preselected, and that switched Start with Windows off. The user met it; the CI test had installed silently. The page is gone, and the test now clicks through the installer over a playing old version.

**The landing page, the same day.** `site/`, not deployed yet. The EQ at the top is the app's Footsteps preset on a made-up sound (noise bursts over a rumble), played through the browser's own filters. Measured offline: the preset takes the rumble (under 300 Hz) down 3 dB and brings the steps (over 1.5 kHz) up 3 dB. Seen at 390, 1024, 1440 and 2560 px in Chrome; dragging, arrow keys, play and stop were driven there. Unproven: how the sound comes across to a person, Firefox and Safari, touch on a real phone, and the "Send this to your PC" button phones get instead of the download. The headline came out of a panel of four simulated visitors on six versions: the Atmos line lost to everyone but the EQ tinkerer, and the unsigned installer was the most common reason not to install.

The size comparison on it, measured 2026-12-27: `SteelSeriesGG126.0.0Setup.exe` is 441,734,040 bytes and `FreeSeries-setup.exe` 0.4.1 is 3,057,247; on this PC GG 119 takes 1,239 MB in Program Files and FreeSeries 9 MB (WebView2, which Windows 11 brings, is not counted). **Not claimed: that FreeSeries uses less memory or CPU than Sonar.** GG was not running, so nothing was compared. `tools/compare-load.ps1` measures both; FreeSeries alone was at 13 % of one core and 489 MB private over 50 s on this PC, web view included, window state not recorded.

**Not proven on hardware:** handing back at sign-out and shutdown, FxSound beside us, mixed sample rates, 5.1 and mono outputs, a second-input mic, the crossfades by ear, the mic falling over to the next one with a real stuck headset. Known and left: the audio thread still writes to the log when something glitches.

## Performance pass (2026-12-27)

A swarm went through the engine, the shell and the UI for delay, load, memory and bugs. The plan is in `docs/perf-swarm.md`, the findings and how each was measured in `docs/qa/2026-12-27-*.md`. Somebody had promised 10x. Nothing got ten times better as a whole; silence did, and most of the rest is a third to a half.

**Measured offline or on the mock backend:**

| | before | after | how |
|---|---|---|---|
| Noise removal on a silent mic, per 10 ms | 424 µs | 30 µs | `examples/dspbench.rs` |
| The same on a silent call | 843 µs | 53 µs | |
| 10-band EQ on a silent channel | 9 µs | 0.5 µs | |
| Playback delay, calm | 46.9 ms | 34.8 ms | simulation, `examples/feedsim.rs`, 1.6 h a row |
| Playback delay, 180 late wakes a minute (holes) | 82.6 ms (17,760) | 59.9 ms (120) | simulation |
| Playback delay, 44.1 kHz output | 50.7 ms | 38.0 ms | simulation |
| Mixer, playing: renderer | 8.5 % of a core | 3.6 % | headless Chrome, mock backend |
| Channel page, stopped: renderer | 5 % | about 0 | |
| Minimised window | keeps painting | 0.6 % | the real shell with a bare page |
| Settings saved during a drag | 81 to 119 a second | 4 | |

**Playback has one lead of 22 ms over the output instead of two margins of 32.** An output that refuses a 60 ms buffer keeps the old margins. **One case got worse:** at 6 wakes a minute that come 10 to 16 ms late, 24 clicks in 1.6 simulated hours where there were none. Later wakes click less than before (78 against 108). That is the price of the 12 ms. The README's "about 35 ms" is from 2026-09-23, before the cushion went from 8 to 12 ms, and stays until `latency.rs render` has run on the real outputs again.

**Bugs found on the way and fixed:** a NaN reaching the noise removal was undefined behaviour in the FFT library; one failed device listing ended a healthy session; a switched-off headset counted as on; the Windows default could stay on the wrong device after one refused try; clicks when switching the mic's noise removal and thumps between presets; an AutoEq download that came in late wiped an output added meanwhile. One sample far beyond full scale (1e36) broke the noise removal for good. An output that dies every few seconds never gave way to the next one; now it does after ten tries, and it is named like one that won't open. A missing VB-CABLE was called an unplugged microphone. Outputs that come and go are noticed from Windows' own events (`src/watch.rs`).

**QA by three fresh workers** (`docs/qa/2026-12-27-qa-*.md`) found one regression of ours, a tick every 7 minutes on 44.1 kHz devices, fixed before it was released; the rest was older. Left from their lists: the hand-back retry can overrule a calls device picked while Windows was refusing to move it; the Windows default isn't looked at again after a hand-back; an output that goes silent a second time within ten seconds stays silent.

**Not proven on hardware:** all of the playback change by ear and by `latency.rs`, a real plug and unplug through `src/watch.rs`, an output that goes silent without an error, the installer failing after the app has let go. **Known and left:** the log is still written on the audio thread; `--disable-gpu` would save 80 to 100 MB but costs a third more CPU on the EQ page.

**Sound at a PC start no longer waits for the window, the same evening.** The engine got its plan from the page, which took 4 to 11 s to load on some starts (from the log); until then Windows played past the EQ and the mixer. The shell now keeps the last plan, EQ on / off and Loud in `last.json` (`resume.rs`) and plays that at once. The page corrects it when it is up, and no longer sends "stop" while it is still finding out which devices there are. Journey `start-plays-on`. **Not measured on a real PC start,** and one case to listen for: a headset that is switched off counts as on until its USB answer is there, so the first moment may go to it.

**A second look at the same code (2026-12-28)** found eight cases the round above had missed. Five have a test that failed before (the first four and the broken sample):

- A device list that failed while an output restarted cost that output all its tries, and the sound could go to the next one. Now it costs one.
- The tries one output had used up were taken from the next one that opened.
- A headset that was off counted as on again ten seconds after its base station stopped answering, which a PC does every time it sleeps. Now it stays off until the base station answers. If that never answers again while Windows still lists the output, it counts as off until FreeSeries is restarted.
- A failed device list was taken for "the headset is gone", so a default device the user had picked could be overruled.
- At Quit, at a shutdown and after a crash the Windows default was handed back in one try. Now it is up to three within 1.2 s, and the thread that follows the engine can't take it back meanwhile.
- A sample that is no number, or far over full scale, is stopped where a channel or the mic comes in. Before, only noise removal was protected, and one app's NaN was in everybody's mix for that packet.
- `last.json` missed a new headphone correction of the output that plays, and any change in the last second before a quit (now 0.3 s).
- Cancel in the uninstaller, at "FreeSeries is open", had already switched Start with Windows off. And the agent was told a headphone correction was applied when another choice had overtaken it.

**What the 22 ms lead costs on the owner's PC,** from the installed app's log of 25 November to 28 December. The only wakes it is worse at are those 10 to 16 ms late. Without 10, 11 and 13 December the log has about one second a day whose worst wake was that late, against about five a day with a later one, where it is better. On 10 and 11 December late wakes came in the thousands, and in the simulation that is where one lead wins most. Still a count and not a listening test.

**Not checked on hardware:** a real sleep with the headset off, a real shutdown, Cancel in the uninstaller.

## Gaps swarm (2026-12-28)

Four finders looked for ordinary things that go wrong and leave you silent, on the wrong output, or told something untrue. The plan is `docs/gaps-swarm.md`, the findings with their tests `docs/qa/2026-12-28-{playback,voice,shell,use}.md`. Built from them:

- **Never silent after FreeSeries is gone.** The watchdog keeps trying every 5 s after a crash until Windows has somewhere to play, and stops as soon as another FreeSeries runs (`handback.lock`). The installer hands the default back before it replaces a playing app. While playback is stopped, the app checks the same thing every 5 s.
- **An output or microphone that just goes quiet** ends its session after 3 s, every time, and stays named as the problem until it has worked for a while. A microphone that opens and dies over and over gives way to the next. Windows' own microphone switch is named as such.
- **A channel or the cable that comes back** is used again without opening a page. One incomplete device list no longer ends a session.
- **The app says what is so.** When Windows' default moves elsewhere, the rail and the tray say Windows plays past FreeSeries. A device list that failed says so instead of "not installed". Devices and the tray panel follow plugging in and out.
- **Setup** picks up a restart that was needed, a device switched off in Windows, and folders it can't run from. If the chosen output won't open, you can pick another.
- The balance lets go when its other channel is gone, a test left open ends when the window goes to the tray, and an app isn't sent to a channel nobody plays.

**Three fresh workers checked it** (`docs/qa/2026-12-28-qa-{use,words,engine}.md`). All they found is fixed:

- With Main switched off in Windows, Chat and Media jumped to full volume, because the volume keys move Main's device. They keep Main's last volume now, from the first sample on.
- An output that needs more than 3 s to start was closed and opened for ever. It gets 6 s. A microphone that needs up to 10 s is found again too.
- A channel another program held for more than 15 s stayed silent until Stop and Start. FreeSeries now asks that channel alone, up to every 30 s, and reopens the sound only when it is free.
- When Windows listed our own device late, the sound stopped and Setup opened. That is now believed after 15 s.
- With the headset off and no second microphone the app said "Mic live". It says the headset is off.
- The tray panel names an output that won't open and a microphone that fails, and ticks only what plays.
- An output picked by hand, removed and added again jumped the order. A missing VB-CABLE hid the Mic page when the mic was switched off. The rail pointed at a button that was gone; Devices has it now as well.
- Install pressed again without the restart said "switched off", and an old watchdog could take the default from an app just started again.

The installer over a playing app is proven on a clean Windows Server in CI (run 52292228028), before these fixes.

**The level stays when FreeSeries lets go (playback, finding 1; the owner said yes).** The volume keys move our device, so after a quit, a stop or a crash apps used to play at the output's own Windows volume, often 100 %. Now the output is turned down first, to its own volume plus FreeSeries' plus the Game slider, and muted stays muted. The old volume is noted in `handback.json` and put back when FreeSeries takes over again. If you moved the volume in between, FreeSeries starts at the level you moved it to. Not in it: what an EQ or a correction takes off. After an uninstall the output stays at the level you last heard. Proven on a clean Windows Server in CI (run 52301452012) for a crash, the next start and an uninstall: speakers at -3 dB and FreeSeries at -20 gave -23, and -3 again afterwards. Not tried on a real headset.

**Not proven on hardware:** all of it was built on fakes and the mock backend. A real sleep, unplug, shutdown and crash, the microphone switch, and the real tray are untested.

## macOS version (2026-12-29)

The same app on macOS 14.4 or later, in this repository. Not released.

- **No virtual device.** Each channel is a Core Audio process tap that mutes the apps it reads. The taps and the real output sit in one private aggregate device, so the output's clock drives everything and the taps are drift-corrected. Main takes every app that no other channel has. The Windows default, hand-back and watchdog code has no counterpart: with FreeSeries gone, macOS plays the apps normally.
- **Routing** goes by the app a process belongs to, so a browser's helpers follow the browser. The table lives in the engine's memory and the UI restores it at start.
- **Rest.** With no app playing for 10 s the session goes back to waiting for the first sound, and the Mac may sleep.
- **Permission.** A tap without permission gives silence and no error, so the app asks and checks first. It uses the private `TCCAccessPreflight` and `TCCAccessRequest`, because macOS has no public call for system audio. That rules out the Mac App Store, and a macOS update could break it.
- **Mic** through BlackHole or VB-CABLE, in one aggregate with the microphone.
- The interface says Mac words where it said Windows, and the preview shows it with `/?mac`.

**Measured** on a MacBook Air's own speakers with two quiet test tones, one app per channel, reading the level at the output:

- Level: two apps on Main gave 0.0199. One moved to Chat gave 0.0100 on each channel and 0.0200 together. Chat at half gave 0.0050, and -12 dB at 1 kHz on top gave 0.0025. An app that was restarted stayed on its channel.
- Added delay: 24.5 ms, the same for 12 clicks. One tap listened to the app and one to FreeSeries' output. That is with Apple's default 512-frame buffer; a smaller one was not tried.
- CPU of the engine: 0.95 % of one core playing, 0.30 % resting. The sleep assertion was gone 14 s after the last sound.

**One core, a folder per system (same day).** Everything that differs between systems is in three `platform/` folders: the engine's, the shell's and the interface's. The shell's `lib.rs` had 32 places that asked for the system and has none now. Older entries and `docs/qa` name the files by their old places (`src/native.rs` is `src/platform/windows/native.rs`).

**Windows** was not run by hand for this. Its tests are the same 94 and 41 as before and pass in CI. 36 pages of the interface in the preview are the same as before the Mac version, apart from the made-up mic level, and so are the agent's texts.

**Not proven on hardware:** the mic path (no virtual cable was installed), Bluetooth and USB headphones, another output or an unplug while it plays, sleep and wake, outputs at 44.1 kHz, the Arctis plugin (its interface is now found by number), start at login, Intel Macs, and the setup, tray and panel clicked through in the real app. The new CI job has not run.

**Missing before a release:** an Apple Developer ID and notarization (without them Gatekeeper blocks a download), and a universal or Intel build.

## Releases per system (2026-12-30)

One core, a tag for everyone (`v0.5.0`) and one per system (`windows-v0.5.1`, `macos-v0.5.1`). The rules are in AGENTS.md under Releasing and in `tools/release.mjs`.

- The core is compiled into each app, so there is no core update on its own: a core release is a new version of every app.
- A tag is refused when the version is one the system already passed, when the core changed under a tag for one system, or when the changelog says nothing.
- Every release holds every system's newest files. Tried on this PC with the real 0.4.1 and made-up Mac files: the `latest.json` a Mac release carries is byte for byte the one Windows copies ask for today.
- "What's new" in the app opens the page of the tag the update came from. 0.4.1 and older open `v` and the version, which a release for Windows only doesn't have, so the next release has to be one for everyone.
- The Mac app has its updater switched on. It asks for `latest-macos.json`, which doesn't exist until its first release: until then "Check now" says that GitHub gave no answer.
- The check fails when the core asks which system it runs on.

**Not tried:** a real release of one system, a notarized build, and a Mac updating itself.

## Coming from Sonar (2026-12-30)

- **Import.** "From Sonar", in "Import or copy" on the channel's page, lists the user's own presets and the built-in ones they changed, ticked, with what each one loses. `sonar.rs` copies `C:/ProgramData/SteelSeries/GG/apps/sonar/db/database.db` to a temporary folder and reads the copy with Windows' own `winsqlite3.dll`; `sonar.ts` turns a row into a preset. Nothing is written on Sonar's side and nothing goes online. Untouched built-in presets are SteelSeries' work and aren't offered; they are told apart by value, because Sonar writes many of them anew with other spacing and `1` for `1.0`.
- **It sounds the same by calculation.** Sonar's filters use the same formulas as `eq.rs`, Q included. Its bass, voice and treble sliders are peaks at 80, 2000 and 8000 Hz with Q 2.02, 2.84 and 1.66, narrower than its editor draws them. Its Game device can run at 96 kHz, where strong bands above 8 kHz differ by 1 to 2.6 dB. Nobody has compared the two by ear.
- **High pass** is a fourth band type: engine, graph, table, agent, Equalizer APO text (`HP`, `HPQ`). It has no gain. A settings file with one in it is version 2, so an older FreeSeries asks for an update instead of calling the file damaged.
- **An app Windows won't move** is marked in the Mixer after three rounds of 5 s, with what to do in the line under the strips. Before, FreeSeries kept trying and said nothing. An app that its own setting sends into another channel is explained in the same line; the text in the list was cut off on a small window.
- **Waking from sleep** makes the engine look at the outputs at once, not up to 2 s later.

**The preset menu, split up (same day).** The owner found it confusing: a click in the Mixer that should change a preset opened a list of everything there is to do with presets.

- In the Mixer the menu picks a preset and nothing else. One button in it leads to the channel's page.
- On the channel's page the menu also saves, deletes and hides. What was folded under it is three buttons at the foot of the page, each with a panel of its own: "Auto-load" (apps and the output; the button says what is set), "Compare blind", "Import or copy" (files, text, Sonar).
- All of it is in `presets.tsx`. Journeys `mixer-preset` and `preset-tools`.

**Not tried on hardware:** a real sleep, and an app that Windows really refuses to move.

## Measured against Sonar (2026-12-30)

Sonar 1.109 in GG 126, the 0.4.1 release and master at f1e601b, on one PC with an Arctis Nova Pro Wireless. Medians, lowest to highest in brackets.

| | Sonar | 0.4.1 | master |
|---|---|---|---|
| Added delay, Game, no spatial | 32 ms (26-43) | engine 42 (36-53) | engine 32 (20-55) |
| Added delay, Game, spatial on | its own: 33 (23-36) | Atmos: engine 56 (52-60), app 64 (59-68) | Atmos: engine 43 (32-57) |
| Added delay, Media, no spatial | 36 (32-42) | engine 43 (38-50) | engine 23 (18-33) |
| Mic, noise removal on | 158 (146-159) | engine 127 (120-143) | engine 132 (124-137) |
| CPU in silence, % of one core | 1.1 | app 7.2, 9.3 with Atmos | not measured |
| CPU with sound on Game | 4.6 | app 6.0, 8.1 with Atmos | not measured |
| Private memory | 678 MB, all of GG | 90 MB | not measured |

**How.** Noise into each device, recorded on the headset's loopback, minus the same noise straight into the headset. The start is the moment Windows takes a sample from the test program, so no driver's clock is trusted. A microphone in the air agreed within about 1 ms on average. `latency.rs` in `render` mode trusts the virtual device's clock: it gave 34 ms where this gives 42, and 59 for Sonar where this gives 32. **Don't compare two products with it.** The 35 ms the README had came from it. CPU includes the Windows audio service. FreeSeries had its mic running and Sonar didn't, which leans against FreeSeries. GG could not be stopped, so it ran throughout.

**Where Sonar is ahead**
- Game delay with spatial sound: its own costs nothing measurable, Atmos costs us 11 to 14 ms.
- Steadiness: our delay lands up to 30 ms apart from one start to the next (changed below, not measured again).
- CPU in silence. FreeSeries keeps playing when nothing does.
- Peaks 6 dB over full scale: our limiter distorts at -37 dB, Sonar's at -50 dB (fixed below: -150 dB on a steady tone, in a test).
- Noise removal on what others say adds about 17 ms here and nothing measurable there.

**Where FreeSeries is ahead:** the mic, Media on master, memory, disk, and a flat setting that is bit-exact (Sonar resamples, which nobody hears).

**No winner:** drift (Sonar had no skips of its own in 80 minutes, so the suspicion from reading it was wrong; master none in 10) and dropouts (too few to call).

**Open:** the 0.4.1 app reads 8 ms more than its engine, cause unknown. The app built from master was not measured.

## Built after the comparison (2026-12-30)

**VB-CABLE comes along.** The unchanged package is in the installer and goes on under the audio device's permission prompt. Setup has a tick box for it, the Mic page a button. A cable that doesn't install leaves the audio device alone. The uninstaller removes both drivers, each with a box; the cable's starts unticked when it was there before us. The download grew from 3.1 to 4.5 MB. VB-Audio's licence page allows this and the readme in their package doesn't, so a written yes is worth having.

**The start.** Matched against the engine's log, a lead of 22 ms read 80 to 94 ms in the raw runs, 42 ms or more 102 to 119. So the spread between starts is the lead deepening on hiccups while the devices open, then stepping back once a minute. Now the first two seconds don't count, and one within the first ten seconds is forgotten after ten. Later hiccups keep their minute: forgetting those sooner gave 4 holes instead of 2 in the simulation.

**Lowest delay.** `Plan::direct` opens the output in exclusive mode, 5 ms at a time, in the best format it takes at the channels' rate. Refused, it plays shared and Devices says why. Windows' engine no longer applies the volume there, so where the device can't do it itself, we do. Simulated against shared mode, delay after the capture and before the device: 23.0 against 36.4 ms, no holes in calm. A packet held up 5 to 20 ms is heard more often (7 holes against 3 in three minutes of six a minute). The stream has 10 ms in hand where shared mode has 22 and up, so a late wake is a hole.

**Rest.** After five minutes without sound and without anyone at the keyboard, the output and the silent streams stop. Any sound or any key brings them back; the channels' devices hold 200 ms, so its start isn't lost. Silence alone isn't enough, because some receivers and HDMI screens swallow the start of a sound that wakes them. Of the 7 to 9 % of a core in silence, about 7 were the Windows audio service, and that stays while somebody is there. The mic path doesn't rest.

**The limiter** waits 25 ms before it recovers, so it no longer follows each half wave of a bass note.

**The spectrum on a channel's page** is that channel after its own EQ, no longer the whole mix: with music on Media, the Game page used to move too. It leaves out the headphone correction and the volume, so a muted channel still shows what plays into it.

**Proven on a clean PC in CI** (run 52812693519): both drivers go on with one press, the names are right, Windows' defaults stay put, and the uninstaller removes both. The first run failed: the app starts `setup.ps1` as `\\?\C:\...`, and `Join-Path` can't read that. The script's tests now start it the same way.

**Not proven on hardware:** the sound side. Lowest delay on the Arctis, its volume there, the rest and what it does to sleep, and the spread between starts need the owner's headset. The app's 8 ms over its engine was read on 0.4.1, whose output code is gone; it has to be read again on this one.

## Presets, battery, mic starting points (2026-12-30)

- **Rename** (`renamePreset`) goes through the library, the rules of apps and outputs, removed outputs too, the channels, the sounds that come back, and the undo steps. A built-in name or one already taken is refused.
- **Redo and Revert** stand beside Undo. Revert loads the preset an edited sound started from and is an undo step itself.
- **Battery**: one notification at 20 % and one at 10 %, again after charging (`batteryLow`). The Nova Pro reports eighths, so there it is 13 % and 0 %.
- **Mic starting points** (`MIC_PRESETS`): five curves from common practice for speech. The preamps are checked by calculation. Nobody has heard them yet.
- **Meters and spectrum** ask at most ten times a second while another window has the focus. What that saves was not measured.

**Not tried:** the notification on Windows, the curves by ear.

**The rest, seen on the owner's PC (2026-12-30):** two rests of 21 and 15 minutes in the log, and the sound came back both times. Each return was counted as a hiccup, 10 ms more for a minute. It now counts as a start (`Playback::rested`).

## Lowest delay on real devices (2026-12-31)

**It was slower on the headset.** Noise through FreeSeries, heard by the laptop's microphone from the headset's own speakers, Atmos on, three starts each: shared adds 38 ms to playing straight to the headset, exclusive mode 113. The simulation had promised 13 ms less than shared.

**Why.** Opened exclusively, some drivers take about 105 ms of sound at once and keep it. The number is what we wrote minus the position the device's clock gives:

| | event, 5 ms | timer, 10 to 200 ms of buffer |
|---|---|---|
| Arctis Nova Pro Wireless | 105 | 110 |
| Realtek speakers | 105 | 29 to 68 |
| Monitor over HDMI | 10 | 10 to 12 |

Buffers of 10 and 20 ms and 16-bit samples changed nothing on the Arctis.

**Now** `holds_ms` plays 200 ms of silence into the device before it is kept. More than 25 ms held (`HOARDS_MS`) and it is shared, with the reason in Devices. Seen on hardware: the Arctis was refused at 109 ms and played shared, the monitor was kept at 10. Opening takes 0.2 s longer, only with the option on.

**Delay of 0.5.0 on the Arctis, Atmos on**, by its loopback, minus five runs straight into it: engine 42 ms (35 to 49, ten starts), the whole app 48 (37 to 53, seven starts). The build measured as the app was a few commits before the release, with the same sound code but for `Playback::rested`. The app still reads 6 ms more than its engine, cause unknown.

**Open:** two of about fourteen starts of the command line engine ran dry 11 to 34 times a second for two seconds as the test noise began. The app's log has had nothing like it since 28 December. What a monitor gains by ear, and its volume in exclusive mode, which FreeSeries applies itself there, are still untested.

## Set up my voice (2026-12-31)

`VoiceSetup.tsx` listens while somebody reads, `voicetune.ts` turns it into mic volume, evening out and an EQ. Ten looks a second at the outgoing voice in third octaves (`Tap::thirds`), with volume, evening out and EQ off and noise removal as set, until there are eight seconds of speech. The trial goes to the engine only; the settings change with "Use this".

**The reference is measured**: the median of the 40 readers of LibriSpeech's test-clean set, five recordings each. A first one, from remembered figures for average speech, called seven of nine good voices too thin. Below 190 Hz the readers differ by 12 dB with their pitch, so nothing there counts. A range is corrected when it stands out more than in nine of ten readers, by 60 % of the difference and at most 3 to 6 dB.

**Tried on the same 40**: 24 get no EQ change. Spoiled on purpose by 8 to 12 dB, the right correction came for 27 (boomy), 36 (thin), 27 (boxy), 29 (nasal), 25 (muffled), 28 (harsh) and 31 (sharp S). Noise at -48 dBFS, with and without noise removal, changed little: 25 and 27 of 40 got no EQ change. Loud words land at -15 to -4 dBFS, -11.5 in the middle.

**Not proven:** a real person on a real microphone, and whether they like it. The readers are English and their recordings stop at 8 kHz, so nothing above 6.3 kHz is judged. The thresholds and the check of them come from the same 40 people.

## A shortcut for the mic, and the panel (2026-12-31)

Five simulated people used the preview: [docs/qa/2026-12-31-panel.md](qa/2026-12-31-panel.md). Two of them wanted to mute their mic without looking.

Ctrl+Shift+F8 is the same switch as "Mic on" in the tray, not a second kind of mute: off closes the microphone and the cable carries silence. Pressed in a game nothing shows which way it went, so `cue.ts` plays two notes on the Windows default output, falling at once for off, rising when the engine says the mic runs. A mic that fails to open makes no sound. While a mic is opening the page asks five times a second instead of once. Settings from before get the keys, unless another shortcut has them.

**Not proven:** the keys and the notes in the real app (the journeys press them in the preview and read the notes), how loud the notes are in a game, and how long a real microphone takes to open again.

## The rest of the panel's findings (2027-01-01)

The nine that were left in [docs/qa/2026-12-31-panel.md](qa/2026-12-31-panel.md).

**Taking a channel away** is `setup.ps1 -RemoveInstance -Channel Media`. It goes from our endpoint to its parent device and removes that one, if it is the FxSound driver's; the driver stays. The endpoint loses its name first, because Windows can give the next device the same place and remembers the name: Chat, added after Media went, could come back as Media. The fresh-PC job does exactly that in the real app. The channel's settings and its apps' assignments stay saved.

**Presets by kind of game**, not by game. A search found no measured spectrum of any game's footsteps, only guides that put them anywhere from 100 Hz to 4 kHz, so a curve "for CS2" would be a made-up claim. These three follow what covers what in such a mix: a lot of rumble in a battle royale, little in a tactical shooter.

**Signal path** repeats the order in `src/strip.rs`. Change one, change the other.

**Not proven:** the three presets by ear in any game, and removing a channel on a PC people use.

## "0 % battery left" at every start, and the volume keys (2027-01-02)

The owner got a "0 % battery left" each time the headset connected, with 25 % on the base station. The station's status says 0 for a headset that is off, and its "the headset is on" message carries no charge, so the old 0 was announced. Now a headset that is off has no charge, and the first 0 after it comes on counts as not known yet. A charge that falls to 0 while it is on is still shown. The test replays the messages in that order.

**Volume controls off the channels.** Explorer and five other parts of Windows change the volume of the device they are pinned to. The Mixer offered them like any app. `routing::offered` leaves them out and takes back a pin from before, at the next look at the apps.

**A VB-CABLE that is installed and not shown.** Someone installing FreeSeries got "if you installed it just now, restart" and an Install button that did nothing: the script saw the driver, called that done, and the page still found no cable. The page now asks the shell (`Setup::cable`): no driver, a restart still to come, or installed and not listed. Repair switches on what is switched off, starts the device again and, if that isn't enough, installs it again. "Restart, not Shut down", because with fast startup a shutdown doesn't restart Windows. On clean Windows Server 2022 and 2025 the installer takes 16 s and needs neither a second prompt nor a restart, so what went wrong on that person's PC isn't known. Their log says it after the next try.

**Not proven:** the battery and the volume controls on hardware. A volume control without an audio session keeps its old pin until it has one.
