// The README's pictures. From app/, on a port of your own:
//   npx tsc && npx vite build --outDir <temp>/dist && npx vite preview --outDir <temp>/dist --port 4199 --strictPort
// then: node ../tools/readme-shots.mjs http://localhost:4199/ ../docs/screenshots
//
// Drives the production build over CDP, so the mock backend stands in for the
// engine and there is no "dev" badge on the brand. The settings below are what
// someone who uses the app has (three channels, each with its own sound, a
// headset first in the list): a fresh profile shows empty states, which is not
// what the README is for. 1040x700, the app's own window size, at 2x.
// It exits with 1 when something it should click or show is missing.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN } from "../app/src/builtin.ts";

const [url, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const chrome = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const profile = mkdtempSync(join(tmpdir(), "shoot-"));
const proc = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--hide-scrollbars", "--disable-lcd-text", "about:blank"], { stdio: "ignore" });
const activePort = () => { try { return readFileSync(join(profile, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0]; } catch { return null; } };
let targets = null;
for (let i = 0; i < 75 && !targets; i++) {
  const port = activePort();
  if (port) targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => null);
  if (!targets) await new Promise((r) => setTimeout(r, 200));
}
if (!targets) { console.error("Chrome did not start"); proc.kill(); process.exit(1); }

const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const evalJs = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) console.error("js:", r.result.exceptionDetails.text, r.result.exceptionDetails.exception?.description);
  return r.result?.result?.value;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));


let failed = false;
const fail = (why) => { console.error(why); failed = true; };

const CLICK = `(sel, text) => { const el = [...document.querySelectorAll(sel)].find(e => (e.textContent||'').trim().includes(text)); if (!el) return 'missing: ' + sel + ' ' + text; el.click(); return 'ok'; }`;
const click = async (sel, text) => {
  const r = await evalJs(`(${CLICK})(${JSON.stringify(sel)}, ${JSON.stringify(text ?? "")})`);
  if (r !== "ok") fail(r);
  await wait(300);
};
const see = async (expr, what) => {
  for (let i = 0; i < 80; i++) {
    if (await evalJs(`!!(${expr})`)) return;
    await wait(100);
  }
  fail(`not on the page: ${what}`);
};

const shot = async (name, clip) => {
  if (failed) return; // never over a good picture
  await wait(500);
  const { result } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, ...(clip && { clip: { x: 0, y: 0, scale: 1, ...clip } }) });
  writeFileSync(join(out, name + ".png"), Buffer.from(result.data, "base64"));
  console.log("shot", name);
};

const size = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });

const sound = (name) => ({ presetName: name, preset: BUILTIN.find((b) => b.name === name).preset });
const band = (kind, fc, gainDb, q) => ({ kind, fc, gainDb, q });
const settings = {
  running: true,
  outputs: [
    {
      id: "wasapi:arctis",
      name: "Headphones (Arctis Nova Pro Wireless)",
      // AutoEq's own numbers for this headset, measured by Rtings.
      correction: { name: "SteelSeries Arctis Nova Pro Wireless", source: "Rtings on Bruel & Kjaer 5128", preset: { preampDb: -5.8, bands: [band("lowShelf", 105, 0.2, 0.7), band("peak", 4875, 6.6, 1.76), band("peak", 135, -4.2, 1.42), band("peak", 9266, -5.2, 1.3), band("peak", 387, 4, 2.26), band("highShelf", 10000, 1.9, 0.7), band("peak", 1478, -2.5, 1.17), band("peak", 53, 3.3, 3.32), band("peak", 76, -1.3, 2.44), band("peak", 3768, 2.7, 6)] } },
    },
    { id: "wasapi:hdmi", name: "Odyssey G65B (NVIDIA High Definition Audio)" },
    { id: "wasapi:rtk", name: "Speakers (Realtek(R) Audio)" },
  ],
  channels: {
    main: { volume: 0.9, muted: false, ...sound("Footsteps") },
    media: { volume: 0.6, muted: false, ...sound("Bass boost") },
    chat: { volume: 0.8, muted: false, ...sound("Voice clarity"), noiseRemoval: 0.8, evenOut: 0.5 },
  },
  library: [
    { name: "Ranked night", preset: { preampDb: -4, bands: [band("lowShelf", 100, -3, 0.71), band("peak", 3000, 4, 1.2)] } },
    { name: "Movies", preset: { preampDb: -3, bands: [band("lowShelf", 80, 3, 0.71), band("peak", 2500, 2, 1)] } },
  ],
  assignments: { Spotify: "media", chrome: "media", Discord: "chat" },
  mic: {
    list: [
      { id: "mic:arctis", name: "Microphone (7- Arctis Nova Pro Wireless)" },
      { id: "mic:rtk", name: "Microphone Array (Realtek(R) Audio)" },
    ],
    chosen: null, autoSwitch: true, on: true, strength: 0.8, volumeDb: 3, evenOut: 0.4, monitor: false,
    eq: { preampDb: -2, bands: [band("lowShelf", 120, -4, 0.71), band("peak", 3500, 2, 1)] },
  },
};
const version = JSON.parse(readFileSync(new URL("../app/package.json", import.meta.url), "utf8")).version;

await send("Page.enable");
await send("Runtime.enable");
await size(1040, 700);
// Spatial sound on Game only, as it should be: the mock starts with it on the monitor as well.
await send("Page.addScriptToEvaluateOnNewDocument", { source: `
  sessionStorage.setItem("spatial", '{"wasapi:hdmi":"off"}');
  sessionStorage.setItem("version", ${JSON.stringify(version)});
  localStorage.getItem("freeseries") ?? localStorage.setItem("freeseries", ${JSON.stringify(JSON.stringify(settings))});
` });
await send("Page.navigate", { url: new URL("?media&chat", url).href });
await see("document.querySelector('button.status')?.textContent.includes('Arctis')", "playing on the headset");
await wait(1500); // the apps are sorted onto their channels

// 1. Mixer, at a moment when the music plays too: the mock's comes and goes.
await click("button.nav", "Mixer");
await see("Math.sin(performance.now() / 1000 * 0.6) > 0.3", "music on Media");
await shot("mixer");

// 2. The equalizer
await click("button.nav", "Game");
await shot("equalizer");

// 3. The preset menu
await click("button.preset-trigger");
await evalJs("document.activeElement?.blur()"); // no focus ring
await shot("presets");

// 4. Blind A/B. The form starts with the preset in use against another one.
await evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
await evalJs(`[...document.querySelectorAll('button.tool')].find(e => e.textContent.includes('Compare blind')).click()`);
await wait(200);
await click("form.compare-form button", "Start");
await shot("blind");
await click("button", "Keep neither");

// 5. Mic
await click("button.nav", "Mic");
await shot("mic");

// 6. Devices
await click("button.nav", "Devices");
await shot("devices");

// 7. Settings
await click("button.nav", "Settings");
await click("label.row", "Start with Windows");
await click("button", "Check now");
await wait(600);
await shot("settings");

// 8. The panel over the tray icon: a window of its own, 320 wide and as high as what is in it.
await size(320, 700);
await send("Page.navigate", { url: new URL("?flyout", url).href });
await see("document.querySelector('.flyout footer button')", "the tray panel");
await shot("panel", { width: 320, height: await evalJs("Math.floor(document.querySelector('.flyout').getBoundingClientRect().height)") });

ws.close();
proc.kill();
process.exit(failed ? 1 : 0);
