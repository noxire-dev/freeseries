# Changelog

## 0.8.0

- **Presets by kind of game**: Tactical shooter (CS2, Valorant, Siege), Battle royale (Apex, Warzone, Fortnite) and Single player. They are starting points worked out on paper, not tuned in each game: tell us what you changed. A preset of yours with one of these names gets a 2 behind it.
- **Signal path**, a button under the EQ: every step your sound goes through, in order, and which of them "EQ off" skips.
- **Remove a Media or Chat channel** in Devices. Its apps go back to Game. Add it again and its sound and apps come back.
- The fader in the Mixer has its own numbers, and under a channel's volume it says what the balance takes off.
- The Mixer says how to get your friends louder than the game.
- **Connect your agent** in Settings is no longer only about Claude Code: one button copies what any agent that supports MCP needs.
- Paste a preset as text, under "Import or copy".
- No more **"0 % battery left"** when you switch your headset on. Its base station says 0 until it knows the charge, and FreeSeries now waits for that.
- **The virtual microphone says what it needs.** The Mic page shows one button: install VB-CABLE, restart Windows, or repair it. Repair is for a VB-CABLE that is installed and that Windows doesn't show, where Install did nothing before.
- Windows' own volume controls can't be put on a channel any more. There, the volume keys would change that channel alone.
- Start in Devices stays where it is while you add outputs.
- The warning about a curve that is too loud says when it counts your headphone correction. Auto-load says that it lists the apps that are open.

## 0.7.0

- **A shortcut for your mic**: Ctrl+Shift+F8 switches it on and off, inside games too. Two falling notes say it is off, two rising ones that you can be heard. The people in your call don't hear them. Other keys are in Settings.
- With the mic off, the sidebar says "Mic off" on every page, where "Mic live" stands otherwise.
- Settings no longer slides out of the window when you use **Import**, or tab to it.
- Tab in the EQ's numbers goes down the band you are typing, not across into the next one.
- Arrow keys move through the preset menu.
- In a blind comparison, "Keep 1" and "Keep 2" stay where they are when you show the names.
- The headphone search replaces the name it starts with when you type.

## 0.6.0

- **Set up my voice** on the Mic page: read a few sentences, and FreeSeries suggests a mic volume, how much to even out, and an EQ for your voice on your microphone. Switch between before and after while you talk, then use it or don't. Nothing is recorded.
- **Lowest delay** could make the sound later instead of earlier. Measured for the first time on real devices: an Arctis Nova Pro Wireless and a laptop's Realtek speakers hold back about 0.1 s when one app has them alone. FreeSeries now checks this when it opens the device, shares it as usual if it would be slower, and says so in Devices. A monitor over HDMI passed the check.

## 0.5.0

**Your microphone, in one go**

- Setup installs the virtual microphone (VB-CABLE, by VB-Audio) together with the audio device, under the same permission. Before, you had to fetch it yourself. Already set up? The Mic page has a button for it.
- The uninstaller removes the audio device and VB-CABLE too, unless you untick them. A VB-CABLE you had before FreeSeries starts unticked.

**Sound**

- Less delay between a game and your ears: about 32 ms instead of 42, measured without spatial sound.
- A hiccup while the sound starts no longer adds 10 to 30 ms for the next few minutes.
- **Lowest delay** in Devices, off by default: FreeSeries takes the output for itself. Other apps can't play straight to it meanwhile. It is experimental, tested in simulation and not yet on real headphones, so turn your volume down before the first try.
- Very loud peaks are turned down without distortion.
- With nothing playing and nobody at the PC for five minutes, the output stops, so it no longer keeps the PC awake. A microphone that is on still does.
- A high-pass filter for the EQ.

**Presets**

- Bring your presets over from SteelSeries Sonar.
- Rename a preset. The apps and outputs that load it follow.
- **Redo** and **Revert** beside Undo. Revert goes back to the preset as it was saved.
- Starting points for the mic's EQ: Clear voice, Fuller voice, Less boomy, Less nasal, Softer S.
- The preset menu in the Mixer only picks a preset. Saving is in the menu on the channel's page; importing, copying, comparing and loading by itself are under the EQ there.

**Headset**

- A notification when the battery of the Arctis Nova Pro Wireless is nearly empty, at 13 %. Plugins has the switch.

**Fixed**

- While a game has the focus, meters and spectrum are drawn at most ten times a second.
- The moving spectrum behind an EQ shows that channel alone, not everything that plays.
- After a PC start, sound is there with FreeSeries, not seconds later with its window.
- A headset you switch off or plug in is noticed at once.
- Sleep, an unplugged output or a refused microphone no longer leave you in silence, or with a wrong message.
- 44.1 kHz devices no longer tick.
- An app that Windows won't move to its channel is named.
- Stopping FreeSeries keeps the volume you had.

## 0.4.1

- Running the installer over an older version just updates it. It no longer suggests uninstalling first. Your presets, devices and Start with Windows stay.
- If FreeSeries is open, the installer says it will close it, instead of offering to "kill" it.

## 0.4.0

The first release you can download. It is a beta: used daily on one PC, so expect rough edges on yours, and please [open an issue](https://github.com/noxire-dev/freeseries/issues) when you find one.

**Installing.** Run `FreeSeries-setup.exe`. It isn't code-signed yet, so Windows says "Windows protected your PC": choose More info, then Run anyway. Setup takes two steps, and Windows asks for permission once, for the audio device.

**What it does.** A parametric EQ behind your own Dolby Atmos or DTS, a Game / Media / Chat mixer, headphone correction from AutoEq, and a microphone without background noise for Discord (needs the free VB-CABLE). No account, no telemetry.

New since the source-only versions:

- Updates from inside the app: it looks once a day, you decide. It can be switched off.
- Setup picks the output you already use and points Windows at FreeSeries for you.
- Even out loudness for every channel and the mic, and noise removal for Chat.
- A panel on the tray icon, shortcuts on keys you choose, settings out to a file and back.
- Built-in presets can be hidden.

Fixed:

- A headset that Windows lists but won't open is named, with what to do about it. The next output or microphone takes over until it is back.
- A preset you tied to one output (the monitor) no longer stays on when the sound moves to another (the headset).
- No clicks when an EQ, a volume or mute changes.
- Channels at another sample rate, mono and surround outputs, and a microphone on an interface's second input work.
- Windows gets its output back when you shut down, sign out, update or uninstall.
- The ear test played the treble up to 2.3 dB too quietly. If you did it before, do it again.
