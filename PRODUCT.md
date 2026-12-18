# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(A Tauri 2 desktop app for Windows; the UI is React in a WebView2 window with its own title bar.)

## Users

People leaving SteelSeries Sonar, found through GitHub: PC gamers with a headset (often an Arctis Nova Pro) who expect a Sonar-style mixer, EQ and clean mic, and who want it free and open source. They open the app between games or calls to switch a sound, drag an app onto a channel, or fix their mic, then close it to the tray; audio keeps running.

## Product Purpose

A free, open-source (AGPL) Sonar alternative for Windows. EQ that sits after the user's own Atmos/DTS, a Game/Media/Chat mixer with per-app routing, AutoEq headphone correction, an RNNoise-cleaned virtual mic through VB-CABLE, an Arctis Nova Pro plugin (battery, dial, OLED) and an MCP agent that can tune the sound. Success: a Sonar user switches and does not miss Sonar.

## Positioning

Works alongside the user's own spatial sound (Atmos, DTS, Windows Sonic) instead of replacing it, needs no SteelSeries account or GG, and is open source.

## Operating Context

- Lives in the tray; the window is opened briefly and closed again.
- Real devices: headsets, monitors over HDMI, laptop speakers, USB mics, VB-CABLE, the FreeSeries virtual devices (fxvad).
- Pages: Equalizer, Mixer, Presets, Devices, Mic, Plugins, Settings, Log, first-run Setup.
- Browser preview with mocked devices: `npx vite` in `app/` (query flags `?media`, `?fresh`, `?nocable`).

## Capabilities and Constraints

- Windows only. Dark title bar region is the app's own (minimize, maximize, close to tray).
- Every current feature and setting stays; behaviour is defined in `app/src/App.tsx` and `views.tsx`.
- Terms in use: channel (Game, Media, Chat), sound (a preset on a channel), correction (per-output AutoEq curve), output (what you listen on), virtual mic (FreeSeries Mic), Loud / Headroom, bypass.

## Brand Commitments

- Name: FreeSeries. Logo mark in `app/src/assets`.
- Voice: plain, short sentences that say what happens; no marketing tone inside the app.
- VB-CABLE attribution line on the Mic page stays (donationware terms).

## Evidence on Hand

No user counts, testimonials or press. Do not invent any.

## Product Principles

1. Audio never waits on the UI: the window can close at any moment and sound keeps going.
2. State tells the truth: what plays where, what is on, what failed.
3. Familiar to a Sonar user, without copying Sonar's look or assets.
4. Every control explains itself in one line where its effect is not obvious.
