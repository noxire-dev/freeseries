export const app = {
  // The UI alone: main.tsx picks the mock backends outside Tauri, so no audio is touched.
  // Vite's configured port 1420 is strict and `tauri dev` uses it, so take a free one.
  start: ({ root, serve }) => serve("npx vite --port 0 --strictPort false", `${root}app`),
  ready: "button.nav",
  size: [1040, 700], // tauri.conf.json
};

// A fresh profile lands on Devices. Add the first two outputs and start.
// With one virtual device the channel is called "Everything"; it becomes "Game" once Media exists.
const playing = ["go /", "click button.link::Add", "click button.link::Add", "click button.button-primary::Start", "see button.status::Playing on"];

export const journeys = {
  start: [...playing, "see section[aria-label=\"Output\"]", "shot start-mixer", "go /", "see button.status::Playing on"],
  preset: [...playing, "click button.nav::Everything", "click button.preset-trigger", "see [role=dialog]", "shot preset-picker",
    "click button.preset-row::Footsteps", "see .preset-trigger-name::Footsteps", "shot preset-loaded",
    "go /", "see button.nav::Footsteps"],
  "eq-off": [...playing, "click button.nav::Everything", "click button[role=radio]::EQ off", "see button.status::Playing, EQ off",
    "see button.nav::EQ off", "shot eq-off", "click button[role=radio]::EQ on", "see button.status::Playing on"],
  mixer: [...playing, "click button::Add Media channel", "see section[aria-label=\"Media channel\"]",
    "click li.app[aria-label^=\"Spotify\"]", "key ArrowRight", "see li.app[aria-label^=\"Spotify, in Media\"]", "shot mixer-moved",
    // ?media: the mock forgets the added device on reload; the app's own assignment must survive.
    "go /?media", "see li.app[aria-label^=\"Spotify, in Media\"]"],
  mic: [...playing, "click button.nav::Mic", "click button.link::Add", "click input[aria-label=\"Mic on\"]",
    "see .toolbar-switch::Live in FreeSeries Mic", "shot mic-live"],
  // Pinning the second mic with switching off used to leave "Only the first one is used." on the page.
  "mic-pinned": [...playing, "click button.nav::Mic", "click button.link::Add", "click button.link::Add", "click input[aria-label=\"Mic on\"]", "see .toolbar-switch::Live in FreeSeries Mic",
    "click .group-below input[role=switch]",
    "see .hint::Only Arctis Nova Pro Wireless is used", "click button.link::Use this", "see .hint::Only Realtek(R) Audio is used", "shot mic-pinned"],
  // The mock never added the Chat device, so this step could not be seen without the real driver.
  chat: [...playing, "click button::Add Media channel", "see section[aria-label=\"Media channel\"]", "click button::Add Chat channel", "shot chat-waiting",
    "see section[aria-label=\"Chat channel\"]", "shot chat-added"],
  // Chat used to be offered only after Media. Alone, it is the other side of the balance.
  "chat-first": [...playing, "see button::Add Media channel", "click button::Add Chat channel", "shot chat-first-waiting", "see section[aria-label=\"Chat channel\"]",
    "see button::Add Media channel", "see input[aria-label=\"Game and Chat balance\"]", "shot chat-first"],
  // With both, the user picks which one the slider and the ChatMix dial set against Game, in either place.
  "balance-with": ["go /?media&chat", ...playing.slice(1), "see input[aria-label=\"Game and Chat balance\"]", "shot balance-chat",
    "click .crossfade button[role=radio]::Media", "see input[aria-label=\"Game and Media balance\"]", "shot balance-media",
    "click button.nav::Plugins", "click button.row-link", "see .row .segmented button[aria-checked=true]::Media", "shot balance-plugin",
    "click .row .segmented button::Chat", "click button.nav::Mixer", "see input[aria-label=\"Game and Chat balance\"]",
    "go /?media&chat", "see input[aria-label=\"Game and Chat balance\"]"],
  // Panel 2026-12-22. Saving over a preset, and deleting one, lost it without a word.
  "preset-safety": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "see .preset-trigger-name::Bass boost",
    "click button.preset-trigger", "click input[aria-label=\"Preset name\"]", "type Mine", "click .row-form button::Save", "see button.preset-row::Mine",
    "click .device-rule input", "see .device-rule::Load Mine",
    "click button.preset-row::Footsteps", "click button.preset-trigger", "click input[aria-label=\"Preset name\"]", "type mine", "see .popover .hint::You already have “Mine”", "shot preset-replace",
    "click .row-form button::Replace", "see .popover .notice::Replaced “Mine”", "click .popover .notice button::Undo", "gone .popover .notice", "see button.preset-trigger::Footsteps",
    "click button[aria-label=\"Delete Mine\"]", "see .popover .notice::Deleted “Mine”", "gone button.preset-row::Mine", "shot preset-deleted",
    "key Enter", "see button.preset-row::Mine",
    "click button[aria-label=\"Delete Mine\"]", "key Escape", "click button.nav::Devices", "gone .row small::Loads Mine"],
  "preset-own": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "click button.preset-trigger",
    "click input[aria-label=\"Preset name\"]", "type A name nobody should type but somebody will anyway, 60 lo", "click .row-form button::Save", "inview .row-form button", "inview .popover .icon-button", "shot long-name",
    "key Escape", "click button.nav::Mixer", "inview .strip-out", "shot long-mixer", "click button.nav::Everything",
    "click input[aria-label=\"Band 1 gain\"]", "type 3", "click button.preset-trigger", "click .popover > button::Save changes", "see .preset-trigger-name::60 lo", "gone .preset-trigger-name::(edited)"],
  // Picking a preset in the Mixer used to throw you onto the channel's page.
  "mixer-preset": ["go /?media&chat", ...playing.slice(1), "click section[aria-label=\"Chat channel\"] .preset-trigger", "see [role=dialog][aria-label=\"Presets for Chat\"]", "inview .popover", "shot mixer-picker",
    "click button.preset-row::Footsteps", "gone .popover", "see h2.toolbar-title::Mixer", "see section[aria-label=\"Chat channel\"] .preset-trigger:focus", "see section[aria-label=\"Chat channel\"] .preset-trigger::Footsteps", "see section[aria-label=\"Game channel\"] .preset-trigger::Flat",
    "key Enter", "see .popover", "key Escape", "gone .popover", "see section[aria-label=\"Chat channel\"] .preset-trigger:focus",
    "click section[aria-label=\"Media channel\"] .preset-trigger", "see [role=dialog][aria-label=\"Presets for Media\"]", "click .strip-plate::Game", "gone .popover"],
  // A preset for one app: loads when it opens, goes back when it closes, also after a restart in between.
  "app-preset": ["go /?media&chat", "call apps.close('VALORANT-Win64-Shipping')", ...playing.slice(1),
    "click section[aria-label=\"Game channel\"] .preset-trigger", "click button.preset-row::Bass boost",
    "call apps.open('VALORANT-Win64-Shipping')", "see li.app::VALORANT", "wait 2500", "click section[aria-label=\"Game channel\"] .preset-trigger", "click button.preset-row::Footsteps",
    "click section[aria-label=\"Game channel\"] .preset-trigger", "pick .app-rule-form select >> VALORANT-Win64-Shipping", "shot app-rule-form", "click .app-rule-form button", "see .app-rules li::VALORANT", "shot app-rule",
    "click button.preset-row::Bass boost", "see li.app::Loads Footsteps", "shot app-rule-mixer",
    "call apps.close('VALORANT-Win64-Shipping')", "gone li.app::VALORANT", "wait 11000",
    "call apps.open('VALORANT-Win64-Shipping')", "wait 5200", "see section[aria-label=\"Game channel\"] .preset-trigger::Footsteps", "shot app-open",
    "go /?media&chat", "see section[aria-label=\"Game channel\"] .preset-trigger::Footsteps",
    "call apps.close('VALORANT-Win64-Shipping')", "wait 11000", "see section[aria-label=\"Game channel\"] .preset-trigger::Bass boost", "shot app-closed",
    "click section[aria-label=\"Game channel\"] .preset-trigger", "click button[aria-label=\"Load nothing for VALORANT-Win64-Shipping\"]", "gone .app-rules"],
  // Windows' spatial sound per channel. The mock has Atmos on Game and on the monitor, and its DTS trial has ended.
  spatial: ["go /?media&chat", ...playing.slice(1), "value select[aria-label=\"Spatial sound for Media\"] >> off", "see .strip-twice", "shot spatial-twice",
    "click .strip-twice", "see .notice button::Turn it off", "shot spatial-devices", "click .notice button::Turn it off for Odyssey G65B", "gone .notice button::Turn it off", "click button.nav::Mixer", "see .strip-out .strip-correction::Spatial off",
    "pick select[aria-label=\"Spatial sound for Media\"] >> Windows Sonic", "wait 600", "value select[aria-label=\"Spatial sound for Media\"] >> {B53D940C-B846-4831-9F76-D102B9B725A0}", "shot spatial-media",
    "pick select[aria-label=\"Spatial sound for Game\"] >> DTS Headphone:X", "see .notice::isn't licensed", "value select[aria-label=\"Spatial sound for Game\"] >> {1459AC38-3875-49BF-BB59-0FE80F4D395D}", "shot spatial-license", "inview .strip-foot .mute",
    "click .notice-float button[aria-label=Close]", "gone .notice-float", "pick select[aria-label=\"Spatial sound for Game\"] >> DTS Headphone:X", "see .notice::isn't licensed",
    "pick select[aria-label=\"Spatial sound for Game\"] >> Spatial off", "gone .notice::isn't licensed"],
  "spatial-none": ["go /?media&chat&sonic", ...playing.slice(1), "value select[aria-label=\"Spatial sound for Game\"] >> off", "see .strip-out .strip-correction::Spatial off", "shot spatial-none"],
  // Full screen: the strips fill the window, up to its padding, and their feet line up.
  "mixer-big": ["go /?media", ...playing.slice(1), "size 2549x1386", "wait 300",
    "call (() => { const at = (s) => document.querySelector(s).getBoundingClientRect(); const out = at('.strip-out'), foot = at('.console-foot'); if (innerWidth - out.right > 40 || innerHeight - foot.bottom > 40) throw new Error(`the mixer ends at ${out.right}x${foot.bottom} in ${innerWidth}x${innerHeight}`); const tops = [...document.querySelectorAll('.strip-foot')].map((e) => Math.round(e.getBoundingClientRect().top)); if (new Set(tops).size > 1) throw new Error(`feet at ${tops}`); })()",
    "shot mixer-2549", "size 1920x1040", "wait 300", "inview .strip-out .strip-foot", "inview .console-foot", "shot mixer-1920"],
  "spatial-app": ["go /?media&chat", ...playing.slice(1), "click section[aria-label=\"Game channel\"] .preset-trigger", "pick .app-rule-form select >> VALORANT-Win64-Shipping", "click .app-rule-form button",
    "pick select[aria-label=\"Spatial sound for VALORANT-Win64-Shipping\"] >> Spatial off", "pick select[aria-label=\"Preset for VALORANT-Win64-Shipping\"] >> Same preset", "shot spatial-rule", "key Escape",
    "value select[aria-label=\"Spatial sound for Game\"] >> off", "see li.app::Loads Spatial off", "shot spatial-app",
    "call apps.close('VALORANT-Win64-Shipping')", "wait 11500", "value select[aria-label=\"Spatial sound for Game\"] >> {1459AC38-3875-49BF-BB59-0FE80F4D395D}"],
  undo: [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Footsteps", "wait 500",
    "click button[aria-label=\"Select band 5\"]", "click button[aria-label=\"Remove band 5\"]", "gone button[aria-label=\"Select band 5\"]", "key Ctrl+z", "see button[aria-label=\"Select band 5\"]",
    "click button::Undo", "see .preset-trigger-name::Flat", "see button:disabled::Undo", "shot undone"],
  // What the field shows can be typed into it; Escape means no.
  typing: [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Footsteps", "wait 500",
    "click input[aria-label=\"Band 2 frequency\"]", "wait 100", "type 1.2k", "key Enter", "value input[aria-label=\"Band 2 frequency\"] >> 1.2 kHz", "wait 800", "type 700", "key Escape", "value input[aria-label=\"Band 2 frequency\"] >> 1.2 kHz", "shot typed"],
  "balance-keys": ["go /?media&chat", ...playing.slice(1), "click .crossfade input", "key ArrowRight", "key ArrowRight", "value .crossfade input >> 0.1", "key ArrowLeft", "key ArrowLeft", "value .crossfade input >> 0",
    "click li.app::Discord", "key ArrowRight", "see li.app[aria-label^=\"Discord, in Media\"]:focus", "shot app-focus", "key ArrowRight", "see li.app[aria-label^=\"Discord, in Chat\"]:focus"],
  "output-back": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Footsteps", "click button.preset-trigger", "click .device-rule input", "key Escape",
    "click button.nav::Devices", "see .row small::Loads Footsteps", "click button[aria-label^=\"Remove Odyssey\"]", "gone .row small::Loads Footsteps",
    "click .group-below button.link::Add", "see .row small::Loads Footsteps", "shot output-back"],
  muted: [...playing, "click button[aria-label=\"Mute Everything\"]", "see button.nav::Muted", "click button.nav::Everything", "see .eq-notice::is muted", "shot muted", "click .eq-notice button::Unmute it", "gone .eq-notice .notice"],
  // The mic is live whether or not anything plays: "Stopped" alone read as "nobody hears me".
  "mic-alone": ["go /", "click button.nav::Mic", "click button.link::Add", "see input[role=switch]:disabled", "click input[aria-label=\"Mic on\"]", "see button.status::Mic live", "see button.status::Playback stopped", "shot mic-alone",
    "click input[aria-label=\"Mic on\"]", "see .mic-level .hint::hear silence", "gone button.status::Mic live"],
  "mic-nocable": ["go /?nocable", "click button.nav::Mic", "see button::Get VB-CABLE", "gone .toolbar-switch", "shot mic-nocable"],
  // Long pages have failed to scroll, and clicks have been swallowed, before.
  log: ["go /", "click button.nav::Settings", "click button.button::View log", "see h2.toolbar-title::Log", "shot log"],
};
