# Presets and EQ

Load a preset into a channel, and switch the EQ off for every channel.

## Sub-features

- `preset-load` loads a built-in from the Presets menu; the sidebar shows its name.
- `preset-keep` keeps it after a reload.
- `eq-off` bypasses every channel and says so in the sidebar.

## How to get to it (user POV)

- A channel in the sidebar, or a channel's preset button on the Mixer.
- Tray menu and hotkeys (not reachable here).

## Driving it with drive.mjs

Preconditions: audio started (the journeys do this first).

- `journeys preset`: opens the channel, the Preset menu, picks Footsteps, reloads.
- `journeys eq-off`: `EQ off`, expects "Playing, EQ off" and the channel's "EQ off", then back on.

## Gotchas

- With one virtual device the channel is called "Everything". It is "Game" once Media exists.
