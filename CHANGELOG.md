# Changelog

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
