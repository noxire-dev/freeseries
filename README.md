# FreeSeries

A free, open-source alternative to SteelSeries Sonar for Windows: a parametric EQ, a Game / Media / Chat mixer, headphone correction from AutoEq and a cleaned-up microphone. No account, no ads, no telemetry, and it works with any headset.

The one thing nobody else does: the EQ sits **after** Dolby Atmos for Headphones or DTS Headphone:X, so you keep the spatial sound you already paid for. Sonar makes you switch it off; Equalizer APO is skipped for spatial streams.

![The equalizer](docs/screenshots/equalizer.png)

## What it does

- **Parametric EQ** on everything you hear, drawn and dragged on a live spectrum. Peak and shelf bands, preamp, a peak limiter, one switch to bypass the EQ on every channel, "Loud" to play boosted presets at full level instead of turned down by their preamp, import and export in Equalizer APO text, so Peace and AutoEq presets just work.
- **Presets** live in a menu next to the channel's name: built-ins, yours, import, and a blind comparison. A curve you tuned and never saved is kept under a name of its own when something loads over it, so nothing you made is lost.
- **Mixer**: Game, Media and Chat channels with their own volume and EQ. Drag Discord onto Chat and Spotify onto Media; FreeSeries pins them there and puts them back after a restart. The volume keys, the taskbar slider and mute move everything FreeSeries plays (they act on FreeSeries Main, the Windows default); a channel's own slider in the Windows mixer moves that channel.
- **Headphone correction** per output from the AutoEq database, downloaded when you pick your model. Your sound presets sit on top of it.
- **Outputs that follow you**: an ordered list of headphones and speakers. Headset off, audio moves to the monitor and its EQ; headset back, audio moves back. Optionally, an output loads a preset of its own into a channel whenever it starts playing (the "On this device" switch in the preset menu).
- **Blind A/B**: compare two presets as 1 and 2 in a random order, the louder one turned down to match, and swap with Space. Louder nearly always sounds better, so this is the fair way to pick.
- **Ear test** (Devices): noise bands against a 1 kHz reference, matched by ear, compared with how a typical ear hears (ISO 226). A rough response of your headset on your ears, pads and all, which you can save as a preset.
- **Microphone**: the same ordered list as the outputs — pin the one you want, or let it fall to the next when a headset goes off. Noise removal (RNNoise), strength slider, mic volume (-12 to +12 dB; Windows' slider on FreeSeries Mic stays at 100 %), a mic EQ, and "hear yourself". Discord and games read a virtual microphone called FreeSeries Mic.
- **Headset plugins**: the Arctis Nova Pro Wireless base station shows battery, mute and the dial, and its OLED can show the time, the battery and the preset you have on.
- **Tray, hotkeys, start with Windows.** Right-click the tray icon to switch outputs, presets or microphone without opening the window.
- **An AI agent can tune it.** A local MCP endpoint, off by default, lets Claude Code read the spectrum (the whole mix, or one channel before or after its EQ), hear the mic as a spectrum, work out and save curves without applying them, run a blind A/B and read your ear test, and set the EQ with you. `get_state` shows whether spatial sound is on and the headset's settings.

![The mixer](docs/screenshots/mixer.png)

Game and Media each have their own volume, EQ and apps; Chat is a third device you add when Discord should have its own fader. The Output column meters the mix that reaches your headphones.

![Devices](docs/screenshots/devices.png)

Outputs in your order of preference. The top one that is online plays, and FreeSeries warns you when spatial sound is switched on twice on the way to your ears.

![The microphone](docs/screenshots/mic.png)

Microphones in the same ordered list. Switch off the headset and the next one goes live by itself; noise removal, volume and the mic EQ carry over.

![Blind A/B](docs/screenshots/blind.png)

Two presets, level-matched, in a random order. The names stay hidden until you have picked.

## How it works

```
games and apps → "FreeSeries" virtual device (Atmos / DTS on, if you use it)
              → WASAPI loopback → Rust engine: per-channel EQ and volume, mix, correction, limiter
              → your headphones or speakers
real mic → RNNoise → EQ → VB-CABLE → "FreeSeries Mic" in Discord
```

The virtual device is FxSound's Microsoft-signed driver, unmodified, so there is no test-signing and no driver of our own. The engine is a user-mode Rust process; the window is Tauri and React, and closing it leaves the audio running in the tray. While audio runs FreeSeries is the Windows default output, and it hands the default back when it stops, quits or crashes.

Added latency, measured with `examples/latency.rs` in `render` mode, whose reference is the noise itself rather than a loopback (a loopback reference flatters some routes by ~25 ms): **about 35 ms on every route**, headset or monitor, on either backend. About 25 ms of that is structural — a second pass through shared-mode WASAPI at its 10 ms period, plus the virtual device's own tap — and the rest is the 12 ms cushion and the queue. Opening the output in exclusive mode takes about 31 ms off; it is measured and not shipped, because it locks every other app out of that device. The mic path is about 115 ms, most of it in VB-CABLE.

## Install

There is no release build yet. Build it from source on Windows 11:

```
# needs Rust (stable), Node 22+ and the Tauri 2 prerequisites (WebView2 ships with Windows 11)
cd app
npm install
npm run tauri build      # installer under app/src-tauri/target/release/bundle/nsis
```

Run the installer, open FreeSeries and let Setup install the virtual audio device (one admin prompt). For the microphone, install [VB-CABLE](https://vb-audio.com/Cable/) and reboot; FreeSeries renames its ends so the right one is obvious. Leave spatial sound off on your real headphones and on for the FreeSeries device.

`npm run upgrade` builds and installs a new version over the old one, keeping your settings.

## Develop

```
cargo test                       # 27 tests: EQ math, mixing, routing, headset protocol, mic
cd app && npm run check          # the UI's one runnable check: curve math, agent protocol, tray menu, device order, ear test
cd app && npm run tauri:dev      # a "FreeSeries dev" build that runs next to the installed app
```

`tools/readme-shots.mjs` re-shoots this README's screenshots from a production build; its header says how.

The layout: `src/` is the audio engine crate (`cargo run` is a CLI for it), `app/src-tauri` the Tauri shell, `app/src` the React UI, `examples/` the hardware probes and latency tools, `docs/` the decisions and measurements. Start with [docs/architecture.md](docs/architecture.md), then [docs/roadmap.md](docs/roadmap.md), which is a dated log of what was built and what is still unproven.

## Status

Used daily on one PC with an Arctis Nova Pro Wireless, a monitor and Realtek speakers. Version 0.3.0; the interface in these screenshots is the December 2026 pass. Things that are built but not yet proven on hardware are marked in the roadmap. Other headsets need a plugin table; see [docs/headsets.md](docs/headsets.md) for how to add one.

## License

AGPL-3.0-or-later. Third-party material and its licenses are listed in [THIRD-PARTY.md](THIRD-PARTY.md): the FxSound driver, Inter, AutoEq, and the projects whose protocol notes the headset support follows.
