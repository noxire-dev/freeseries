export const app = {
  // The UI alone: main.tsx picks the mock backends outside Tauri, so no audio is touched.
  // Vite's configured port 1420 is strict and `tauri dev` uses it, so take a free one.
  start: ({ root, serve }) => serve("npx vite --port 0 --strictPort false", `${root}app`),
  ready: "button.nav, .flyout button",
  size: [1040, 700], // tauri.conf.json
};

// A fresh profile lands on Devices. Add the first two outputs and start.
// With one virtual device the channel is called "Everything"; it becomes "Game" once Media exists.
const playing = ["go /", "click button.link::Add", "click button.link::Add", "click button.button-primary::Start", "see button.status::Playing on"];

// What a click in the tray sends, while a page is open.
const tray = (id) => `call window.dispatchEvent(new StorageEvent("storage", { key: "freeseries.preview.pick", newValue: ${JSON.stringify(JSON.stringify({ id }))} }))`;
// The window goes to the tray, and comes back.
const hidden = (on) => `call (() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => ${on} }); document.dispatchEvent(new Event("visibilitychange")); })()`;
// A chosen file isn't read until window.arrive() is called.
const slowFiles = "call (() => { const read = File.prototype.text; File.prototype.text = async function () { await new Promise((go) => (window.arrive = go)); return read.call(this); }; })()";
// On a Mac none of the words for Windows may be on the page, its tooltips and labels included.
const mac = `call (() => { const word = document.body.outerHTML.match(/Windows|VB-CABLE|FxSound|FreeSeries Mic|taskbar|\\btray\\b|\\bPC\\b|Atmos|DTS|spatial|Ctrl/); if (word) throw new Error(\`"\${word[0]}" on a Mac: \${document.body.outerHTML.slice(word.index - 80, word.index + 80)}\`); })()`;
const macPlaying = ["go /?mac", "click button.link::Add", "click button.link::Add", "click button.button-primary::Start", "see button.status::Playing on", "see button.status::AirPods Pro (2)"];
// The analyser: how often it was painted in 400 ms, and whether anything is on it.
const analyser = (test) => `call (async () => { const at = document.querySelector("canvas.analyser"), g = at.getContext("2d"), clear = g.clearRect; let paints = 0; g.clearRect = function (...a) { paints++; return clear.apply(this, a); }; await new Promise((r) => setTimeout(r, 400)); delete g.clearRect; const drawn = g.getImageData(0, 0, at.width, at.height).data.some((v) => v); if (!(${test})) throw new Error(\`\${paints} paints, \${drawn ? "something" : "nothing"} on it\`); })()`;
// The app in a frame beside the tray panel stands in for the hidden main window.
const appBeside = "call new Promise((done) => { const f = document.createElement('iframe'); f.src = '/?media&chat'; f.style.cssText = 'position:fixed;left:2000px;width:1040px;height:700px'; f.onload = () => setTimeout(done, 800); document.body.append(f); })";
const setRange = "const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, wait = (ms) => new Promise((r) => setTimeout(r, ms));";

// A page change without the driver's waiting.
const nav = (to) => `call [...document.querySelectorAll("button.nav")].find((b) => b.textContent.includes(${JSON.stringify(to)})).click()`;
// AutoEq answers with two headphones; their curves wait for window.one() and window.two().
const autoEq = "call (() => { const real = window.fetch; window.fetch = (url, o) => { url = String(url); if (url.endsWith('INDEX.md')) return Promise.resolve(new Response('- [Arctis One](./x/Arctis%20One) by x\\n- [Arctis Two](./x/Arctis%20Two) by x')); if (url.includes('ParametricEQ')) return new Promise((r) => (window[url.includes('One') ? 'one' : 'two'] = () => r(new Response('Preamp: -3 dB\\nFilter 1: ON PK Fc 1000 Hz Gain 3 dB Q 1')))); return real(url, o); }; })()";
// How often Windows was asked for its default output in 3.5 s.
const asks = (test) => `call (async () => { const from = window.defaultAsked; await new Promise((r) => setTimeout(r, 3500)); const n = window.defaultAsked - from; if (!(n ${test})) throw new Error(\`asked \${n} times\`); })()`;
const noCodes = "call (() => { const bad = document.body.innerText.match(/0x[0-9A-F]{8}|did not answer/i); if (bad) throw new Error(`on the screen: ${bad[0]}`); })()";

// Where the Mic page's EQ begins: a message above it must not push it down.
const still = "call (() => { const at = [...document.querySelectorAll('.page h2')].find((h) => h.textContent === 'Mic EQ').getBoundingClientRect().top, size = 'at' + innerWidth; window[size] ??= at; if (at !== window[size]) throw new Error(`the EQ moved from ${window[size]} to ${at}`); })()";

// Playing, and the voice goes out over the headset's mic with a second one behind it. All of it saved.
const live = [...playing, "click button.nav::Mic", "click button.link::Add", "click button.link::Add", "click input[aria-label=\"Mic on\"]", "see button.status::Mic live", "wait 700"];
const boxes = "[...document.querySelectorAll('.nav, .status, main h2, main .row, main .actions, main .step, main .strip-col')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); }).join(' ')";

export const journeys = {
  start: [...playing, "see section[aria-label=\"Output\"]", "shot start-mixer", "go /", "see button.status::Playing on"],
  // A stranger's first minute: install the device, take what Windows plays on, start. Then no more setup.
  setup: ["go /?fresh", "see h3::Install the FreeSeries audio device", "shot setup-1", "click button::Install", "see .step.is-done::Installed as", "see .choice small::in use now", "shot setup-2",
    "size 860x600", "wait 300", "shot setup-2-small", "size 1040x700", "click button::Start", "see .step.is-done::Playing on", "shot setup-3", "click button::Open the Mixer", "see button.status::Playing on"],
  // The download breaks off the first time in the mock: the version you have stays, and Update is there again.
  update: ["go /?update", ...playing.slice(1), "click button.nav::Settings", "click button::Check now", "see .row small::9.9.9 is out", "see button.nav::Update", "shot update-found",
    "click button.button-primary::Update", "see .row small::Downloading", "shot update-loading", "see .row small::The download broke off. Check your connection, then press Update again.", "gone .page .notice", "shot update-failed", "size 860x600", "wait 300", "shot update-failed-small"],
  "update-offline": ["go /?offline", "click button.nav::Settings", "click button::Check now", "see .row small::No answer from GitHub", "gone .page .notice", "shot update-offline"],
  "update-newest": ["go /", "click button.nav::Settings", "click button::Check now", "see .row small::This is the newest version", "gone button.button-primary::Update", "shot update-newest"],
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
    "click button.tool::Auto-load", "click .device-rule input", "see .device-rule::Load Mine", "see button.tool::this output",
    "click button.preset-trigger", "click button.preset-row::Footsteps", "click button.preset-trigger", "click input[aria-label=\"Preset name\"]", "type mine", "see .popover .hint::You already have “Mine”", "shot preset-replace",
    "click .row-form button::Replace", "see .popover .notice::Replaced “Mine”", "click .popover .notice button::Undo", "gone .popover .notice", "see button.preset-trigger::Footsteps",
    "click button[aria-label=\"Delete Mine\"]", "see .popover .notice::Deleted “Mine”", "gone button.preset-row::Mine", "shot preset-deleted",
    "key Enter", "see button.preset-row::Mine",
    "click button[aria-label=\"Delete Mine\"]", "key Escape", "click button.nav::Devices", "gone .row small::Loads Mine"],
  // The built-in presets can go. The one in use stays, one's own stay, and the choice survives a restart.
  "preset-hide": [...playing, "click button.nav::Everything", "click button.preset-trigger", "shot presets-shown", "click button.preset-row::Bass boost", "click button.preset-trigger",
    "click button[aria-label=\"Hide built-in presets\"]", "gone button.preset-row::Footsteps", "see button.preset-row::Bass boost", "shot presets-hidden-in-use",
    "click button.preset-row::Flat", "click button.preset-trigger", "gone button.preset-row::Bass boost", "inview .popover", "shot presets-hidden",
    "click input[aria-label=\"Preset name\"]", "type Mine", "click .row-form button::Save", "see button.preset-row::Mine", "shot presets-own",
    "size 860x600", "wait 300", "shot presets-small", "go /", "click button.nav::Everything", "click button.preset-trigger", "see button.preset-row::Mine", "gone button.preset-row::Footsteps", "click button.tool::Compare blind",
    "call (() => { const names = [...document.querySelector('select[aria-label=\"First preset\"]').options].map((o) => o.text).join(); if (names !== 'Flat,Mine') throw new Error(`compare offers ${names}`); })()",
    "click button.preset-trigger", "click button[aria-label=\"Show built-in presets\"]", "see button.preset-row::Footsteps"],
  "preset-own": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "click button.preset-trigger",
    "click input[aria-label=\"Preset name\"]", "type A name nobody should type but somebody will anyway, 60 lo", "click .row-form button::Save", "inview .row-form button", "inview .popover .icon-button", "shot long-name",
    "key Escape", "click button.nav::Mixer", "inview .strip-out", "shot long-mixer", "click button.nav::Everything",
    "click input[aria-label=\"Band 1 gain\"]", "type 3", "click button.preset-trigger", "click .popover > button::Save changes", "see .preset-trigger-name::60 lo", "gone .preset-trigger-name::(edited)"],
  // Picking a preset in the Mixer used to throw you onto the channel's page.
  "mixer-preset": ["go /?media&chat", ...playing.slice(1), "click section[aria-label=\"Chat channel\"] .preset-trigger", "see [role=dialog][aria-label=\"Presets for Chat\"]", "inview .popover", "gone .popover input", "gone .popover .icon-button", "inview .popover-foot button", "shot mixer-picker",
    "click button.preset-row::Footsteps", "gone .popover", "see h2.toolbar-title::Mixer", "see section[aria-label=\"Chat channel\"] .preset-trigger:focus", "see section[aria-label=\"Chat channel\"] .preset-trigger::Footsteps", "see section[aria-label=\"Game channel\"] .preset-trigger::Flat",
    "key Enter", "see .popover", "key Escape", "gone .popover", "see section[aria-label=\"Chat channel\"] .preset-trigger:focus",
    "click section[aria-label=\"Media channel\"] .preset-trigger", "see [role=dialog][aria-label=\"Presets for Media\"]", "click .strip-plate::Game", "gone .popover"],
  // The rest of it is one button away, on the channel's page: three tools, one open at a time.
  "preset-tools": ["go /?media&chat", ...playing.slice(1), "click section[aria-label=\"Media channel\"] .preset-trigger", "click .popover-foot button::Edit the Media EQ", "see h2.toolbar-title::Media", "gone .popover", "shot tools-flat",
    "click button.tool::Auto-load", "see .popover h3::On this output", "inview .popover", "shot tools-rules", "click button.tool::Compare blind", "see .compare-form", "gone .device-rule", "inview .popover", "shot tools-compare",
    "click button.tool::Import or copy", "inview .popover", "shot tools-import", "key Escape", "gone .popover", "see button.tool:focus::Import or copy",
    "click button.preset-trigger", "click button.preset-row::Footsteps", "wait 500", "shot tools-bands", "size 860x600", "wait 300", "inview .eq-tools", "click button.tool::Auto-load", "inview .popover", "shot tools-small"],
  // A preset for one app: loads when it opens, goes back when it closes, also after a restart in between.
  "app-preset": ["go /?media&chat", "call apps.close('VALORANT-Win64-Shipping')", ...playing.slice(1),
    "click section[aria-label=\"Game channel\"] .preset-trigger", "click button.preset-row::Bass boost",
    "call apps.open('VALORANT-Win64-Shipping')", "see li.app::VALORANT", "wait 5200", "click section[aria-label=\"Game channel\"] .preset-trigger", "click button.preset-row::Footsteps",
    "click section[aria-label=\"Game channel\"] .preset-trigger", "click .popover-foot button", "click button.tool::Auto-load", "pick .app-rule-form select >> VALORANT-Win64-Shipping", "shot app-rule-form", "click .app-rule-form button", "see .app-rules li::VALORANT", "shot app-rule",
    "click button.nav::Mixer", "click section[aria-label=\"Game channel\"] .preset-trigger", "click button.preset-row::Bass boost", "see li.app::Loads Footsteps", "shot app-rule-mixer",
    "call apps.close('VALORANT-Win64-Shipping')", "gone li.app::VALORANT", "wait 11000",
    "call apps.open('VALORANT-Win64-Shipping')", "wait 5200", "see section[aria-label=\"Game channel\"] .preset-trigger::Footsteps", "shot app-open",
    "go /?media&chat", "see section[aria-label=\"Game channel\"] .preset-trigger::Footsteps",
    "call apps.close('VALORANT-Win64-Shipping')", "wait 11000", "see section[aria-label=\"Game channel\"] .preset-trigger::Bass boost", "shot app-closed",
    "click button.nav::Game", "see button.tool small::1 app", "click button.tool::Auto-load", "click button[aria-label=\"Load nothing for VALORANT-Win64-Shipping\"]", "gone .app-rules"],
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
  "spatial-app": ["go /?media&chat", ...playing.slice(1), "click section[aria-label=\"Game channel\"] .preset-trigger", "click .popover-foot button", "click button.tool::Auto-load", "pick .app-rule-form select >> VALORANT-Win64-Shipping", "click .app-rule-form button",
    "pick select[aria-label=\"Spatial sound for VALORANT-Win64-Shipping\"] >> Spatial off", "pick select[aria-label=\"Preset for VALORANT-Win64-Shipping\"] >> Same preset", "shot spatial-rule", "key Escape", "click button.nav::Mixer",
    "value select[aria-label=\"Spatial sound for Game\"] >> off", "see li.app::Loads Spatial off", "shot spatial-app",
    "call apps.close('VALORANT-Win64-Shipping')", "wait 11500", "value select[aria-label=\"Spatial sound for Game\"] >> {1459AC38-3875-49BF-BB59-0FE80F4D395D}"],
  undo: [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Footsteps", "wait 500",
    "click button[aria-label=\"Select band 5\"]", "click button[aria-label=\"Remove band 5\"]", "gone button[aria-label=\"Select band 5\"]", "key Ctrl+z", "see button[aria-label=\"Select band 5\"]",
    "click button::Undo", "see .preset-trigger-name::Flat", "see button:disabled::Undo", "shot undone"],
  // Undo, Redo and Revert, by button and key: what was loaded, then one changed band.
  redo: [...playing, "click button.nav::Everything", "see button:disabled::Undo", "see button:disabled::Redo", "see button:disabled::Revert", "click button.preset-trigger", "click button.preset-row::Footsteps", "wait 500",
    "click button[aria-label=\"Select band 5\"]", "click button[aria-label=\"Remove band 5\"]", "see .preset-trigger-name::Footsteps (edited)", "shot redo-edited", "key Ctrl+z", "see button[aria-label=\"Select band 5\"]", "key Ctrl+y", "gone button[aria-label=\"Select band 5\"]", "see button:disabled::Redo",
    "click button::Undo", "see button[aria-label=\"Select band 5\"]", "click button::Redo", "gone button[aria-label=\"Select band 5\"]",
    "click button::Revert", "see button[aria-label=\"Select band 5\"]", "gone .preset-trigger-name::(edited)", "see button:disabled::Revert", "click button::Undo", "see .preset-trigger-name::Footsteps (edited)", "size 860x600", "wait 300", "shot redo-small"],
  // Another name for a preset: the channel on it, its rule and the sidebar go along. Escape keeps the old one, and the menu open.
  "preset-rename": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "click button.preset-trigger", "click input[aria-label=\"Preset name\"]", "type Mine", "click .row-form button::Save",
    "click .eq-tools button::Auto-load", "click .device-rule .switch", "key Escape",
    "click button.preset-trigger", "click button[aria-label=\"Rename Mine\"]", "type footsteps", "see .popover .hint::belongs to a built-in preset", "see button:disabled::Rename", "shot preset-rename", "key Escape", "see button.preset-row::Mine",
    "click button[aria-label=\"Rename Mine\"]", "type Loud nights", "key Enter", "see button.preset-row::Loud nights", "gone button.preset-row::Mine", "see .preset-trigger-name::Loud nights", "see button.nav::Loud nights", "key Escape",
    "click .eq-tools button::Auto-load", "see .device-rule::Load Loud nights whenever", "see .device-rule .switch:checked", "go /", "see button.nav::Loud nights"],
  // Said once at 20 % and once at 10 %, not again when the headset comes back, and not at all when switched off.
  "battery-low": [...playing, "call window.headsetSays({ battery: 0.5 })", "call window.headsetSays({ battery: 0.125 })", "wait 100", "call window.headsetSays({ online: false, battery: null })", "wait 100", "call window.headsetSays({ online: true, battery: 0.125 })", "wait 100",
    "call (() => { if (window.notified?.join() !== 'Arctis Nova Pro Wireless: 13 % battery left.') throw new Error(`said ${window.notified}`); })()",
    "click button.nav::Plugins", "click button.row-link", "see .row::Warn me when the battery is low", "shot battery-warning", "call [...document.querySelectorAll('label.row')].find((l) => l.textContent.includes('battery is low')).querySelector('input').click()",
    "call window.headsetSays({ battery: 0.05 })", "wait 100", "call (() => { if (window.notified.length !== 1) throw new Error(`said ${window.notified}`); })()"],
  // A starting point for the mic's EQ; a changed one is nobody's preset, and Undo has the way back.
  "mic-preset": [...live, "value select[aria-label=\"Mic EQ preset\"] >> Flat", "pick select[aria-label=\"Mic EQ preset\"] >> Clear voice: easier to follow in a call", "value select[aria-label=\"Mic EQ preset\"] >> Clear voice", "wait 500", "shot mic-preset",
    "click button[aria-label=\"Select band 4\"]", "click button[aria-label=\"Remove band 4\"]", "value select[aria-label=\"Mic EQ preset\"] >> ", "click button::Undo", "value select[aria-label=\"Mic EQ preset\"] >> Clear voice", "size 860x600", "wait 300", "shot mic-preset-small"],
  // What the field shows can be typed into it; Escape means no.
  typing: [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Footsteps", "wait 500",
    "click input[aria-label=\"Band 2 frequency\"]", "wait 100", "type 1.2k", "key Enter", "value input[aria-label=\"Band 2 frequency\"] >> 1.2 kHz", "wait 800", "type 700", "key Escape", "value input[aria-label=\"Band 2 frequency\"] >> 1.2 kHz", "shot typed"],
  "balance-keys": ["go /?media&chat", ...playing.slice(1), "click .crossfade input", "key ArrowRight", "key ArrowRight", "value .crossfade input >> 0.1", "key ArrowLeft", "key ArrowLeft", "value .crossfade input >> 0",
    "click li.app::Discord", "key ArrowRight", "see li.app[aria-label^=\"Discord, in Media\"]:focus", "shot app-focus", "key ArrowRight", "see li.app[aria-label^=\"Discord, in Chat\"]:focus"],
  "output-back": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Footsteps", "click button.tool::Auto-load", "click .device-rule input", "key Escape",
    "click button.nav::Devices", "see .row small::Loads Footsteps", "click button[aria-label^=\"Remove Odyssey\"]", "gone .row small::Loads Footsteps",
    "click .group-below button.link::Add", "see .row small::Loads Footsteps", "shot output-back"],
  // The monitor's preset must not stay on for the headset. Odyssey has the rule, Realtek has none.
  "output-preset": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "click button.nav::Devices", "click button.link::Play here", "see button.status::Realtek",
    "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Footsteps", "click button.tool::Auto-load", "click .device-rule input", "key Escape",
    "click button.preset-trigger", "click button.preset-row::Bass boost", "click button.nav::Devices", "click button.link::Play here", "see button.status::Odyssey", "see button.nav::Bass boost",
    "click button.link::Play here", "see button.status::Realtek", "see button.nav::Footsteps", "go /", "see button.nav::Footsteps", "click button.nav::Devices", "click button.link::Play here", "see button.status::Odyssey", "see button.nav::Bass boost", "shot output-preset"],
  muted: [...playing, "click button[aria-label=\"Mute Everything\"]", "see button.nav::Muted", "click button.nav::Everything", "see .eq-notice::is muted", "shot muted", "click .eq-notice button::Unmute it", "gone .eq-notice .notice"],
  // Reading a few sentences gives volume, evening out and an EQ. Nothing is saved, and nothing else goes out, unless it is used.
  "voice-setup": [...live, "click button::Set up my voice", "see .hint::Nothing is recorded", "shot voice-ready", "size 860x600", "wait 300", "shot voice-ready-small", "size 1040x700", "click button::Start", "wait 4000", "see .hint::Listening. Keep reading", "shot voice-listening",
    "wait 8500", "see button::Use this", "see .row-detail::Less boom", "shot voice-found", "size 860x600", "wait 300", "shot voice-found-small", "size 1040x700", "click .segmented button::Before", "see .segmented [aria-checked=true]::Before", "click button::Keep what I had", "see h2::Your voice", "see .mic-top output::0.0 dB",
    "click button::Set up my voice", "click button::Start", "wait 12500", "click button::Use this", "see h2::Your voice", "gone .mic-top li:nth-child(3) output::0.0 dB", "value select[aria-label=\"Mic EQ preset\"] >> ", "shot voice-used"],
  "voice-setup-silent": [...live, "call window.voice(null)", "click button::Set up my voice", "click button::Start", "wait 7500", "see .is-problem::I can't hear you", "shot voice-silent", "call window.muteMic(true)", "see .hint::muted. Press its mute button", "click button::Cancel", "click input[aria-label=\"Mic on\"]", "click button::Set up my voice", "see .is-problem::The microphone is off", "shot voice-off", "click button::Switch it on", "see button::Start"],
  // The mic is live whether or not anything plays: "Stopped" alone read as "nobody hears me".
  "mic-alone": ["go /", "click button.nav::Mic", "click button.link::Add", "see input[role=switch]:disabled", "click input[aria-label=\"Mic on\"]", "see button.status::Mic live", "see button.status::Playback stopped", "shot mic-alone",
    "click input[aria-label=\"Mic on\"]", "see .mic-level .hint::hear silence", "gone button.status::Mic live"],
  // The headset is listed and refuses to open: the app played on the monitor, had no mic at all, and said nothing (2026-12-27).
  stuck: ["go /?stuck", "click button.link::Add", "click button.link::Add", "click button.link::Add", "click button[aria-label^=\"Move Headphones (Arctis\"][aria-label$=\"up\"]", "click button[aria-label^=\"Move Headphones (Arctis\"][aria-label$=\"up\"]", "click button.button-primary::Start", "see button.status::Won't open: Arctis", "shot stuck-mixer",
    "click button.nav::Devices", "see .row small::Windows won't open it", "shot stuck-devices",
    "click button.nav::Mic", "click button.link::Add", "click button.link::Add", "click input[aria-label=\"Mic on\"]", "see button.status::Mic failed", "wait 4500", "see button.status::Realtek", "see .toolbar-switch::Live in FreeSeries Mic", "see .row small::No sound from it", "shot stuck-mic",
    "call window.unstick()", "wait 5500", "see button.status::Mic live", "gone .row small::No sound from it", "shot stuck-mic-back"],
  "mic-nocable": ["go /?nocable", "click button.nav::Mic", "see button::Install VB-CABLE", "see .hint::donationware", "gone .toolbar-switch", "shot mic-nocable", "click button::Install VB-CABLE", "see button:disabled::Waiting for Windows", "see h2::You talk into", "gone button::Install VB-CABLE"],
  "mic-cable-fails": ["go /?nocable&cablefails", "click button.nav::Mic", "gone button::Check again", "click button::Install VB-CABLE", "see .cable-state::One step left: restart Windows", "see .cable-state::not Shut down", "gone button::Install VB-CABLE", "shot mic-cable-restart", "click button::Restart Windows", "see .hint::Save your work first", "shot mic-cable-sure", "click button::Later", "see button::Restart Windows", "click button::Restart Windows", "click button::Restart now", "call (() => { if (!window.restarted) throw new Error('no restart'); })()"],
  // Installed, and Windows doesn't show it: not "install it", and not "restart if you have".
  "mic-cable-hidden": ["go /?nocable&cablehidden", "click button.nav::Mic", "see .cable-state::VB-CABLE is installed, but Windows doesn't show it", "gone button::Install VB-CABLE", "shot mic-cable-hidden", "click button::Repair", "see button:disabled::Waiting for Windows", "see h2::You talk into"],
  "setup-cable": ["go /?fresh&nocable", "see .choice::Clean up my microphone too", "shot setup-cable", "click button::Install", "see .step.is-done::Installed as", "gone .choice::Clean up", "click button.nav::Mic", "see h2::You talk into"],
  "setup-cable-no": ["go /?fresh&nocable", "click .choice::Clean up my microphone too", "click button::Install", "see .step.is-done::Installed as", "click button.nav::Mic", "see button::Install VB-CABLE"],
  "setup-cable-fails": ["go /?fresh&nocable&cablefails", "click button::Install", "see .step.is-done .hint::Your output works. The microphone needs one restart", "shot setup-cable-fails", "click .page button::Start", "see button.status::Playing on"],
  // Long pages have failed to scroll, and clicks have been swallowed, before.
  log: ["go /", "click button.nav::Settings", "click button.button::View log", "see h2.toolbar-title::Log", "shot log"],
  // The wheel over a point changes its width. It used to scroll the page away under it as well.
  "wheel-width": [...playing, "click button.nav::Mic", "click button.link::Add", "size 1040x600", "click .bands button::Add band", "call document.querySelector('.page').scrollTop = 200", "wait 200",
    "wheel .handle >> 100", "value input[aria-label=\"Band 1 width (Q)\"] >> 1.28",
    "call (() => { const at = document.querySelector('.page').scrollTop; if (!window.at0) window.at0 = at; })()", "wheel .handle >> 100", "value input[aria-label=\"Band 1 width (Q)\"] >> 1.16",
    "call (() => { const at = document.querySelector('.page').scrollTop; if (at !== window.at0) throw new Error(`the page moved from ${window.at0} to ${at}`); })()",
    "wheel .curve-body >> 60", "call (() => { if (document.querySelector('.page').scrollTop === window.at0) throw new Error('beside a point the page has to scroll'); })()"],
  // Even out and noise removal belong to the channel: they stay when a preset loads and after a restart.
  cleanup: ["go /?media&chat", ...playing.slice(1), "click button.nav::Game", "see .amount::Even out loudness", "gone .amount::Remove noise", "shot cleanup-flat",
    "click button.nav::Chat", "click .amount input[aria-label=\"Even out loudness\"]", "see .amount output::50 %", "click .amount input[aria-label=\"Remove noise\"]", "shot cleanup-chat-flat",
    "click button.preset-trigger", "click button.preset-row::Footsteps", "see .amount::50 %", "wait 500", "inview .amount::Remove noise", "shot cleanup-chat",
    "size 860x600", "wait 300", "inview .amount::Remove noise", "shot cleanup-chat-small", "click button.nav::Game", "wait 300", "shot cleanup-small-flat",
    "go /?media&chat44", "click button.nav::Chat", "see .amount.is-disabled::48 kHz only", "shot cleanup-44"],
  "mic-even": [...playing, "click button.nav::Mic", "click button.link::Add", "click input[aria-label=\"Mic on\"]", "click .mic-top li:nth-child(2) input[type=range]", "see .mic-top output::50 %", "shot mic-even", "size 860x600", "wait 300", "shot mic-even-small"],
  // A filter we have no band for used to vanish without a word.
  "import-skips": [...playing, "click button.nav::Everything", "click button.tool::Import or copy",
    "file .popover input[type=file] >> room.txt >> Preamp: -3 dB\nFilter 1: ON PK Fc 100 Hz Gain -4 dB Q 2\nFilter 2: ON LP Fc 9000 Hz\nFilter 3: ON NO Fc 60 Hz",
    "see .popover .notice::without 2 filters", "inview .popover .notice", "shot import-skips", "see .preset-trigger-name::room",
    "file .popover input[type=file] >> shopping.txt >> milk", "see .popover .notice::There is no EQ in that text", "see .preset-trigger-name::room"],
  // A high pass has no gain: the table says so, its point moves sideways only, and it goes back to being a peak.
  "high-pass": [...playing, "click button.nav::Everything", "click button::Add band", "pick select[aria-label=\"Band 1 type\"] >> High pass", "see .cell-none::None", "click input[aria-label=\"Band 1 frequency\"]", "wait 100", "type 120", "key Enter", "wait 300", "shot high-pass",
    "call (() => { const h = document.querySelector('.handle'); h.focus(); window.wasAt = h.getAttribute('transform'); })()", "key ArrowUp", "wait 100",
    "call (() => { if (document.querySelector('.handle').getAttribute('transform') !== window.wasAt) throw new Error('up and down move it'); })()", "key ArrowRight", "wait 100",
    "call (() => { if (document.querySelector('.handle').getAttribute('transform') === window.wasAt) throw new Error('it does not move sideways'); })()",
    "see .readout::High pass", "pick select[aria-label=\"Band 1 type\"] >> Peak", "gone .cell-none"],
  // The presets made in Sonar: all ticked, one left out, the rest added without touching what plays. Undo takes them all back.
  "sonar-import": [...playing, "click button.nav::Everything", "click button.tool::Import or copy", "click .popover button::From Sonar", "see .sonar::Looking for", "see .sonar-list::Ranked night", "see .sonar-list small::a notch at 6.1 kHz", "see .sonar .hint::1 that change nothing",
    "inview .sonar .popover-actions", "shot sonar-import", "click .sonar-list label::Friends", "click button::Add 4 to Yours", "see .popover .notice::Added 4 presets", "see .sonar-list label::Already here", "see .preset-trigger-name::Flat", "shot sonar-added",
    "click .popover .notice button.link::Undo", "gone .sonar-list label::Already here", "click button::Add 4 to Yours", "click button.preset-trigger", "see .preset-row::Story games", "shot sonar-yours"],
  "sonar-none": ["go /?sonar=none", ...playing.slice(1), "click button.nav::Everything", "click button.tool::Import or copy", "click .popover button::From Sonar", "see .sonar::isn't on this PC", "inview .sonar", "shot sonar-none"],
  "sonar-empty": ["go /?sonar=empty", ...playing.slice(1), "click button.nav::Everything", "click button.tool::Import or copy", "click .popover button::From Sonar", "see .sonar::no presets of your own", "inview .sonar", "shot sonar-empty"],
  "sonar-locked": ["go /?sonar=locked", ...playing.slice(1), "click button.nav::Everything", "click button.tool::Import or copy", "click .popover button::From Sonar", "see .sonar .notice::can't be read right now", "inview .sonar", "shot sonar-locked", "click .sonar button.link::Try again", "see .sonar-list::Ranked night"],
  // Windows keeps an app off its channel: said after three rounds, and gone once it lets go.
  refused: ["go /?media&chat", ...playing.slice(1), "click button.nav::Mixer", "click li.app[aria-label^=\"Spotify\"]", "key ArrowRight", "see li.app[aria-label^=\"Spotify, in Media\"]", "call window.apps.keep('Spotify')", "call void (window.apps.all().find((a) => a.name === 'Spotify').device = null)",
    "wait 13000", "see .app-stray::Won't go to Media", "see .hint.is-problem::Windows won't move Spotify to Media", "shot refused", "size 860x600", "wait 300", "shot refused-small", "call window.apps.free('Spotify')", "wait 9000", "gone .app-stray", "gone .hint.is-problem", "see li.app[aria-label^=\"Spotify, in Media\"]"],
  // The app's own setting sends it into Chat: the row says where, the line below says what to do.
  stray: ["go /?media&chat", ...playing.slice(1), "click button.nav::Mixer", "call void (window.apps.all().find((a) => a.name === 'Spotify').playing = ['wasapi:fx3'])", "wait 6000", "see .app-stray::Playing into Chat", "see .hint.is-problem::Spotify plays into Chat", "size 860x600", "wait 300", "shot stray-small"],
  // Out to a file, something else set, the file back in, and that undone.
  backup: [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Footsteps", "see button.nav::Footsteps",
    "click button.nav::Settings", "hover button::Export", "inview button::Export", "shot backup", "click button::Export", "see .row small::In Downloads: FreeSeries settings", "shot backup-saved",
    "call sessionStorage.setItem('file', Object.values(window.files)[0])",
    "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "see button.nav::Bass boost", "click button.nav::Settings",
    "file .page input[type=file] >> bad.json >> {}", "see .page .notice::isn't a FreeSeries settings file", "shot backup-bad", "see button.nav::Bass boost",
    "call (() => { const el = document.querySelector('.page input[type=file]'); const d = new DataTransfer(); d.items.add(new File([sessionStorage.getItem('file')], 'x.json')); el.files = d.files; el.dispatchEvent(new Event('change', { bubbles: true })); })()",
    "see button.nav::Footsteps", "see h2.toolbar-title::Settings", "see .row small::Loaded.", "see button.status::Playing on", "inview .row button::Undo", "shot backup-loaded",
    "click .row button::Undo", "see button.nav::Bass boost", "see .row small::Your old settings are back",
    "click button.nav::Mixer", "click button.nav::Settings", "see .row small::Replaces what you have now"],
  // Settings that can't be read used to be gone with the next save.
  unreadable: ["go /", "call localStorage.setItem('freeseries', '{\"outputs\": [bro')", "go /", "see .main-notice::couldn't be read", "shot unreadable",
    "click .main-notice .link::Save them", "see .main-notice::Saved as", "shot unreadable-saved", "go /", "see .main-notice::couldn't be read", "click .main-notice .link::Dismiss", "gone .main-notice", "go /", "gone .main-notice"],
  // Windows takes Media's name away: it comes back as Media, not as a stranger.
  "lost-name": ["go /?media", ...playing.slice(1), "see section[aria-label=\"Media channel\"]", "wait 200", "go /?media&lostname", "see section[aria-label=\"Media channel\"]", "gone section[aria-label=\"FxSound Audio Enhancer channel\"]"],
  // The panel over the tray icon, in its own window's size. What is clicked there arrives in the app.
  flyout: ["go /?media&chat", ...playing.slice(1), "click button.nav::Mic", "click button.link::Add", "click button.link::Add", "click input[aria-label=\"Mic on\"]", "click button.nav::Devices", "click button.link::Add", "wait 300",
    "size 320x620", "go /?flyout", "shot flyout", "see .flyout-row.is-current::Odyssey", "see .flyout-row::75 %", "inview .flyout footer button",
    "hover .flyout-row::Arctis", "shot flyout-hover",
    appBeside,
    "click .flyout-row::Arctis", "see .flyout-row.is-current::Arctis", "click button[aria-label=\"Mute Media\"]", "see .flyout-channel.is-muted::Media", "click input[aria-label=\"Game volume\"]", "see .flyout-channel output::50",
    "click input[aria-label=\"EQ on\"]", "see input[aria-label=\"EQ on\"]:not(:checked)", "click input[aria-label=\"Mic on\"]", "see input[aria-label=\"Mic on\"]:not(:checked)", "shot flyout-changed",
    "call (() => { const s = JSON.parse(localStorage.getItem('freeseries')); if (s.channels.main.volume !== 0.5 || !s.channels.media.muted || !s.bypass || s.mic.on) throw new Error(JSON.stringify(s.channels)); })()",
    "size 1040x700", "go /?media&chat", "see button.status::Playing, EQ off"],
  // Something that was waited for must not write back what the page was when the waiting began (2026-12-27).
  "correction-late": [...playing, "click button.nav::Devices", autoEq,
    "click main button::Find yours", "click .picker input", "key Ctrl+a", "type Arctis", "see .picker .row::Arctis One", "call [...document.querySelectorAll('.picker .row')].find((r) => r.textContent.includes('Arctis One')).querySelector('button').click()",
    "call [...document.querySelectorAll('.group-below:not(.picker *) button.link')].find((b) => b.textContent === 'Add').click()", "wait 100", "call window.one()", "wait 400", "shot correction-late",
    "call (() => { const { outputs } = JSON.parse(localStorage.freeseries); if (outputs.length !== 3 || outputs[0].correction?.name !== 'Arctis One') throw new Error(JSON.stringify(outputs)); })()",
    // Two asked for: the one asked for last stays, whichever comes first.
    "call (async () => { const use = (name) => [...document.querySelectorAll('.picker .row')].find((r) => r.textContent.includes(name)).querySelector('button').click(); use('Arctis Two'); await new Promise((r) => setTimeout(r, 100)); const two = window.two; [...document.querySelectorAll('button.link-danger')].find((b) => b.textContent.includes('Remove')).click(); await new Promise((r) => setTimeout(r, 100)); two(); await new Promise((r) => setTimeout(r, 400)); const { outputs } = JSON.parse(localStorage.freeseries); if (outputs[0].correction) throw new Error('it came back after it was removed'); })()"],
  "files-late": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Footsteps", "click button.tool::Import or copy", slowFiles,
    "file .popover input[type=file] >> room.txt >> Preamp: -3 dB\nFilter 1: ON PK Fc 100 Hz Gain -4 dB Q 2", tray("sound:Bass boost"), "see .preset-trigger-name::Bass boost", "call window.arrive()", "see .preset-trigger-name::room",
    "key Escape", "click button::Undo", "see .preset-trigger-name::Bass boost",
    "click button.nav::Settings", "click button::Export", "wait 100", "call (() => { const el = document.querySelector('.page input[type=file]'); const d = new DataTransfer(); d.items.add(new File([Object.values(window.files)[0]], 'x.json')); el.files = d.files; el.dispatchEvent(new Event('change', { bubbles: true })); })()",
    tray("bypass"), "see button.status::Playing, EQ off", "call window.arrive()", "see .row small::Loaded.", "see button.status::Playing on", "click .row button::Undo", "see button.status::Playing, EQ off"],
  // The shell has started the audio before the page is there: the page must not stop it while it is still finding out
  // which devices there are. Stop still stops, also after a start.
  "start-plays-on": [...playing, "wait 400", "go /", "see button.status::Playing on", "call (() => { if (!window.plans?.length || window.plans.includes(null)) throw new Error(`the plans sent: ${JSON.stringify(window.plans)?.slice(0, 200)}`); })()",
    "click button.nav::Devices", "click button::Stop", "see button.status::Playback stopped", "call (() => { if (window.plans.at(-1) !== null) throw new Error('Stop was not sent'); })()",
    "wait 400", "go /", "see button.status::Playback stopped", "wait 300", "call (() => { if (window.plans?.at(-1) !== null) throw new Error('nothing told the engine that it is stopped'); })()"],
  // A drag: the first step is saved at once, then four a second, and always the last one, also when the page goes away.
  "save-drag": [...playing, "wait 400", `call (async () => { ${setRange} const el = document.querySelector('.fader'), saves = [], put = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'freeseries') saves.push(JSON.parse(v).channels.main.volume); return put.call(this, k, v); }; for (let i = 1; i <= 60; i++) { set(el, 1 - i / 100); await wait(8); if (i === 1 && saves[0] !== 0.99) throw new Error('the first step waits'); } const during = saves.length; await wait(400); Storage.prototype.setItem = put; if (during > 6 || saves.at(-1) !== 0.4) throw new Error(\`\${during} saves, the last \${saves.at(-1)}\`); })()`,
    `call (async () => { ${setRange} const el = document.querySelector('.fader'); set(el, 0.7); await wait(20); set(el, 0.3); await wait(20); location.reload(); })()`, "wait 600", "see button.status::Playing on", "value .fader >> 0.3",
    // Windows closes a window it has hidden without a word to the page, so nothing waits there.
    hidden(true), `call (async () => { ${setRange} const el = document.querySelector('.fader'); for (const v of [0.6, 0.5, 0.45]) { set(el, v); await wait(20); } const { volume } = JSON.parse(localStorage.freeseries).channels.main; if (volume !== 0.45) throw new Error(\`saved \${volume}\`); })()`],
  // Nothing to draw: nothing is painted. It starts again by itself.
  analyser: [...playing, "click button.nav::Everything", "wait 300", analyser("drawn && paints >= 8 && paints <= 14"), "shot analyser-playing",
    hidden(true), "wait 100", analyser("paints === 0"), "call (() => { if (window.analysing) throw new Error('the engine still analyses for a hidden page'); })()",
    hidden(false), "wait 100", analyser("drawn && paints >= 8"), "call (() => { if (!window.analysing) throw new Error('not analysing'); })()",
    tray("running"), "see button.status::Playback stopped", "wait 100", analyser("!drawn && paints === 0"), "shot analyser-stopped", "click button.nav::Mixer", "wait 300", "shot mixer-stopped", "click button.nav::Everything", "wait 100", analyser("!drawn && paints === 0"),
    tray("running"), "see button.status::Playing on", "wait 300", analyser("drawn && paints >= 8")],
  // Each page shows its own channel: nobody talks in Chat, whatever the others play.
  "analyser-channel": ["go /?media&chat", ...playing.slice(1), "click button.nav::Chat", analyser("!drawn && paints === 0"), "shot analyser-chat-silent", "click button.nav::Media", "wait 300", analyser("drawn"), "shot analyser-media"],
  // One failed look at the apps left its alert up for good.
  "apps-fail": [...playing, "call apps.fail(true)", "see .notice-float::Windows doesn't say which apps are playing", "shot apps-fail", "call apps.fail(false)", "gone .notice-float",
    // Closed, it stays closed until a look has worked.
    "call apps.fail(true)", "click .notice-float button[aria-label=Close]", "wait 3500", "gone .notice-float", "call apps.fail(false)", "wait 3300", "call apps.fail(true)", "see .notice-float"],
  // Let go, the panel's slider jumped back to the volume from before for a moment.
  "flyout-slider": ["go /?media&chat", ...playing.slice(1), "wait 300", "size 320x620", "go /?flyout", appBeside,
    `call (async () => { ${setRange} const el = document.querySelector('.flyout input[type=range]'), out = el.closest('li').querySelector('output'), seen = []; new MutationObserver(() => seen.push(Number(out.textContent))).observe(out, { childList: true, characterData: true, subtree: true }); for (let v = 95; v >= 40; v -= 5) { set(el, v / 100); await wait(8); } el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); await wait(900); if (seen.some((v, i) => i && v > seen[i - 1]) || seen.at(-1) !== 40) throw new Error(seen.join(' ')); })()`,
    // It isn't stuck on the hand either: a change from elsewhere shows.
    "call document.querySelector('iframe').contentWindow.dispatchEvent(new StorageEvent('storage', { key: 'freeseries.preview.pick', newValue: JSON.stringify({ id: 'volume:0.8:main' }) }))", "see .flyout-channel output::80"],
  "flyout-stopped": [...playing, "click button.nav::Devices", "click button::Stop", "wait 300", "size 320x420", "go /?flyout", "see .flyout-stopped::Audio is stopped", "shot flyout-stopped"],
  // New keys for a shortcut: refused ones say why, Esc keeps the old, and the keys are let go while recording.
  shortcuts: ["go /", "click button.nav::Settings", "shot shortcuts", "click .shortcut::Ctrl+Shift+F10", "see .shortcut.is-recording::Press keys", "wait 200",
    "call (() => { if (Object.keys(window.shortcuts).length) throw new Error('still held while recording'); })()",
    "key Ctrl+k", "see .row-detail::Hold Ctrl+Shift with it", "shot shortcuts-refused", "key Ctrl+Shift+F9", "see .row-detail::Already Previous preset", "key Escape", "see .shortcut::Ctrl+Shift+F10",
    "click .shortcut::Ctrl+Shift+F10", "key Ctrl+Shift+k", "see .shortcut::Ctrl+Shift+K", "gone .is-recording", "wait 200",
    "call (() => { if (window.shortcuts['next-sound'] !== 'Ctrl+Shift+K') throw new Error(JSON.stringify(window.shortcuts)); })()",
    "click .shortcut::Ctrl+Shift+F11", "key Ctrl+Shift+t", "see .row-detail::Taken by another app", "click button[aria-label=\"No shortcut for Previous preset\"]", "see .shortcut::None", "shot shortcuts-changed",
    "go /", "click button.nav::Settings", "see .shortcut::Ctrl+Shift+K", "see .shortcut::None", "click button::Reset to default", "see .shortcut::Ctrl+Shift+F9", "see button:disabled::Reset to default",
    "size 860x600", "click .shortcut::Ctrl+Shift+F9", "key Ctrl+Shift+F10", "see .row-detail::Already Next", "shot shortcuts-small"],
  // QA round 3 (2026-12-27). Leaving a page took what was still running with it.
  "setup-leave": ["go /?fresh", "click button::Install", "click button.nav::Mixer", "click button.status", "see button:disabled::Waiting for Windows", "shot setup-installing-back", "see .step.is-done::Installed as", "click button::Start", nav("Mixer"), "see button.status::Playing on", "wait 400", "click button.nav::Devices", "see .row .badge::Default", "gone .row-detail::Windows plays past it", "shot setup-left"],
  "add-leave": [...playing, "click button::Add Media channel", nav("Devices"), nav("Mixer"), "see button:disabled::Waiting for Windows", "see button:disabled::Add Chat channel", "shot add-back", "see section[aria-label=\"Media channel\"]",
    // The first try fails while another page is open: it is said on the way back.
    "call window.failSetup('Windows was not given permission.')", "click button::Add Chat channel", nav("Devices"), "wait 1600", nav("Mixer"), "see .notice-float::not given permission", "shot add-failed", "click .notice-float button[aria-label=Close]", "gone .notice-float", "click button::Add Chat channel", "see section[aria-label=\"Chat channel\"]", "wait 400"], // its last save is out before the next journey clears
  // A preset that loads under a point in hand, or under a field in use, is not the one being edited.
  "drag-switch": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "wait 500",
    `call (async () => { const at = (n) => document.querySelector('g.handle[data-band="0"]').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 1, clientX: 400 + n, clientY: 300 + n })); const el = document.querySelector('g.handle[data-band="0"]'); el.setPointerCapture = () => {}; el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, buttons: 1 })); at(0); await new Promise((r) => setTimeout(r, 50)); if (!document.querySelector('.preset-trigger-name').textContent.includes('(edited)')) throw new Error('the drag did nothing'); ${tray("sound:Footsteps").slice(5)}; for (let i = 0; i < 30; i++) { await new Promise((r) => setTimeout(r, 20)); at(i); } })()`,
    "see .preset-trigger-name::Footsteps", "gone .preset-trigger-name::(edited)"],
  "cell-switch": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "wait 500", "click input[aria-label=\"Band 1 gain\"]", "wait 100", tray("sound:Footsteps"), "wait 500",
    "value input[aria-label=\"Band 1 gain\"] >> −4.0 dB", "key Escape", "wait 100", "see .preset-trigger-name::Footsteps", "gone .preset-trigger-name::(edited)"],
  // The curve travels to the new preset; it was there for a frame first, then went back to set off.
  "morph-start": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "wait 600",
    `call (async () => { const d = () => document.querySelector('path.curve').getAttribute('d').split(/[ML]/).filter(Boolean).map((s) => +s.split(',')[1]); let jumped = 0; for (let k = 0; k < 16; k++) { const id = 'sound:' + (k % 2 ? 'Bass boost' : 'Footsteps'); const seen = [d()]; await new Promise((r) => setTimeout(r, Math.random() * 20)); window.dispatchEvent(new StorageEvent('storage', { key: 'freeseries.preview.pick', newValue: JSON.stringify({ id }) })); for (const t = performance.now(); performance.now() - t < 550; ) { await new Promise(requestAnimationFrame); seen.push(d()); } const end = seen.at(-1), far = (s) => Math.max(...end.map((v, i) => Math.abs(v - s[i]))), all = far(seen[0]); const r = seen.map((s) => far(s) / all); if (r.some((v, i) => i < 8 && v < 0.05 && r.slice(i + 1).some((w) => w > 0.8))) jumped++; } if (jumped) throw new Error(jumped + ' of 16 jumped'); })()`],
  // A correction that arrives after a settings file took over was heard and shown nowhere.
  "correction-import": [...playing, "click button.nav::Settings", "click button::Export", "wait 100", "click button.nav::Devices", autoEq, "click main button::Find yours", "click .picker input", "key Ctrl+a", "type Arctis", "see .picker .row::Arctis One", "click .picker .row button", nav("Settings"),
    "call (() => { const el = document.querySelector('.page input[type=file]'); const d = new DataTransfer(); d.items.add(new File([Object.values(window.files)[0]], 'x.json')); el.files = d.files; el.dispatchEvent(new Event('change', { bubbles: true })); })()", "see .row small::Loaded.", "wait 300",
    "call (async () => { window.heard = undefined; window.one(); await new Promise((r) => setTimeout(r, 500)); if (window.heard) throw new Error('the engine got it: ' + JSON.stringify(window.heard)); })()"],
  // Nobody looks at a hidden page, so it doesn't ask what is on it.
  "hidden-polls": ["go /?fresh", "click button::Install", "see .step.is-done::Installed as", hidden(true), "wait 200", asks("=== 0"), hidden(false), asks("> 0"), "click button.nav::Devices", hidden(true), "wait 200", asks("=== 0"), hidden(false), asks("> 0")],
  // The second press came before the first move had been answered, and was lost.
  "arrows-twice": ["go /?media&chat", ...playing.slice(1), "see li.app::Spotify", "call apps.slow(200)", "click li.app::Spotify", "key ArrowRight", "key ArrowRight", "see li.app[aria-label^=\"Spotify, in Chat\"]:focus", "wait 1500", "see li.app[aria-label^=\"Spotify, in Chat\"]", "call (() => { const to = JSON.parse(localStorage.freeseries).assignments.Spotify; if (to !== 'chat') throw new Error(to); })()"],
  // The installer didn't start: the app came back as the old version and said nothing.
  "update-blocked": ["go /?update&blocked", ...playing.slice(1), "click button.nav::Settings", "click button::Check now", "click button.button-primary::Update", "wait 3000", "see h2.toolbar-title::Settings", "see .row small::The update to 9.9.9 didn't work. Your version is still here.", "see button.button-primary::Update", "shot update-blocked", "size 860x600", "wait 300", "shot update-blocked-small",
    "click button.button-primary::Update", "see .row small::Downloading"],
  "update-done": ["go /?update", ...playing.slice(1), "click button.nav::Settings", "click button::Check now", "click button.button-primary::Update", "see .row small::The download broke off", "click button.button-primary::Update", "wait 3000", "see h2.toolbar-title::Mixer", "gone button.nav::Update", "click button.nav::Settings", "see .row small::Not checked yet"],
  // Every way the sound can fail, in words and without a code.
  "stuck-only": ["go /?stuck", "call [...document.querySelectorAll('.group-below li')].find((r) => r.textContent.includes('Arctis')).querySelector('button').click()", "click button.button-primary::Start", "see button.status b::Windows won't open Arctis Nova Pro Wireless", noCodes, "click button.nav::Devices", "see .row-draggable .is-problem::Windows won't open it. Replug it, or switch it off and on.", "gone .hint::Windows won't open", noCodes,
    "call (() => { const row = document.querySelector('.row-draggable').getBoundingClientRect().height, at = document.querySelector('.actions-tight').getBoundingClientRect().height; if (row > 50.5 || at > 32.5) throw new Error(`the message takes room: row ${row}, buttons ${at}`); })()", "shot stuck-only", "size 860x600", "wait 300", "shot stuck-only-small"],
  "none-on": ["go /?none", "click button.link::Add", "click button.button-primary::Start", "see button.status b::None of your outputs is on", "click button.nav::Devices", "see .hint::None of your outputs is on. Switch one on, or add another below.", "wait 5200", "see .status-dot.is-offline", "shot none-on", "size 860x600", "wait 300", "shot none-on-small"],
  "mic-fails": [...playing, "click button.nav::Mic", "call [...document.querySelectorAll('.group-below li')].find((r) => r.textContent.includes('Arctis')).querySelector('button').click()", "shot mic-off", still, "size 860x600", "wait 300", still, "click input[aria-label=\"Mic on\"]", "see button.status::Mic live", "wait 300", still, "shot mic-on-small", "size 1040x700", "wait 300", still,
    ...[["refused", "No sound from it", "Mic failed: no sound comes from Arctis Nova Pro Wireless. Replug it, or switch it off and on."], ["missing", "Not plugged in", "Mic failed: Arctis Nova Pro Wireless isn't plugged in. It goes live again when it is back."], ["cable", "VB-CABLE doesn't open", "Mic failed: VB-CABLE doesn't open.", "see .mic-level button::Repair"]].flatMap(([why, rail, page]) => [
      `call window.failMic('${why}')`, `see button.status small::${rail}`, `see .mic-level .is-problem::${page}`, "see .mic-level b::No signal", "see .mic-level .hint::hear silence until this works", "gone .mic-level .hint::While this is off", noCodes, still, `shot mic-${why}`, "size 860x600", "wait 300", still, `shot mic-${why}-small`, "size 1040x700", "wait 300"]),
    "call window.failMic(null)", "see button.status::Mic live", "gone .mic-level .is-problem"],
  // An agent's mic EQ replaced one tuned by hand, for good.
  "mic-agent": [...playing, "click button.nav::Mic", "click button.link::Add", "see button:disabled::Undo",
    ...[3, -5].map((gain) => `call window.agent(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_mic', arguments: { bands: [{ type: 'peak', fc: 1000, gain_db: ${gain}, q: 1 }] } } })).then((a) => { if (/"isError":true/.test(a) || /"error"/.test(a)) throw new Error(a); })`),
    "value input[aria-label=\"Band 1 gain\"] >> −5.0 dB", "click button::Undo", "value input[aria-label=\"Band 1 gain\"] >> +3.0 dB", "click button::Undo", "gone input[aria-label=\"Band 1 gain\"]"],
  // Offline, the search said "Failed to fetch", and went on saying it.
  "correction-offline": [...playing, "click button.nav::Devices", "call (() => { window.fetch = () => Promise.reject(new TypeError('Failed to fetch')); })()", "click main button::Find yours", "click .picker input", "key Ctrl+a", "type Arc", "see .picker .notice::Couldn't load the headphone list from GitHub. Check your connection, then type again.", "hover .picker .notice", "shot correction-offline", "size 860x600", "wait 300", "hover .picker .notice", "shot correction-offline-small", "click .picker input", autoEq, "type t", "see .picker .row::Arctis One", "gone .picker .notice"],
  // QA 2026-12-28. The balance stayed in force after the channel on its other side was gone.
  "balance-alone": ["go /?media", ...playing.slice(1), `call (async () => { ${setRange} set(document.querySelector('.crossfade input'), 1); await wait(400); })()`,
    "go /", "see button.status::Playing on", "gone .crossfade", "wait 300", "call (() => { const v = window.plans.at(-1).channels[0].volume; if (v !== 1) throw new Error(`the fader is at the top and the engine got ${v}`); })()", "shot balance-alone"],
  "default-elsewhere": ["go /?fresh", "click button::Install", "see .step.is-done::Installed as", "click button.nav::Devices", "click button.link::Add", "click button.button-primary::Start", "see h2.toolbar-title::Mixer", "see button.status::Playing on", "wait 3500", "see .notice::Windows plays past FreeSeries", "see button.status::Playing, EQ not heard"],
  // The default moves while it plays: said in fixed places, taken back by the button and never by itself.
  "default-moved": ["go /?media", ...playing.slice(1), "wait 4500", "gone .notice", "shot default-ours",
    `call (() => { window.boxes = () => [...document.querySelectorAll('.nav, .status, .strip-col, .crossfade, .fader')].map((e) => { const r = e.getBoundingClientRect(); return [r.top, r.left, r.width, r.height].map(Math.round).join(); }).join(' '); window.before = boxes(); })()`,
    "call window.windowsPlays(false)", "wait 4000", "see .notice-float::Windows plays past FreeSeries", "see button.status::Playing, EQ not heard", "shot default-moved",
    "call (() => { if (boxes() !== before) throw new Error('something on the page moved'); })()",
    "size 860x600", "wait 300", "inview .notice-float", "shot default-moved-small", "size 1040x700",
    "click .notice-float button[aria-label=Close]", "gone .notice-float", "wait 3500", "gone .notice-float", "see button.status::Playing, EQ not heard",
    "click button.nav::Devices", "see .row-detail::Windows plays past it", "shot default-moved-devices", "click button.status", "see .notice-float::Windows plays past FreeSeries", "click button.nav::Devices", "click .row button.link::Send Windows' sound through it", "see .row .badge::Default",
    "call window.windowsPlays(true)", "see button.status::Playing on", "click button.nav::Mixer", "call window.windowsPlays(false)", "wait 4000", "click .notice-float button::Send Windows' sound through FreeSeries", "gone .notice-float", "see button.status::Playing on"],
  // A test ends with the window, and the sound from before it is back.
  "ear-tray": [...playing, "click button.nav::Devices", "click .row button.link::Start", "click button::Start the test", "wait 200", "call (() => { if (!window.probe) throw new Error('the test never played'); })()", hidden(true), "wait 300", "call (() => { if (window.probe) throw new Error('the test signal still plays'); })()",
    hidden(false), "see button::Start the test", "shot ear-tray"],
  "blind-tray": [...playing, "click button.nav::Everything", "click button.tool::Compare blind", "click .compare-form button", "see .blind", "click button.blind-swap", hidden(true), "wait 300",
    "call (() => { if (window.plans.at(-1).channels[0].preset.bands.length) throw new Error('a preset of the test still plays'); })()", hidden(false), "gone .blind", "see .preset-trigger-name::Flat", "shot blind-tray",
    hidden(true), tray("sound:Footsteps"), "see button.nav::Footsteps", hidden(false),
    // With the window open, a pick from the tray ends it too, and does what it says.
    "click button.tool::Compare blind", "click .compare-form button", "see .blind", tray("sound:Bass boost"), "gone .blind", "see .preset-trigger-name::Bass boost",
    "click button.tool::Compare blind", "click .compare-form button", "see .blind", tray("bypass"), "gone .blind", "see button.status::Playing, EQ off"],
  // Stopped, nobody passes a channel's device on: a move is remembered, and done at Start.
  "move-stopped": ["go /?media", ...playing.slice(1), "click button.nav::Devices", "click button::Stop", "see button.status::Playback stopped", "click button.nav::Mixer", "click li.app::Spotify", "key ArrowRight", "see li.app[aria-label^=\"Spotify, in Media\"]:focus", "wait 300", "call (() => { if (apps.all().some((a) => a.device)) throw new Error('Spotify is pinned to a device nobody passes on'); })()",
    "wait 3200", "see li.app[aria-label^=\"Spotify, in Media\"]", "shot move-stopped",
    // It stays in its column all the way through the start.
    "call (() => { window.left = 0; const look = () => { const li = document.querySelector('li.app[data-app=Spotify]'); if (li && !li.getAttribute('aria-label').startsWith('Spotify, in Media.')) window.left++; requestAnimationFrame(look); }; look(); })()",
    tray("running"), "see button.status::Playing on", "wait 6000", "call (() => { if (window.left) throw new Error(`Spotify left Media for ${window.left} frames`); if (!apps.all().find((a) => a.name === 'Spotify').device) throw new Error('not on Media after Start'); })()"],
  "preset-shared": ["go /?media", ...playing.slice(1), "click button.nav::Game", "click button.preset-trigger", "click button.preset-row::Bass boost", "click button.preset-trigger", "click input[aria-label=\"Preset name\"]", "type Mine", "click .row-form button::Save", "key Escape",
    "click button.nav::Media", "click button.preset-trigger", "click button.preset-row::Mine", "wait 500", "click button.nav::Game", "wait 200", "click input[aria-label=\"Band 1 gain\"]", "key Ctrl+a", "type -9", "key Enter", "click button.preset-trigger", "click .popover > button::Save changes", "key Escape", "wait 400",
    "call (() => { const { channels: c } = JSON.parse(localStorage.freeseries); if (c.media.presetName !== 'Mine' || c.main.presetName !== 'Mine' || c.media.preset.bands[0].gainDb !== c.main.preset.bands[0].gainDb) throw new Error(`${c.main.presetName} and ${c.media.presetName}, band 1 is ${c.main.preset.bands[0].gainDb} and ${c.media.preset.bands[0].gainDb} dB`); })()",
    "click button.nav::Media", "wait 500", "value input[aria-label=\"Band 1 gain\"] >> \u22129.0 dB", "shot preset-shared",
    // Another sound under its name, and that taken back: both go back.
    "click button.nav::Game", "click button.preset-trigger", "click button.preset-row::Footsteps", "click button.preset-trigger", "click input[aria-label=\"Preset name\"]", "type Mine", "click .row-form button::Replace", "see .popover .notice::Replaced", "click .popover .notice button::Undo", "gone .popover .notice", "wait 400",
    "call (() => { const { channels: c } = JSON.parse(localStorage.freeseries); if (c.main.presetName !== 'Footsteps' || c.media.preset.bands[0].gainDb !== -9) throw new Error(JSON.stringify(c)); })()"],
  // Its smaller things.
  "lowest-delay": [...playing, "click button.nav::Devices", "see small::FreeSeries takes the output for itself", "shot lowest-delay-off", "click .row-explained input", "wait 1500", "call (() => { if (!window.plans.at(-1).direct) throw new Error('the engine was not told'); })()", "see small::FreeSeries takes the output for itself", "shot lowest-delay-on"],
  "lowest-delay-shared": ["go /?shared", ...playing.slice(1), "click button.nav::Devices", "click .row-explained input", "see small.is-problem::Not possible right now: this device would add 105 ms of its own", "shot lowest-delay-shared", "click .row-explained input", "gone small.is-problem", "size 860x600", "wait 300", "shot lowest-delay-small"],
  "loud-preamp": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Flat", "click button.bands-add, .bands button::Add band", "click input[aria-label=\"Band 1 gain\"]", "key Ctrl+a", "type 10", "key Enter", "see .eq-notice button::Lower preamp to", "click button[role=radio]::Loud", "gone .eq-notice button::Lower preamp to", "shot loud-preamp"],
  "picker-once": [...playing, "click button[aria-label=\"Headphone correction\"]", "see .picker", "click button.nav::Mixer", "click button.nav::Devices", "see h2::Headphone correction", "gone .picker"],
  "picked-says": [...playing, "click button.nav::Devices", "click button.link::Play here", "see .hint::You picked Speakers (Realtek(R) Audio)", "shot picked-says", "click button.link::Follow the order", "see .hint::In your order of preference"],
  "mic-muted": ["go /", "click button.nav::Mic", "call [...document.querySelectorAll('.group-below li')].find((r) => r.textContent.includes('Arctis')).querySelector('button').click()", "click input[aria-label=\"Mic on\"]", "see button.status::Mic live", "call window.muteMic(true)", "see button.status::Muted on the headset", "see .toolbar-switch::Muted on the headset", "shot mic-muted", "call window.muteMic(false)", "see button.status::Mic live"],
  // Setup again, after "Start with Windows" was switched off in Settings: it stays off.
  "setup-again": ["go /", "click button.link::Add", "click button.nav::Settings", "click button::Open setup", "see .choice::Start with Windows", "wait 200", "shot setup-again", "click .page button::Start", "see button.status::Playing on", "click button.nav::Settings", "wait 200",
    "call (() => { const row = [...document.querySelectorAll('.row')].find((r) => r.textContent.includes('Windows') && r.querySelector('input[role=switch]')); if (row.querySelector('input').checked) throw new Error('setup switched it back on'); })()"],
  // Gaps round 2 (2026-12-28): a device list that fails or is late is not news about a device.
  "mic-list-fails": [...live, "go /?resumed&listfail", "see button.status::Mic live", "wait 2500", "see button.status::Mic live", "see button.nav::Everything"],
  "mic-late-cable": [...live, "call (() => { const s = JSON.parse(localStorage.freeseries); delete s.mic.cable; localStorage.freeseries = JSON.stringify(s); })()", "go /?resumed&latecable", "wait 8000", "see button.status::Mic live"],
  "mic-cable-blip": [...live, "call window.unplug('cable')", "see button.status::VB-CABLE doesn't open", "wait 6500", "see .is-problem::VB-CABLE doesn't open", "gone button.button-primary::Get VB-CABLE", "see .mic-level button::Install VB-CABLE", "shot mic-cable-gone", "click input[aria-label=\"Mic on\"]", "wait 300", "see .row::Arctis", "gone button.button-primary::Get VB-CABLE", "click input[aria-label=\"Mic on\"]", "call window.unplug()", "see button.status::Mic live", "see .toolbar-switch::Live in FreeSeries Mic"],
  "mic-off-headset": [...live, "call window.headsetSays({ online: false })", "see button.status::Realtek", "call window.headsetSays({ model: null, online: null, battery: null })", "wait 1500", "see button.status::Realtek", "shot mic-off-headset", "call window.headsetSays({ model: 'Arctis Nova Pro Wireless', online: true, battery: 0.7 })", "see button.status::Mic live", "wait 300", "see button.status::Arctis"],
  // The headset's mic is the only one, and it is off: Windows opens it all the same.
  "mic-only-headset-off": [...playing, "click button.nav::Mic", "call [...document.querySelectorAll('.group-below li')].find((r) => r.textContent.includes('Arctis')).querySelector('button').click()", "click input[aria-label=\"Mic on\"]", "see button.status::Mic live", "wait 300", still,
    "call window.headsetSays({ online: false })", "see button.status::Mic waiting", "see button.status small::Headset is off", "see .toolbar-switch::Waiting for the headset", "see .mic-level .is-problem::is switched off", "gone .badge::In use", still, "shot mic-headset-off", "size 860x600", "wait 300", still, "shot mic-headset-off-small", "size 1040x700", "call window.headsetSays({ online: true })", "see button.status::Mic live"],
  "mic-blocked": [...live, still, "call window.failMic('blocked')", "see .mic-level .hint::Another microphone won't help", still, "shot mic-blocked", "size 860x600", "wait 300", still, "shot mic-blocked-small"],
  "mic-picked": [...live, "click button.link::Use this", "see .hint::so it is used whenever it is online"],
  "mic-late-second": [...live, "go /?resumed&latertk", "wait 3500", "call window.headsetSays({ online: false })", "wait 6500", "see button.status::Realtek"],
  "mic-plugged-second": [...live, "call window.unplug('rtk')", "wait 1500", "call window.headsetSays({ online: false })", "wait 500", "see button.status::Headset is off", "call window.unplug()", "see button.status::Realtek"],
  "list-fails": [...playing, "wait 400", "go /?resumed&listfail", "see button.status::Playing on", "wait 3000", "see section[aria-label=\"Everything channel\"]"],
  // Said on every page that would otherwise call something missing.
  "list-fails-long": [...playing, "wait 400", "go /?resumed&listfail=15000", "see main .hint::Windows doesn't list your sound devices right now", "gone main .hint::installed", "shot list-mixer",
    "click button.nav::Devices", "see main .row-detail::Windows doesn't list your sound devices right now", "gone .status-dot.is-offline", "shot list-devices", "click button.nav::Mic", "see main .hint::Windows doesn't list your sound devices right now", "gone button::Get VB-CABLE", "shot list-mic",
    "click button.nav::Settings", "click button::Open setup", "see .step-state::Windows doesn't list your sound devices right now", "gone button::Install", "gone .step-state::plays past", "shot list-setup", "size 860x600", "wait 300", "shot list-setup-small", "size 1040x700", "wait 13000", "see .step.is-done::Installed as"],
  // Later on the page keeps what it knows, says that it can't look, and does so on its own.
  "list-refresh": [...playing, "click button.nav::Devices", "wait 300", `call window.before = ${boxes}`, "call window.failLists(true)", "click button::Refresh devices", "see .actions .hint::Windows doesn't list your sound devices", "shot list-refresh", `call (() => { if (${boxes} !== window.before) throw new Error('something moved'); })()`, "gone .status-dot.is-offline", "size 860x600", "wait 300", "shot list-refresh-small", "size 1040x700", "call window.failLists(false)", "wait 5500", "gone .actions .hint"],
  // One list without our own device, the next one has it again: the sound goes on.
  // Our own device comes late, or drops out: the sound the shell plays goes on, and nobody is sent to install it.
  "list-late-ours": [...playing, "wait 400", "go /?resumed&latefx", "wait 1500", "gone button::Install", "see button.status::Playing on", "wait 3500", "see button.nav::Everything", "see h2.toolbar-title::Mixer", "call (() => { if (window.plans.includes(null)) throw new Error('the sound was stopped'); })()",
    "call window.unplug('fx')", "wait 4000", "see button.status::Playing on", "click button.nav::Devices", "gone .page::isn't installed", "call (() => { if (window.plans.includes(null)) throw new Error('the sound was stopped'); })()"],
  "list-blip": [...playing, "wait 400", "call (async () => { const from = window.plans.length; window.unplug('fx'); await new Promise((r) => setTimeout(r, 200)); window.unplug(); await new Promise((r) => setTimeout(r, 1500)); if (window.plans.slice(from).includes(null)) throw new Error('the sound was stopped'); })()", "see button.nav::Everything"],
  "add-list-fails": [...playing, "click button::Add Media channel", "call window.failLists(true)", "wait 2500", "see button:disabled::Waiting for Windows", "shot add-list-fails", "call window.failLists(false)", "see section[aria-label=\"Media channel\"]"],
  "setup-stuck": ["go /?fresh&stuck", "click button::Install", "see .step.is-done::Installed as", "click .choice::Arctis", "click .page button::Start", "see button.status::Windows won't open", "see .page .choice::Realtek", "see .page .notice::Windows won't open Arctis Nova Pro Wireless", "shot setup-stuck", "size 860x600", "wait 300", "shot setup-stuck-small", "size 1040x700",
    "click .choice::Realtek", "click .page button::Start", "see .step.is-done::Playing on Realtek", "gone .page .notice", "shot setup-stuck-other"],
  "plugged-later": ["go /", "click button.link::Add", "click button.link::Add", "click button.link::Add", "click button.button-primary::Start", "see button.status::Playing on", "click button.nav::Devices", "gone .status-dot.is-offline", `call window.before = ${boxes}`, "call window.unplug('arctis')", "see .row-draggable .status-dot.is-offline", "shot plugged-out", `call (() => { if (${boxes} !== window.before) throw new Error('something moved'); })()`, "call window.unplug()", "gone .status-dot.is-offline"],
  "plugged-new": [...playing, "call window.unplug('arctis')", "wait 1500", "click button.nav::Devices", "wait 300", "gone .row::Arctis", "call window.unplug()", "see .group-below .row::Arctis", "shot plugged-new"],
  // The panel over the tray icon, while the window is away.
  // Picked by hand, removed, and added again: it goes where the list says, not to the front.
  "readd-picked": [...playing, "click button.nav::Devices", "click .row-draggable button::Play here", "see button.status::Realtek", "call document.querySelectorAll('.row-draggable')[1].querySelector('button[aria-label^=Remove]').click()", "see button.status::Odyssey", "wait 300", "call [...document.querySelectorAll('.group-below li')].find((r) => r.textContent.includes('Realtek')).querySelector('button').click()", "wait 2500", "see button.status::Odyssey"],
  // What the rail says is wrong, the panel says too.
  "tray-problems": ["go /?stuck", "click button.link::Add", "click button.link::Add", "click button.link::Add", "call [...document.querySelectorAll('.row-draggable')].at(-1).querySelector('button[aria-label*=up i]').click()", "call [...document.querySelectorAll('.row-draggable')][1].querySelector('button[aria-label*=up i]').click()", "click button.button-primary::Start", "see button.status::Won't open", "wait 300", "call (() => { const p = JSON.parse(localStorage['freeseries.preview.flyout']); if (!(p.outputs[0].problem === \"Won't open\" && !p.outputs[0].active && p.outputs[1].active)) throw new Error(JSON.stringify(p)); })()",
    "click button.nav::Mic", "click button.link::Add", "click input[aria-label=\"Mic on\"]", "see button.status::Mic failed", "wait 300", "size 320x620", "go /?flyout", "see .flyout-row .is-problem::Won't open", "see .flyout-row .is-problem::No sound from it", "shot tray-problems"],
  "tray-none-on": ["go /?none", "click button.link::Add", "click button.button-primary::Start", "see button.status b::None of your outputs is on", "wait 300", "size 320x420", "go /?flyout", "see .flyout-row", "gone .flyout-row.is-current"],
  "plugged-tray": [...playing, "wait 300", hidden(true), "call window.unplug('rtk')", "wait 1500", "call (() => { const { outputs } = JSON.parse(localStorage['freeseries.preview.flyout']); if (!outputs.find((o) => o.id === 'wasapi:rtk').away) throw new Error('the panel still offers it'); })()", "size 320x420", "go /?flyout", "see .flyout-row.is-away::Off", "shot plugged-tray"],
  // One channel is called Everything, and there is no Game to speak of.
  "one-channel": [...playing, "click button.nav::Everything", "click button.preset-trigger", "click button.preset-row::Bass boost", "click button.tool::Auto-load", "click .device-rule input", "key Escape", "click button.nav::Devices", "see .row small::Loads Bass boost on Everything", "shot one-channel", "click button.nav::Settings", "see .row-title::Next preset", "gone .row-title::Game preset", "go /?media", "click button.nav::Devices", "see .row small::Loads Bass boost on Game", "click button.nav::Settings", "see .row-title::Next Game preset"],
  // The Mac: macOS' own words, the channels are there once it allows them, and its window buttons have their corner.
  "mac-setup": ["go /?mac&fresh", "see h3::Let FreeSeries hear your apps", "gone .window-controls", mac, "shot mac-setup", "click button.nav::Mixer", "see .hint::once macOS lets FreeSeries", mac, "click button.nav::Devices", "see .notice::macOS doesn't let FreeSeries hear", mac, "shot mac-devices-fresh", "click button.link::Set it up",
    "call window.failSetup('macOS did not allow it.')", "click button::Allow", "see button:disabled::Waiting for macOS", mac, "see .notice::macOS did not allow it.", "shot mac-setup-refused", "click button::Allow", "see .step.is-done::Allowed", "gone .page .notice", "see .choice::in use now", mac, "shot mac-setup-allowed",
    "click .page button::Start", "see .step.is-done::Playing on MacBook Pro Speakers", "gone .step-state::plays past", mac, "click button::Open the Mixer", "see section[aria-label=\"Chat channel\"]", "click button.nav::Settings", "see input[type=checkbox]:checked"],
  "mac-mixer": [...macPlaying, "see section[aria-label=\"Game channel\"]", "see section[aria-label=\"Media channel\"]", "see section[aria-label=\"Chat channel\"]", "gone .strip-add", "see li.app::Google Chrome", "wait 4500", "gone .notice", mac, "shot mac-mixer", "drag li.app::Spotify >> section[aria-label=\"Media channel\"]", "see section[aria-label=\"Media channel\"] li.app::Spotify",
    "call (() => { if (apps.all().find((a) => a.name === 'Spotify').device !== 'tap:media') throw new Error('Spotify was not sent to Media'); })()", "call apps.fail(true)", "see .notice-float::macOS doesn't say", mac, "call apps.fail(false)", "size 860x600", "wait 300", "shot mac-mixer-small"],
  "mac-devices": [...macPlaying, "click button.nav::Devices", "see h2::Your apps", "gone .row::BlackHole", "gone .row::FreeSeries", "wait 3500", mac, "shot mac-devices", "call window.failLists(true)", "click button::Refresh devices", "see .actions .hint::macOS doesn't list your sound devices", mac],
  "mac-mic": [...macPlaying, "click button.nav::Mic", "gone .row::BlackHole", "click button.link::Add", "click input[aria-label=\"Mic on\"]", "see .toolbar-switch::Live in BlackHole 2ch", "see button.status::Mic live", "see .mic-level strong::BlackHole 2ch", mac, "shot mac-mic", "call window.failMic('blocked')", "see .mic-level .hint::switch on FreeSeries", "see button.status::Blocked by macOS", mac, "shot mac-mic-blocked", "call window.failMic('cable')", "see button.link::Get BlackHole", mac],
  "mac-mic-nocable": ["go /?mac&nocable", "click button.nav::Mic", "see button::Get BlackHole", mac, "shot mac-mic-nocable", "click button::Check again", "see .hint::Not there yet. Restart the Mac", mac],
  "mac-channel": [...macPlaying, "click button.nav::Game", "click button.preset-trigger", "click button.preset-row::Bass boost", "click button.tool::Auto-load", "pick select[aria-label=\"App that loads Bass boost\"] >> Discord", "click .app-rule-form button::Load", "see select[aria-label=\"Preset for Discord\"]", mac, "shot mac-channel-app", "key Escape", "click button::Add band", "see button.nav::Bass boost*", "key Cmd+z", "gone button.nav::Bass boost*", mac, "shot mac-channel"],
  "mac-settings": ["go /?mac", "click button.nav::Settings", "see .row::Start at login", "click button::Check now", "see .row small::This is the newest version", "see .shortcut::⌃⇧F10", mac, "shot mac-settings", "click .shortcut::⌃⇧F10", "key Ctrl+Cmd+K", "see .shortcut::⌃⌘K", "wait 200", "call (() => { if (window.shortcuts['next-sound'] !== 'Ctrl+Super+K') throw new Error(JSON.stringify(window.shortcuts)); })()", "click .shortcut::⌃⌘K", "key Cmd+K", "see .row::Hold Control and Shift with it", mac, "shot mac-shortcut",
    "wheel .page >> 3000", "see .hint::to the Trash", "shot mac-settings-end", "click button.nav::Plugins", "click .row-link", "see .row::away from the Mac", mac, "click button.nav::Settings", "click button.button::View log", "see h2::Log", mac],
  "mac-agent": [...macPlaying, "call window.agent(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).then(async (hello) => { const ask = (method, params) => window.agent(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })); const all = hello + (await ask('tools/list')) + (await ask('tools/call', { name: 'get_state', arguments: {} })) + (await ask('tools/call', { name: 'get_mic', arguments: {} })); const word = all.match(/.{60}(Windows|VB-CABLE|FreeSeries Mic|Atmos|spatial).{60}/); if (word) throw new Error(word[0]); if (!all.includes('get_state')) throw new Error(all.slice(0, 300)); })"],
  // The mic's shortcut: off is as easy to see as live, and each way has its sound, "on" only once the voice goes out.
  "mic-hotkey": [...live, "call (() => { window.notes = []; const make = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { const o = make.call(this), start = o.start; o.start = (at) => (window.notes.push(o.frequency.value), start.call(o, at)); return o; }; })()",
    "click button.nav::Mixer", "call window.hotkey('mic')", "see button.status::Mic off", "gone button.status::Mic live", "shot mic-hotkey-off", "call (() => { if (window.notes.join() !== '587,392') throw new Error(window.notes.join()); })()",
    "call window.hotkey('mic')", "see button.status::Mic live", "wait 300", "call (() => { if (window.notes.join() !== '587,392,587,880') throw new Error(window.notes.join()); })()",
    // It fails to open: no sound says it is on.
    "call window.hotkey('mic')", "see button.status::Mic off", "call window.stick(); window.hotkey('mic')", "see button.status::Mic failed", "wait 1200", "shot mic-hotkey-fails", "call (() => { if (window.notes.length !== 6) throw new Error(window.notes.join()); })()",
    "call window.hotkey('mic')", "see button.status::Mic off", "size 860x600", "wait 200", "shot mic-hotkey-small", "inview button.status::Mic off", "click button.status::Mic off", "see h2::You talk into"],
  // No microphone picked: the shortcut does nothing.
  "mic-hotkey-none": [...playing, "call window.hotkey('mic')", "wait 300", "gone button.status::Mic", "see button.status::Playing on"],
  // From the panel of 2026-12-31. The hidden file field sat outside the window, so tabbing to Import slid the whole app up.
  "import-tab": ["go /", "click button.nav::Settings", "wait 300", "call [...document.querySelectorAll('.page button')].find((b) => b.textContent.trim() === 'Export').focus()", "key Tab", "wait 200", "shot import-tab",
    "call (() => { const at = document.activeElement; if (at.type !== 'file') throw new Error('not on Import'); if (document.documentElement.scrollTop) throw new Error(`the app slid up ${document.documentElement.scrollTop} px`); if (getComputedStyle(at.closest('label')).outlineStyle === 'none') throw new Error('no focus ring'); })()"],
  // Tab stays in the band being typed.
  "band-tab": [...playing, "click button.nav::Everything", "click .bands button::Add band", "click .bands button::Add band", "click input[aria-label=\"Band 2 frequency\"]", "key Ctrl+a", "type 3200", "key Tab", "key Ctrl+a", "type -3", "key Tab", "key Ctrl+a", "type 2", "key Tab", "wait 200", "shot band-tab",
    "value input[aria-label=\"Band 2 frequency\"] >> 3.2 kHz", "value input[aria-label=\"Band 2 gain\"] >> \u22123.0 dB", "value input[aria-label=\"Band 2 width (Q)\"] >> 2.00", "value input[aria-label=\"Band 1 gain\"] >> 0.0 dB",
    "click input[aria-label=\"Band 1 width (Q)\"]", "key Tab", "call (() => { const at = document.activeElement.getAttribute('aria-label'); if (at !== 'Select band 2') throw new Error(at); })()", "key Shift+Tab", "call (() => { const at = document.activeElement.getAttribute('aria-label'); if (at !== 'Band 1 width (Q)') throw new Error(at); })()"],
  "preset-arrows": [...playing, "click button.preset-trigger", "see [role=dialog]", "key ArrowDown", "wait 100", "shot preset-arrows", "key Enter", "gone .preset-trigger-name::Flat",
    "click button.nav::Everything", "click button.preset-trigger", "see [role=dialog]", "key ArrowUp", "key Enter", "see .preset-trigger-name::Flat"],
  // Keep 2 stays where it is when the names are shown.
  "blind-still": [...playing, "click button.nav::Everything", "click button.tool::Compare blind", "click .compare-form button", "see .blind", "call window.at = JSON.stringify([...document.querySelectorAll('.blind button')].slice(0, 6).map((b) => b.getBoundingClientRect()))", "click button::Show names", "see .blind-detail", "wait 200", "shot blind-still",
    "call (() => { const now = JSON.stringify([...document.querySelectorAll('.blind button')].slice(0, 6).map((b) => b.getBoundingClientRect())); if (now !== window.at) throw new Error(`${window.at} became ${now}`); })()"],
  // Everything between the app and the ears, and what "EQ off" leaves on.
  "signal-path": ["go /?media&chat", ...playing.slice(1), "click button.nav::Chat", "click button.tool::Signal path", "see .path .is-idle::Remove noise", "see .path li::Always on", "shot path-flat", "key Escape",
    "click button.preset-trigger", "click button.preset-row::Voice clarity", "click button.tool::Signal path", "see .path li::4 bands, preamp \u22123.5 dB", "inview .popover", "shot path-voice", "key Escape",
    "click .toolbar button::EQ off", "click button.tool::Signal path", "see .path .is-idle::EQ", "see .popover .hint::The EQ is off", "size 860x600", "wait 200", "inview .popover", "inview .eq-tools", "shot path-off-small"],
  "game-presets": [...playing, "click button.preset-trigger", "see .preset-row::CS2, Valorant", "see .preset-row::Apex, Warzone", "inview .popover", "shot game-presets", "click button.preset-row::Battle royale", "see .preset-trigger-name::Battle royale"],
  "paste-preset": [...playing, "click button.nav::Everything", "click button.tool::Import or copy", "click .popover button::Paste text", "see .paste-form button:disabled", "type hello", "click .paste-form button", "see .popover .notice::no EQ in that text", "inview .popover", "shot paste-wrong",
    "key Ctrl+a", "click .paste-form textarea", "key Ctrl+a", "type Preamp: -4 dB\nFilter 1: ON PK Fc 100 Hz Gain 4 dB Q 1.00", "shot paste", "click .paste-form button", "gone .popover", "see .preset-trigger-name::Pasted", "value input[aria-label=\"Band 1 gain\"] >> +4.0 dB"],
  // The fader has its own numbers, and what the balance takes off is written down.
  "fader-scale": ["go /?media&chat", ...playing.slice(1), nav("Mixer"), "see .fader-scale", "shot fader-scale", "call (() => { const f = document.querySelector('.fader'), cap = f.getBoundingClientRect(), tick = [...document.querySelectorAll('.strip-col .fader-scale')[0].children][2].getBoundingClientRect(); const at = cap.top + 6 + 0.499 * (cap.height - 12); if (Math.abs(tick.top + tick.height / 2 - at) > 1) throw new Error(`\u221212 stands at ${tick.top + tick.height / 2}, the cap would be at ${at}`); })()",
    "click .crossfade input", "key ArrowRight", "key ArrowRight", "see section[aria-label=\"Game channel\"] output small::Balance \u22121.8", "inview .strip-foot .mute", "shot fader-balance", "size 860x600", "wait 200", "inview section[aria-label=\"Chat channel\"] .mute", "inview .console-foot", "shot fader-small", "size 1920x1040", "wait 200", "shot fader-big", ...[[1920, 1040], [1040, 700], [860, 600]].flatMap(([w, h]) => [`size ${w}x${h}`, "wait 200", "call (() => { const ends = [...document.querySelectorAll('.strip-fader .meter')].map((m) => Math.round(m.getBoundingClientRect().bottom)); if (new Set(ends).size !== 1) throw new Error(`the meters end at ${ends}`); })()"]),
    "click li.app::Spotify", "key ArrowRight", "see .console-foot .hint::Chat too quiet?"],
  // Start keeps its place, and nothing that undoes an Add comes under the pointer.
  "start-still": ["go /", "see button.button-primary::Start", "call window.top0 = document.querySelector('.list-head .button').getBoundingClientRect().top", ...["Add Headphones", "Add Odyssey"].flatMap((add) => [`click button[aria-label^="${add}"]`, "wait 300", "call (() => { const at = document.querySelector('.list-head .button').getBoundingClientRect().top; if (at !== window.top0) throw new Error(`Start went from ${window.top0} to ${at}`); const on = document.querySelector('.icon-button.is-danger:hover'); if (on) throw new Error(`under the pointer now: ${on.outerHTML.slice(0, 200)}`); })()", "shot start-still"])],
  "channel-remove": ["go /?media&chat", ...playing.slice(1), "click button.nav::Devices", "click button[aria-label=\"Remove the Media channel\"]", "see .row::Its apps go back to Game", "shot channel-remove-ask", "click button::Keep it", "gone button::Remove Media", "call window.failSetup('Setup needs administrator rights to change the audio devices. Nothing was changed.')",
    "click button[aria-label=\"Remove the Media channel\"]", "click button::Remove Media", "see .row::Waiting for Windows", "see .notice::Nothing was changed", "shot channel-remove-refused", "click button[aria-label=\"Remove the Media channel\"]", "click button::Remove Media", "gone .row::FreeSeries Media", "gone .notice::Nothing was changed", "see .row::FreeSeries Chat", "shot channel-removed",
    "click button.nav::Mixer", "see button::Add Media channel", "see section[aria-label=\"Chat channel\"]", "see button.status::Playing on"],
  // Any agent can be connected, not one maker's.
  "agent-connect": ["go /", "call window.copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => void window.copied.push(text) } })", "click button.nav::Settings", "gone .row::Connect your agent", "click .row::Let an agent tune your sound", "see .row::Connect your agent", "click .agent-copy::Copy setup", "see .agent-copy::Copied", "wheel .page >> 250", "wait 200", "inview .row::One command for the terminal", "shot agent-connect",
    "call (() => { const text = window.copied[0]; if (!/Streamable HTTP/.test(text) || !/47630\\/mcp/.test(text) || !/Bearer \\S{8}/.test(text)) throw new Error(text); })()", "size 860x600", "wait 200", "click .agent-copy::Copy command", "inview .row::Connect your agent", "shot agent-connect-small"],
  // The search begins with the headset's own name; typing replaces it.
  "correction-search": ["go /", "click button[aria-label=\"Add Headphones (Arctis Nova Pro Wireless)\"]", "click .page button::Find yours", "see input[type=search]", "type HD 650", "value input[type=search] >> HD 650"],
};
