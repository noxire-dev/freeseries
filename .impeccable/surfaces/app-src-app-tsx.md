---
version: 1
slug: "app-src-app-tsx"
primary_target: "app/src/App.tsx"
related_targets: ["app/src/views.tsx","app/src/styles.css","app/src/EqGraph.tsx"]
---

Scope: the whole FreeSeries app window (all pages). Mode: Operate.
Audience: Sonar switchers, gamers with a headset, opening the window briefly between games or calls.
Task: switch a channel's sound, tune its EQ, route apps, fix the mic, pick outputs.
Constraints: every existing feature and setting stays; Windows WebView2; own title bar.

## Direction contract

THESIS: The app as a record sleeve for sound: matte black, hairline rules, and the audio itself drawn as stacked white lines. It refuses the category's grey rounded cards with one accent.

OWN-WORLD: Ground #0b0b0b, hairlines #202020/#2c2c2c, ink #f2f2f2, dim #9a9a9a. Each channel owns one hue everywhere it appears: Game #ff6a3d, Media #3dd6ff, Chat #c3ff3d; Mic uses the Chat hue's sibling. No cards, no shadows, square corners; sections divided by 1px rules. Small tracked caps for labels; Segoe UI Variable, tabular figures; four size steps.

STORY: A Sonar user sees Mixer, then one page per channel (Game, Media, Chat) and Mic, each with the same anatomy: preset picker, EQ, its own controls. Presets live inside the channel page, not on a separate tab. They switch a sound or drag a band and close to tray.

FIRST VIEWPORT: Left rail: wordmark with the three channel colour codes, Mixer, the channel pages each with its colour square, Mic, Devices, Plugins; Settings and the playing-on block at the bottom. Main: a 56px bar with the page title, the preset picker and the page's toggles; below it the work area on one 12-column grid with a fixed content width shared by every page.

FORM: Catalog Sleeve (Factory Records sleeve world), dealt challenger, chosen by the user over the assigned direction. seed:a942251f22a1a80f. Signature move: the live spectrum drawn as the last seconds of sound, stacked hairlines receding behind the curve (the pulsar plot), on the channel pages and the Mic page.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

APPROVED REFERENCE: .impeccable/mocks/proto/sleeve.html (render: .impeccable/review/proto-sleeve.png), picked by the user on 2026-12-18 ("the sleve is sick looking"), with the ask to make the menus consistent: presets live in the channel page, not a tab of their own.
