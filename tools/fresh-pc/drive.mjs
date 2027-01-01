// Clicks through the real app over its WebView's debugging port. Called by run.ps1.
//   node drive.mjs setup <out> | cable <out> | update <out> <version> | upgraded <out> <version> | channels <out>
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const [part, out, version] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function attach() {
  for (let i = 0; i < 120; i++) {
    const page = await fetch("http://127.0.0.1:9333/json/list").then((r) => r.json(), () => []).then((all) => all.find((t) => t.type === "page" && !t.url.includes("flyout")));
    if (page) {
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((r, fail) => (ws.addEventListener("open", r), ws.addEventListener("error", fail)));
      return ws;
    }
    await sleep(500);
  }
  throw new Error("the app's page never came up");
}

let ws = await attach();
let id = 0;
const send = (method, params = {}) => new Promise((resolve, fail) => {
  const mine = ++id;
  const timer = setTimeout(() => fail(new Error(`no answer to ${method}`)), 30_000);
  const read = (e) => {
    const m = JSON.parse(e.data);
    if (m.id !== mine) return;
    clearTimeout(timer);
    ws.removeEventListener("message", read);
    resolve(m.result);
  };
  ws.addEventListener("message", read);
  ws.send(JSON.stringify({ id: mine, method, params }));
});
const js = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const shot = async (name) => {
  const r = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
  if (r?.data) writeFileSync(join(out, `${name}.png`), Buffer.from(r.data, "base64"));
};
const text = () => js("document.body?.innerText ?? ''");
async function see(what, seconds = 20) {
  for (let i = 0; i < seconds * 4; i++) {
    if ((await text()).includes(what)) return console.log(`ok   sees "${what}"`);
    await sleep(250);
  }
  await shot(`${part}-failed`);
  throw new Error(`never saw "${what}". The page says:\n${await text()}`);
}
async function click(label) {
  for (let i = 0; i < 60; i++) {
    if (await js(`(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}) && !b.disabled); b?.click(); return !!b; })()`)) return console.log(`ok   clicks "${label}"`);
    await sleep(250);
  }
  await shot(`${part}-failed`);
  throw new Error(`no button "${label}". The page says:\n${await text()}`);
}

/** Waits until the page that answers is the new version's. */
async function newVersion() {
  ws.close();
  for (let i = 0; ; i++) {
    ws = await attach().catch(() => ws);
    const now = await Promise.race([js(`window.__TAURI_INTERNALS__.invoke("about").then((a) => a.version)`), sleep(3000)]).catch(() => null);
    if (now === version) break;
    if (i > 60) throw new Error(`still ${now} after the update`);
    await sleep(1000);
  }
  console.log(`ok   ${version} came up by itself`);
}

try {
  if (part === "setup") {
    await see("Install the FreeSeries audio device");
    await shot("1-first-start");
    await click("Install");
    await see("Installed as FreeSeries", 120);
    await see("in use now"); // what Windows played on before, picked for them
    await shot("2-installed");
    await click("Start");
    await see("Playing on Test Speakers", 30);
    await click("Open the Mixer");
    await see("Playing on");
    await shot("3-mixer");
  } else if (part === "cable") {
    await see("Clean up my microphone too");
    await shot("7-with-microphone");
    await click("Install");
    await see("Installed as FreeSeries", 180);
    await click("Mic");
    await see("You talk into");
    await shot("8-microphone");
  } else if (part === "channels") {
    // Chat comes after Media went: Windows gives it Media's old place, and it still has to end up as Chat.
    await click("Mixer");
    await click("Add Media channel");
    await see("FreeSeries Media", 90);
    await click("Devices");
    await see("Channel in the Mixer");
    await click("Remove");
    await shot("7-remove-channel");
    await click("Remove Media");
    await see("Waiting for Windows");
    for (let i = 0; (await text()).includes("FreeSeries Media"); i++) {
      if (i > 180) throw new Error(`Media is still there. The page says:\n${await text()}`);
      await sleep(500);
    }
    await click("Mixer");
    await click("Add Chat channel");
    await see("FreeSeries Chat", 90);
    await see("Add Media channel");
    await see("Playing on", 30);
    await shot("7-chat-after-media");
  } else if (part === "upgraded") {
    await newVersion();
    await see("Playing on", 40);
    await see("Test Speakers");
    await click("Settings");
    await see("Start with Windows");
    await sleep(1000);
    if (!(await js(`[...document.querySelectorAll(".row")].find((r) => r.textContent.includes("Start with Windows")).querySelector("input").checked`))) throw new Error("Start with Windows was switched off");
    console.log("ok   output and Start with Windows are as they were");
    await shot("6-upgraded");
  } else {
    await click("Settings");
    await see("FreeSeries 0.0.1"); // or finding the new version below would prove nothing
    await click("Check now");
    await see(`${version} is out`);
    await shot("4-update");
    await click("Update");
    await sleep(2000);
    await newVersion();
    // Straight to playing, on what was picked in setup: the settings came along.
    await see("Playing on", 40);
    await see("Test Speakers");
    await shot("5-updated");
  }
} catch (e) {
  console.error(`FAILED: ${e.message}`);
  process.exit(1);
}
process.exit(0);
