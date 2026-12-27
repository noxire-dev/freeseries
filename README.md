# FreeSeries

A free, open-source alternative to SteelSeries Sonar for Windows: a parametric EQ, a Game / Media / Chat mixer, headphone correction from AutoEq and a cleaned-up microphone. No account, no ads, no telemetry, and it works with any headset.

The EQ sits after Dolby Atmos for Headphones or DTS Headphone:X, so you keep the spatial sound you already paid for. SteelSeries tells you to switch it off to use Sonar's own spatial audio, and Equalizer APO is skipped for spatial streams.

![The equalizer](docs/screenshots/equalizer.png)

## What it does

- **Parametric EQ** on everything you hear, drawn and dragged on a live spectrum: peak and shelf bands, preamp, a peak limiter that also works with the EQ off. One switch bypasses it on every channel. "Loud" plays boosted presets at full level instead of turned down by their preamp. Import and export are Equalizer APO text, so Peace and AutoEq presets load unchanged, and a filter FreeSeries has no band for is named instead of dropped in silence.
- **Even out loudness**, per channel and for the mic: one slider that lifts what is quiet and turns down what is loud.
- **Remove noise from Chat**: RNNoise on the other people's voices, with a strength slider. It adds 10 to 20 ms to that channel while it is on.
- **Spatial sound per channel**: switch Dolby Atmos, DTS Headphone:X or Windows Sonic from the Mixer, on for the game and off for the music. It is Windows' own, so Atmos and DTS need their app and licence.
- **Presets** sit in a menu on the channel's page and in its Mixer strip: built-ins, yours, import, blind comparison. A curve you tuned and never saved is kept under a name of its own when something loads over it.
- **An EQ per game**: tie a preset to an app. It loads when the app opens, and the channel goes back to the sound it had when the app closes. The spatial sound can go with it.
- **Mixer**: Game, Media and Chat channels, each with its own volume and EQ. Drag Discord onto Chat and Spotify onto Media; FreeSeries pins them there and puts them back after a restart. The volume keys, the taskbar slider and mute move everything FreeSeries plays, because they act on the FreeSeries device, the Windows default; a channel's own slider in the Windows mixer moves that channel alone.
- **Headphone correction** per output from the AutoEq database, downloaded when you pick your model. Your presets sit on top of it.
- **Outputs that follow you**: an ordered list of headphones and speakers. Headset off, audio moves to the monitor and its EQ; headset back, audio moves back. One that Windows lists but won't open, or that stops as soon as it plays, is named, and the next one plays meanwhile. An output can also load a preset of its own into a channel whenever it starts playing, and the channel gets its own sound back on the next one ("On this device" in the preset menu).
- **Blind A/B**: two presets as 1 and 2 in a random order, the louder one turned down to match, swapped with Space. Louder nearly always sounds better, so this is the fair way to pick.
- **Ear test** (Devices): noise bands against a 1 kHz reference, matched by ear, compared with how a typical ear hears (ISO 226). It measures your headset on your ears, pads and all, and the result can be saved as a preset.
- **Microphone**: the same ordered list as the outputs. Pin the one you want, or let it fall to the next when a headset goes off or won't open. RNNoise removes background noise, with a strength slider, mic volume from -12 to +12 dB (Windows' slider on FreeSeries Mic stays at 100 %), a mic EQ and "hear yourself". Discord and games read a virtual microphone called FreeSeries Mic.
- **Headset plugins**: the Arctis Nova Pro Wireless base station shows battery, mute and the dial, and its OLED can show the time, the battery and the preset you have on.
- **Tray, hotkeys, start with Windows.** Click the tray icon for a small panel with the outputs, the channel volumes, the mic and the EQ switch. Right-click it for presets and the rest. Shortcuts for the next or previous Game preset and the EQ work inside games, on keys you choose. The built-in presets can be hidden from the menus and the shortcuts.
- **Backup**: your settings out to a file and back in, with an undo.
- **An AI agent can tune it.** A local MCP endpoint, off by default, lets Claude Code read the spectrum (the whole mix, or one channel before or after its EQ), hear the mic as a spectrum, work out and save curves without applying them, run a blind A/B, read your ear test, and set the EQ with you. It can switch spatial sound, even out a channel and clean up Chat too, and `get_state` shows which format is on and the headset's settings.

![The mixer](docs/screenshots/mixer.png)

Game and Media each have their own volume, EQ and apps; Chat is one more device you add when Discord should have its own fader. The balance slider, and the ChatMix dial on a supported headset, set Game against Media or Chat, whichever you choose. The Output column meters the mix that reaches your headphones.

![Devices](docs/screenshots/devices.png)

Outputs in your order of preference: the top one that is online plays. The warning appears when spatial sound is on for the FreeSeries device and for the output as well, which would make the sound spatial twice.

![The microphone](docs/screenshots/mic.png)

Switch off the headset and the next microphone goes live by itself. Noise removal, volume and the mic EQ carry over.

![Blind A/B](docs/screenshots/blind.png)

The names stay hidden until you have picked.

## How it works

```
games and apps → "FreeSeries" virtual device (Atmos / DTS on, if you use it)
              → WASAPI loopback → Rust engine: per-channel noise removal, evening out, EQ and volume, mix, correction, limiter
              → your headphones or speakers
real mic → RNNoise → evening out → EQ → VB-CABLE → "FreeSeries Mic" in Discord
```

The virtual device is FxSound's Microsoft-signed driver, unmodified, so there is no test-signing and no driver of our own. The engine is a user-mode Rust process; the window is Tauri and React, and closing it leaves the audio running in the tray. While audio runs FreeSeries is the Windows default output, and it hands the default back when it stops, quits or crashes.

Added latency, measured with `examples/latency.rs` in `render` mode: about 35 ms on every route, headset or monitor, on either backend. That mode's reference is the noise itself rather than a loopback, which flatters some routes by about 25 ms. Roughly 25 ms of the 35 is structural: a second pass through shared-mode WASAPI at its 10 ms period, plus the virtual device's own tap. The rest is what FreeSeries keeps in hand against late packets. That number is from September 2026. The playback side has been shortened since, by about 12 ms in a simulation, and not measured on real outputs again. Opening the output in exclusive mode takes about 31 ms off; that is measured and not shipped, because it locks every other app out of the device. The mic path is about 115 ms, most of it in VB-CABLE.

## Install

1. Download [FreeSeries-setup.exe](https://github.com/noxire-dev/freeseries/releases/latest/download/FreeSeries-setup.exe) (made for Windows 11; Windows 10 is untested) and run it. It installs for your user only and asks for no administrator rights.
2. The installer isn't code-signed yet, so Windows shows "Windows protected your PC". Choose **More info**, then **Run anyway**. If you'd rather check first: the SHA-256 is next to the download on the [release page](https://github.com/noxire-dev/freeseries/releases/latest), and GitHub builds the installer from this source in the open.
3. FreeSeries opens on a setup page with two steps. **Install** adds the virtual audio device; Windows asks for permission once. Then choose what you listen on and press **Start**.

For the microphone, install [VB-CABLE](https://vb-audio.com/Cable/) and restart Windows; FreeSeries renames its ends so the right one is obvious. Leave spatial sound off on your real headphones and on for the FreeSeries device. If you use FxSound, quit it while FreeSeries runs: both want to be the Windows output. Its own device is left alone. If Equalizer APO is active on the headphones FreeSeries plays to, turn it off there, or you hear two EQs.

FreeSeries reads a running game's name to find its sound and puts nothing inside the game. No anti-cheat maker has approved it.

**Updates.** FreeSeries asks GitHub once a day whether there is a new version and says so in Settings and in the tray menu. Nothing installs until you click Update; your settings stay. Running a newer installer over the old version does the same. The daily look can be switched off. The only other time it goes online is for a headphone correction you search for.

**Removing it.** Uninstall it in Windows Settings; Windows gets your old output back. The audio device stays, because removing a driver needs administrator rights: Device Manager lists it as "FxSound Audio Enhancer" under Sound, video and game controllers.

### From source

```
# needs Rust (stable), Node 22+ and the Tauri 2 prerequisites (WebView2 ships with Windows 11)
cd app
npm install
npm run tauri build      # installer under app/src-tauri/target/release/bundle/nsis
```

`npm run upgrade` builds and installs a new version over the old one, keeping your settings.

## Develop

```
cargo test                            # EQ math, mixing, routing, headset protocol, mic
cd app && npm run check               # curve math, agent protocol, tray, device order, settings files, ear test
cd app/src-tauri && cargo test --lib  # token auth, elevation, the tray panel's place, handing the Windows default back
cd app && npm run tauri:dev           # a "FreeSeries dev" build that runs next to the installed app
```

[AGENTS.md](AGENTS.md) is the working brief: how to run a change without disturbing the installed app, which surfaces a behaviour lives on, and what finishing one means. `tools/readme-shots.mjs` re-shoots this README's screenshots from a production build; its header says how.

The layout: `src/` is the audio engine crate (`cargo run` is a CLI for it), `app/src-tauri` the Tauri shell, `app/src` the React UI, `examples/` the hardware probes and latency tools, `docs/` the decisions and measurements. Start with [docs/architecture.md](docs/architecture.md), then [docs/roadmap.md](docs/roadmap.md), which is a dated log of what was built and what is still unproven.

## Status

Used daily on one PC with an Arctis Nova Pro Wireless, a monitor and Realtek speakers. Version 0.4.1, a beta. What changed is in [CHANGELOG.md](CHANGELOG.md). The screenshots show the December 2026 interface. Things that are built but not yet proven on hardware are marked in the roadmap. Other headsets need a plugin table; see [docs/headsets.md](docs/headsets.md) for how to add one.

## License

AGPL-3.0-or-later. Third-party material and its licenses are listed in [THIRD-PARTY.md](THIRD-PARTY.md): the FxSound driver, Inter, AutoEq, and the projects whose protocol notes the headset support follows.
