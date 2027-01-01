# Outputs and start

Pick what you listen on and start audio.

## Sub-features

- `setup` is the first start on a PC without the device: install, choose, start (`?fresh`).
- `start-add` adds outputs in order of preference.
- `start-run` starts audio; the sidebar says "Playing on <device>".
- `start-restore` comes back playing after a reload.

## How to get to it (user POV)

- A fresh profile opens on Devices. Later: the Devices page, or the status block at the foot of the sidebar.

## Driving it with drive.mjs

Preconditions: fresh profile.

- `journeys setup`: the whole first start in the mock. The real one, driver included, runs in CI (`tools/fresh-pc`).
- `journeys start`: clicks `Add` twice, then `Start`. Expect `button.status::Playing on`, the Mixer's Output strip, and the same status after `go /`.

- `journeys start-still`: Start keeps its place while outputs are added, and no remove button lands under the pointer.
- `journeys setup-leave`: the page is left while the driver installs, and right after Start; Windows still ends up on FreeSeries.
- `journeys start-plays-on`: reloading while audio runs never tells the engine to stop, and Stop still does.
- `journeys stuck-only none-on`: the only output won't open, and none is on: the rail, Devices, no error codes, nothing moves.
- `journeys hidden-polls`: Setup and Devices don't ask Windows anything while hidden.
- `journeys setup-again`: setup a second time shows, and keeps, what "Start with Windows" is set to.
- `journeys picker-once picked-says`: the headphone search opens only when asked for, and an output picked by hand is said to overrule the order.

## Gotchas

- `button.link::Add` is always the first device still not added.
- `journeys list-late-ours tray-problems tray-none-on readd-picked`: our own device listed late, the tray panel when something is wrong, a picked output removed and added again.
