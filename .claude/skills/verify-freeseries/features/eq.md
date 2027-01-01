# Presets and EQ

Load a preset into a channel, and switch the EQ off for every channel.

## Sub-features

- `preset-load` loads a built-in from the Presets menu; the sidebar shows its name.
- `preset-keep` keeps it after a reload.
- `eq-off` bypasses every channel and says so in the sidebar.
- `eq-undo`: Ctrl+Z and the Undo button (journey `undo`). `eq-typing`: values typed into the band table (journey `typing`).
- `preset-safety`: replacing and deleting a preset say so and can be undone. `preset-own`: saving an edit back, and a long name.
- `preset-hide`: the built-in presets hidden, kept hidden after a reload, the one in use still listed, and shown again.

## How to get to it (user POV)

- A channel in the sidebar, or a channel's preset button on the Mixer.
- Tray menu and hotkeys (not reachable here).

## Driving it with drive.mjs

Preconditions: audio started (the journeys do this first).

- `journeys preset-tools`: from the Mixer's short menu to the channel's page, and the three buttons under the EQ.
- `journeys preset`: opens the channel, the Preset menu, picks Footsteps, reloads.
- `journeys eq-off`: `EQ off`, expects "Playing, EQ off" and the channel's "EQ off", then back on.

- `journeys wheel-width`: the wheel over a point changes Q and leaves the page still.
- `journeys cleanup`: Even out loudness and Chat's Remove noise, across a preset load, small window, and Chat at 44.1 kHz (`?chat44`).
- `journeys analyser`: it paints about 30 times a second while playing, not at all while stopped or hidden, and starts again by itself.
- `journeys analyser-channel`: the page of a silent channel shows no spectrum while another one plays.
- `journeys redo preset-rename`: Undo, Redo and Revert by button and key; another name for a preset, with its rule.
- `journeys correction-late`: a slow AutoEq download, with an output added or the correction removed meanwhile.
- `journeys correction-import`, `correction-offline`: a download that arrives after a settings file took over; the search without a connection.
- `journeys drag-switch`, `cell-switch`, `morph-start`: a preset that loads from elsewhere while a point or a field is in use, and the first frame of the change.
- `journeys one-channel`: Everything and Game in the places that name the channel.
- `journeys import-skips`: a file with filters we have no band for, and one with no EQ in it.
- `journeys high-pass`: a band without a gain, in the table and on the graph.
- `journeys sonar-import sonar-none sonar-empty sonar-locked`: presets from Sonar: picked, added and undone; not installed (`?sonar=none`), none of one's own (`empty`), and a first try that fails (`locked`).
- `journeys preset-shared`: a preset saved again reaches every channel that plays it, and Undo takes it back there too.
- `journeys blind-tray ear-tray`: a test ends when the window goes to the tray, or on a pick from the tray. `window.probe` is the ear test's signal.
- `journeys signal-path`: every step between the app and the ears, with the EQ on and off. `journeys paste-preset`: a preset as text, and text that isn't one. `journeys game-presets`: the ones by kind of game.
- `journeys loud-preamp`: no advice about the preamp that Loud ignores.

## Gotchas

- With one virtual device the channel is called "Everything". It is "Game" once Media exists.
