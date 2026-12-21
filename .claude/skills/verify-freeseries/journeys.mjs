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
  "mic-nocable": ["go /?nocable", "click button.nav::Mic", "see button::Get VB-CABLE", "gone .toolbar-switch", "shot mic-nocable"],
  // Long pages have failed to scroll, and clicks have been swallowed, before.
  log: ["go /", "click button.nav::Settings", "click button.button::View log", "see h2.toolbar-title::Log", "shot log"],
};
