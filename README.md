# FreeSeries

Game, music, friends, each with its own sound. FreeSeries is a free, open-source alternative to SteelSeries Sonar for Windows: a mixer with a volume and an EQ for each, and a microphone without the background noise.

It is a 4.5 MB download and works with any headphones. No account, no ads, no telemetry.

**[Download for Windows](https://github.com/noxire-dev/freeseries/releases/latest/download/FreeSeries-setup.exe)** (beta, Windows 11). [What Windows will ask](#install)

![The Mixer: Game, Media and Chat side by side, each with its own preset, apps and volume](docs/screenshots/mixer.png)

Drag Discord onto Chat and Spotify onto Media, and they stay there, also after a restart. The slider at the bottom sets Game against Media or Chat.

![The EQ of the Game channel, with the Footsteps preset](docs/screenshots/equalizer.png)

Drag the points while you listen. The dashed line is the correction for the headphones, which sits underneath your preset.

## What it does

**Your sound**

- **Mixer.** Game, Media and Chat, each with its own volume, EQ and apps.
- **Parametric EQ** on a live spectrum of each channel. Presets for Equalizer APO, Peace and AutoEq load unchanged, and your own SteelSeries Sonar presets come over with "Import or copy" under the EQ.
- **An EQ per game.** It loads when the game opens and goes away when it closes.
- **Headphone correction** for your model, from the AutoEq database.
- **Even out loudness.** One slider per channel lifts what is quiet and turns down what is loud.
- **Your own spatial sound.** Leave Dolby Atmos, DTS Headphone:X or Windows Sonic on: the EQ comes after it. Switch it per channel, on for the game and off for the music.

**Voices**

- **Your mic without the noise**, in Discord and games, with an EQ of its own. The virtual microphone, [VB-CABLE](https://www.vb-cable.com), comes along. Read a few sentences, and FreeSeries suggests a volume and an EQ for your voice.
- **Your friends without theirs.** The same noise removal on the Chat channel.

**Out of your way**

- **Outputs and mics that follow you.** Headset off, sound moves to the next one on your list; headset back, it moves back.
- **Tray panel and shortcuts** that work inside games.
- **Fair comparisons.** A blind A/B between two presets, and an ear test that measures your headphones on your ears.
- **Extras.** Battery (with a warning when it runs low), dial and display of the Arctis Nova Pro Wireless, a backup file, and an AI agent that can tune the sound with you, off by default.

<table>
<tr>
<td width="68%"><img src="docs/screenshots/presets.png" alt="The preset menu on a channel's page: your own presets and the built-in ones"></td>
<td><img src="docs/screenshots/panel.png" alt="The panel over the tray icon: outputs, volumes, mic and EQ"></td>
</tr>
<tr>
<td>Presets, yours and the built-in ones, in one menu.</td>
<td>One click on the tray icon.</td>
</tr>
</table>

![The Mic page: two microphones in order, noise removal, loudness, volume and a level meter](docs/screenshots/mic.png)

Switch off the headset and the next microphone goes live by itself. Noise removal, volume and the mic EQ carry over.

![The Devices page: three outputs in order, the headset playing](docs/screenshots/devices.png)

Outputs in your order of preference: the top one that is online plays.

### The details

<details>
<summary><b>Mixer and channels</b></summary>

- Game is there from the start. Media and Chat are each one more device you add when something should have its own fader, and can remove again in Devices.
- The volume keys, the taskbar slider and mute move everything FreeSeries plays, because they act on the FreeSeries device, the Windows default. A channel's own slider in the Windows mixer moves that channel alone.
- The balance slider, and the ChatMix dial on a supported headset, set Game against Media or Chat, whichever you choose. The Output column meters the mix that reaches your headphones.
- Noise removal on Chat is RNNoise on the other people's voices, with a strength slider. It adds 10 to 20 ms to that channel while it is on.
- Spatial sound is Windows' own, so Atmos and DTS need their app and licence. If it is on for the FreeSeries device and for the output as well, Devices warns you, because the sound would be spatial twice. SteelSeries tells you to switch Atmos or DTS off to use Sonar's own spatial audio, and Equalizer APO is skipped for spatial streams.

</details>

<details>
<summary><b>EQ and presets</b></summary>

- Peak, shelf and high-pass bands, preamp, and a peak limiter that also works with the EQ off. One switch bypasses the EQ on every channel.
- "Loud" plays boosted presets at full level instead of turned down by their preamp.
- Import and export are Equalizer APO text, as a file or pasted. A filter FreeSeries has no band for is named instead of dropped in silence.
- **From Sonar:** "Import or copy" under the EQ lists the presets you made in SteelSeries Sonar and the built-in ones you changed, read from its file on your PC. Tick the ones you want. What Sonar did besides EQ (its surround, Smart Volume) stays there, and the list says so. Mic presets aren't taken over.
- The Mixer's preset menu only picks a preset. On the channel's page it also saves, renames, deletes and hides the built-in ones, and the buttons under the EQ do the rest: auto-load, compare blind, import or copy.
- **Signal path** under the EQ lists every step between the app and your ears, in order, and which ones "EQ off" skips.
- The built-in presets include three by kind of game: tactical shooters, battle royales and single player. They are starting points, not tuned in each game.
- A curve you tuned and never saved is kept under a name of its own when something loads over it.
- A preset tied to an app loads when the app opens, and the channel goes back to the sound it had when the app closes. The spatial sound can go with it.
- An output can load a preset of its own into a channel whenever it starts playing, and the channel gets its own sound back on the next one ("Auto-load" under the EQ).

</details>

<details>
<summary><b>Headphones, outputs and comparing</b></summary>

- The correction is kept per output and downloaded when you pick your model. Your presets sit on top of it.
- An output that Windows lists but won't open, or that stops as soon as it plays, is named, and the next one plays meanwhile.
- Blind A/B plays two presets as 1 and 2 in a random order, the louder one turned down to match, swapped with Space. Louder nearly always sounds better, so this is the fair way to pick.
- The ear test (Devices) plays noise bands against a 1 kHz reference, matched by ear, and compares them with how a typical ear hears (ISO 226). It measures your headset on your ears, pads and all, and the result can be saved as a preset.

![Blind A/B: two cards, 1 and 2, with 1 playing](docs/screenshots/blind.png)

The names stay hidden until you have picked.

</details>

<details>
<summary><b>Microphone</b></summary>

- The same ordered list as the outputs. Pin the one you want, or let it fall to the next when a headset goes off or won't open.
- RNNoise removes background noise, with a strength slider. There is a mic volume from -12 to +12 dB (Windows' slider on FreeSeries Mic stays at 100 %), the same slider that evens out loudness, a mic EQ and "Hear yourself". **Set up my voice** listens while you read and compares your voice with 40 recorded readers; what stands out gets corrected part of the way. You hear before and after, and nothing is recorded or saved until you use it.
- Discord and games read a virtual microphone called FreeSeries Mic.

</details>

<details>
<summary><b>Tray, shortcuts, backup, headset and AI agent</b></summary>

- FreeSeries can start with Windows. Click the tray icon for the outputs, the channel volumes, the mic and the EQ switch. Right-click it for presets and the rest.
- Shortcuts for your mic (Ctrl+Shift+F8), the next or previous Game preset and the EQ work inside games, on keys you choose. The mic's plays two notes that your call doesn't hear: rising when you can be heard, falling when it is off.
- Backup writes your settings to a file and reads them back in, with an undo.
- The Arctis Nova Pro Wireless base station shows battery, mute and the dial, and its OLED can show the time, the battery and the preset you have on. Other headsets need a [plugin table](docs/headsets.md).
- A local MCP endpoint, off by default, lets an AI agent of your choice (any model whose app supports MCP) read the spectrum (the whole mix, or one channel before or after its EQ), hear the mic as a spectrum, work out and save curves without applying them, run a blind A/B, read your ear test, and set the EQ with you. It can switch spatial sound, even out a channel and clean up Chat too, and `get_state` shows which format is on and the headset's settings.

![Settings: updates, starting with Windows and the keyboard shortcuts](docs/screenshots/settings.png)

</details>

## How it works

```
games and apps → "FreeSeries" virtual device (Atmos / DTS on, if you use it)
              → WASAPI loopback → Rust engine: per-channel noise removal, evening out, EQ and volume, mix, correction, limiter
              → your headphones or speakers
real mic → RNNoise → evening out → EQ → VB-CABLE → "FreeSeries Mic" in Discord
```

The virtual device is FxSound's Microsoft-signed driver, unmodified, so there is no test-signing and no driver of our own. The engine is a user-mode Rust process; the window is Tauri and React, and closing it leaves the audio running in the tray. Pressing Start makes FreeSeries the Windows default output, and it hands the default back when it stops, quits or crashes. If another program took the default in the meantime, FreeSeries says so and leaves it there, because it can be your choice. Your headphones then play at the level you had in FreeSeries, not at their own volume in Windows, which they get back at the next start.

Added latency on an Arctis Nova Pro Wireless, measured on 30 December 2026 with noise through the device and checked with a microphone:

| | spatial sound off | Atmos on |
|---|---|---|
| 0.4.1 | about 42 ms | about 56 ms |
| 0.5.0 | about 32 ms | about 42 ms |

These are medians of the engine alone. From one start to the next it lands up to 14 ms apart (measured again on 31 December; it was up to 30). The whole app, with an EQ, the mic and Atmos on, measured 48 ms in 0.5.0 and 64 ms in 0.4.1. A large part is structural: a second pass through shared-mode WASAPI at its 10 ms period, plus the virtual device's own tap. The rest is what FreeSeries keeps in hand against late packets. **Lowest delay** in Devices takes the output in exclusive mode, if the device is quicker that way: a monitor over HDMI is, the Arctis and a laptop's Realtek speakers hold back about 105 ms, so FreeSeries shares those as usual. In simulation it saves about 13 ms. It is off by default, because no other app can play on the device meanwhile. The mic path is about 130 ms, most of it in VB-CABLE.

## Install

1. Download [FreeSeries-setup.exe](https://github.com/noxire-dev/freeseries/releases/latest/download/FreeSeries-setup.exe) (made for Windows 11; Windows 10 is untested) and run it. It installs for your user only and asks for no administrator rights.
2. The installer isn't code-signed yet, so Windows shows "Windows protected your PC". Choose **More info**, then **Run anyway**. If you'd rather check first: the SHA-256 is next to the download on the [release page](https://github.com/noxire-dev/freeseries/releases/latest), and GitHub builds the installer from this source in the open.
3. FreeSeries opens on a setup page with two steps. **Install** adds the virtual audio device; Windows asks for permission once. Then choose what you listen on and press **Start**.

**The microphone.** The first step also installs VB-CABLE, the virtual microphone Discord listens to, under the same permission. Untick "Clean up my microphone too" if you don't want it; the Mic page can install it later. FreeSeries names its ends so the right one is obvious. Some PCs show it only after a restart. VB-CABLE is made by VB-Audio Software and comes unchanged from [www.vb-cable.com](https://www.vb-cable.com). It is donationware, all participations are welcome.

Leave spatial sound off on your real headphones and on for the FreeSeries device. If you use FxSound, quit it while FreeSeries runs: both want to be the Windows output. Its own device is left alone. If Equalizer APO is active on the headphones FreeSeries plays to, turn it off there, or you hear two EQs.

**Games with anti-cheat.** FreeSeries stays outside your games. It works on the sound after Windows has it, and asks Windows only for a program's name and icon. It loads nothing into a game and doesn't read its memory. We haven't had it certified by an anti-cheat maker.

**Updates.** FreeSeries asks GitHub once a day whether there is a new version and says so in Settings and in the tray menu. Nothing installs until you click Update; your settings stay. Running a newer installer over the old version does the same. The daily look can be switched off. The only other time it goes online is for a headphone correction you search for.

**Removing it.** Uninstall it in Windows Settings; Windows gets your old output back. The uninstaller also removes the FreeSeries audio device and VB-CABLE, and Windows asks for permission for that. Untick either to keep it. A VB-CABLE that was there before FreeSeries starts unticked, and FxSound's own device is never touched.

### From source

```
# needs Rust (stable), Node 24 and the Tauri 2 prerequisites (WebView2 ships with Windows 11)
cd app
npm install
npm run tauri build      # installer under app/src-tauri/target/release/bundle/nsis
```

`npm run upgrade` builds and installs a new version over the old one, keeping your settings.

### On a Mac (experimental)

There is no download yet: build it yourself. It needs macOS 14.4 or later, Rust, Node 24 and the Xcode command line tools.

```
cd app
npm install
CI=true npm run tauri build   # without CI=true it asks to control Finder. .app and .dmg under app/src-tauri/target/release/bundle
```

The Mac version installs no driver and never changes your output. macOS asks once whether FreeSeries may record system audio; that is how it reads each app's sound, puts the EQ and volume on it and plays it on your output. Quit it and the apps play normally again.

- **The same as on Windows:** the mixer with an app per channel, EQ, presets, headphone correction, evening out, noise removal on Chat, the ear test, the blind A/B and the AI agent.
- **Different:** there is no spatial sound switch. The mic needs [BlackHole](https://github.com/ExistentialAudio/BlackHole) or VB-CABLE, and Discord lists it under that name.
- **Added latency:** 24.5 ms, measured on a MacBook Air's speakers.
- **Not tried on a real Mac yet:** the mic, Bluetooth and USB headphones, switching outputs, sleep, and the Arctis plugin.

## Contributing

Fixed something, or got another headset to work? Send it, finished or not. [CONTRIBUTING.md](CONTRIBUTING.md) says how, also when your copy has gone its own way. Found a bug? [Open an issue](https://github.com/noxire-dev/freeseries/issues).

## Develop

```
cargo test                            # EQ math, mixing, routing, headset protocol, mic
cd app && npm run check               # curve math, agent protocol, tray, device order, settings files, ear test
cd app/src-tauri && cargo test --lib  # token auth, elevation, the tray panel's place, handing the Windows default back
cd app && npm run tauri:dev           # a "FreeSeries dev" build that runs next to the installed app
```

[AGENTS.md](AGENTS.md) is the working brief: how to run a change without disturbing the installed app, which surfaces a behaviour lives on, and what finishing one means. `tools/readme-shots.mjs` re-shoots this README's pictures from a production build; its header says how.

The layout: `src/` is the audio engine crate (`cargo run` is a CLI for it), `app/src-tauri` the Tauri shell, `app/src` the React UI, `examples/` the hardware probes and latency tools, `docs/` the decisions and measurements. Start with [docs/architecture.md](docs/architecture.md), then [docs/roadmap.md](docs/roadmap.md), which is a dated log of what was built and what is still unproven.

## Status

Used daily on one PC with an Arctis Nova Pro Wireless, a monitor and Realtek speakers. Version 0.4.1, a beta. What changed is in [CHANGELOG.md](CHANGELOG.md). The screenshots show the interface of 28 December 2026, with example settings and an Arctis Nova Pro Wireless as the headset. Things that are built but not yet proven on hardware are marked in the roadmap. Any headset plays; showing another one's battery or dial needs a plugin table, and [docs/headsets.md](docs/headsets.md) says how to add one.

## License

AGPL-3.0-or-later. Third-party material and its licenses are listed in [THIRD-PARTY.md](THIRD-PARTY.md): the FxSound driver, Inter, AutoEq, and the projects whose protocol notes the headset support follows.
