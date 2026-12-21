# Mixer

Channels with their own volume and EQ, and apps sorted onto them.

## Sub-features

- `mixer-add` adds the Media channel.
- `mixer-move` moves an app to another channel.
- `mixer-keep` remembers where the app was.

## How to get to it (user POV)

- Mixer in the sidebar. Move an app by dragging it, or focus it and press left or right.

## Driving it with drive.mjs

Preconditions: audio started.

- `journeys mixer`: `Add Media channel`, clicks Spotify, `key ArrowRight`, reloads with `?media`.

## Gotchas

- The mock forgets an added device on reload, so reload with `?media`.
