// The README's screenshots. From app/: npm run build && npm run preview -- --port 4199
// then: node ../tools/readme-shots.mjs http://localhost:4199/ ../docs/screenshots
//
// Drives the production build over CDP, so the mock backend stands in for the
// engine and there is no "dev" badge on the brand. It sets the app up first
// (three outputs playing, a Media channel, two microphones, a preset loaded)
// because a fresh profile shows the empty state, which is not what the README
// is for. 1040x700, the app's own window size, at 2x.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const chrome = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const profile = mkdtempSync(join(tmpdir(), "shoot-"));
const proc = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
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

const CLICK = `(sel, text) => { const el = [...document.querySelectorAll(sel)].find(e => (e.textContent||'').trim().includes(text)); if (!el) return 'missing: ' + sel + ' ' + text; el.click(); return 'ok'; }`;
const click = async (sel, text) => {
  const r = await evalJs(`(${CLICK})(${JSON.stringify(sel)}, ${JSON.stringify(text ?? "")})`);
  if (r !== "ok") console.error(r);
  await wait(450);
};

const shot = async (name) => {
  await wait(700);
  const { result } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(out, name + ".png"), Buffer.from(result.data, "base64"));
  console.log("shot", name);
};

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1040, height: 700, deviceScaleFactor: 2, mobile: false });
// Spatial sound on Game only, as it should be: the mock starts with it on the monitor as well.
await send("Page.addScriptToEvaluateOnNewDocument", { source: `sessionStorage.setItem("spatial", '{"wasapi:hdmi":"off"}')` });
await send("Page.navigate", { url });
await wait(3000);
// The analyser line moves; a fixed seed is not available, so just let it settle.

// 0. Set the app up the way someone who uses it has it: outputs chosen and
// playing, three channels, apps sorted onto them.
await click("button.nav", "Mixer");
await click("button", "Add Media channel");
await wait(2200); // the mock takes 1.4 s, as Windows would
await click("button", "Add Chat channel");
await wait(2200);
// Spotify to Media, Discord to Chat: the same move the arrow keys make.
// One press at a time: the strip must re-render before the next press counts from it.
for (const name of ["Spotify", "Discord", "Discord"]) {
  await evalJs(`[...document.querySelectorAll('li.app')].find(e => e.textContent.includes('${name}')).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
  await wait(400);
}
await wait(900);
await click("button.nav", "Devices");
// The list re-renders after each Add, so click them one at a time.
const addOne = async () => {
  await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === 'Add'); if (!b) return 'none'; b.click(); return 'ok'; })()`);
  await wait(700);
};
await addOne();
await addOne();
await addOne();
await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === 'Start'); if (!b) return 'no Start'; b.click(); return 'ok'; })()`);
await wait(2000);

// 1. Mixer
await click("button.nav", "Mixer");
await shot("mixer");

// 2. The equalizer: Game with a built-in preset loaded
await click("button.nav", "Game");
await click("button.preset-trigger");
await click("button.preset-row .row-title, button.preset-row", "Footsteps");
await wait(600);
await evalJs("document.querySelector('.popover') && document.body.click()");
await wait(400);
await shot("equalizer");

// 3. Blind A/B
await click("button.preset-trigger");
await evalJs(`(() => { const d = [...document.querySelectorAll('details.fold')].find(e => e.textContent.includes('Compare two presets blind')); if (d) d.open = true; return !!d; })()`);
await wait(300);
await evalJs(`(() => {
  const f = document.querySelector('form.compare-form');
  if (!f) return 'no form';
  const [a, b] = f.querySelectorAll('select');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
  setter.call(a, 'Footsteps'); a.dispatchEvent(new Event('change', { bubbles: true }));
  setter.call(b, 'Flat'); b.dispatchEvent(new Event('change', { bubbles: true }));
  return a.value + '/' + b.value;
})()`);
await wait(300);
await evalJs(`document.querySelector('form.compare-form button').click()`);
await wait(900);
await shot("blind");
// Leave the test so the next page is clean.
await click("button", "Keep neither");
await wait(500);

// 4. Mic: on, with the list
await click("button.nav", "Mic");
await addOne();
await addOne();
// The on/off switch is the one in the toolbar.
await evalJs(`(() => { const t = document.querySelector('.toolbar input[type=checkbox], .toolbar button[role=switch]'); if (!t) return 'no switch'; t.click(); return 'ok'; })()`);
await wait(2000);
await shot("mic");

// 5. Devices
await click("button.nav", "Devices");
await shot("devices");

console.log(await evalJs("[...document.querySelectorAll('button.nav')].map(e=>e.textContent.trim()).join(' | ')"));
ws.close();
proc.kill();
