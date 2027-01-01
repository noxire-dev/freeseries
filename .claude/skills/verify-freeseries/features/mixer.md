# Mixer

Channels with their own volume and EQ, and apps sorted onto them.

## Sub-features

- `mixer-add` adds the Media or the Chat channel, in either order.
- `mixer-balance` chooses whether the balance sets Game against Media or Chat.
- `mixer-move` moves an app to another channel.
- `mixer-keep` remembers where the app was.

## How to get to it (user POV)

- Mixer in the sidebar. Move an app by dragging it, or focus it and press left or right.

## Driving it with drive.mjs

Preconditions: audio started.

- `journeys mixer`: `Add Media channel`, clicks Spotify, `key ArrowRight`, reloads with `?media`.
- `journeys save-drag`: how often a fader drag is saved, and that its last step always is.
- `journeys apps-fail`: the app list fails (`apps.fail(true)`) and works again.
- `journeys stray`: an app's own setting plays it into another channel.
- `journeys refused`: Windows won't move an app (`apps.keep("Spotify")`), and lets it go again (`apps.free("Spotify")`).
- `journeys add-leave`: the Mixer is left while a channel installs, and while one fails.
- `journeys arrows-twice`: two quick arrow keys on an app, with a slow Windows (`apps.slow(200)`).
- `journeys chat-first balance-with`: Chat without Media, and the balance choice in the Mixer and on the plugin page.
- `journeys fader-scale`: the fader's own numbers, what the balance takes off, and all meters ending on one line in three window sizes.
- `journeys channel-remove`: a channel taken away in Devices: asked first, refused by Windows, then gone.
- `journeys balance-alone`: a balance whose other channel is gone takes nothing off.
- `journeys default-elsewhere default-moved`: Windows' default moves away (`windowsPlays(false)`): the rail, the notice, its button, and that nothing moves.
- `journeys move-stopped`: an app moved while audio is stopped, and where it is through the next start.

## Gotchas

- The mock forgets an added device on reload, so reload with `?media`, `?chat` or `?media&chat`.
