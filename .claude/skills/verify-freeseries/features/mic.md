# Microphone

Turn the cleaned-up mic on, or be told VB-CABLE is missing.

## Sub-features

- `mic-on` adds a microphone and switches it on: "Live in FreeSeries Mic".
- `mic-nocable` offers VB-CABLE and shows no switch. `mic-cable-fails` asks for a restart after it, `mic-cable-hidden` repairs one that Windows doesn't show.

## How to get to it (user POV)

- Mic in the sidebar. The tray menu also switches it (not reachable here).

## Driving it with drive.mjs

Preconditions: none for `mic-nocable`; `mic` starts audio first.

- `journeys mic`
- `journeys stuck`: a headset that is listed and won't open (`?stuck`, `window.unstick()`): the rail, both lists, the next mic, and back.
- `journeys mic-fails`: each reason the mic can fail, both window sizes, and that the page doesn't move.
- `journeys mic-agent`: an agent's mic EQ can be undone.
- `journeys mic-nocable`
- `journeys mic-preset`: a starting point for the EQ, one of its bands removed, and Undo.
- `journeys mic-even`: Even out loudness
- `journeys mic-hotkey mic-hotkey-none`: the shortcut (`window.hotkey("mic")`), its sounds, "Mic off" in the rail, a mic that won't open (`window.stick()`).
- `journeys mic-muted`: the headset's own mute (`window.muteMic(true)`) in the rail and on the page.

## Gotchas

- The mock's level and spectrum move with time; do not assert their values.
- `journeys mic-only-headset-off mic-blocked mic-picked`: the headset is off and its mic is the only one; Windows blocks every mic; a mic picked by hand.
