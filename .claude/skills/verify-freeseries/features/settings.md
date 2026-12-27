# Settings file and tray panel

## How to get to it (user POV)

- Settings, Backup: Export and Import.
- Left click on the tray icon. Here it is a page of its own, `/?flyout`, fed by an app page in the same browser.

## Driving it with drive.mjs

- `journeys update`, `update-offline`, `update-newest`: every answer Check now can give, and a download that breaks off (`?update`, `?offline`).
- `journeys update-blocked`, `update-done`: the app comes back from an update as the old version, or the new one.
- `journeys shortcuts`: new keys, refused keys, taken keys, none, reset. `window.shortcuts` has the ones held.
- `journeys backup`: export, change something, a bad file, import, undo.
- `journeys files-late`: a file that is read slowly, with a change made meanwhile.
- `journeys unreadable`: stored settings that can't be parsed.
- `journeys lost-name`: `?lostname` takes Media's name away once.
- `journeys flyout`, `journeys flyout-stopped`: the panel at 320 px, its clicks arriving in an app page in an iframe.
- `journeys flyout-slider`: the panel's slider when it is let go.

## Gotchas

- `window.files` holds what was "saved" to Downloads.
- The preview can't prove the window: placing, showing and closing are `flyout.rs`. A hidden webview gets no resize events or frames, so anything the panel needs before it is shown must not wait for them.
