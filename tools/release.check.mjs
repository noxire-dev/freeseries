// Runs with `npm run check` in app/: who gets which release, and that the core stays one core.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { last, newer, notes, parse, reaches, refuse } from "./release.mjs";

assert.deepEqual(parse("v0.5.0"), { system: null, version: "0.5.0" });
assert.deepEqual(parse("macos-v0.5.10"), { system: "macos", version: "0.5.10" });
for (const no of ["0.5.0", "v0.5", "beos-v0.5.0", "v0.5.0-rc1"]) assert.equal(parse(no), null, no);
assert(newer("0.10.0", "0.9.9") && newer("1.0.0", "0.99.99") && !newer("0.5.0", "0.5.0") && !newer("0.4.9", "0.5.0"));

const tags = ["v0.4.0", "v0.4.1", "v0.5.0", "windows-v0.5.1", "macos-v0.5.2", "windows-v0.5.10", "something"];
assert.equal(last(tags, "windows").tag, "windows-v0.5.10", "by number, not by letter");
assert.equal(last(tags, "macos").tag, "macos-v0.5.2");
assert.equal(last(["something"], "macos"), null);

for (const [file, who] of Object.entries({
  "src/eq.rs": "core",
  "src/platform/mod.rs": "core",
  "app/src/platform/index.ts": "core",
  "app/src-tauri/tauri.conf.json": "core",
  "Cargo.lock": "core",
  "src/platform/windows/native.rs": "windows",
  "app/src-tauri/src/platform/macos/setup.rs": "macos",
  "app/src/platform/macos.ts": "macos",
  "app/src-tauri/tauri.windows.conf.json": "windows",
  "app/src-tauri/resources/setup.ps1": "windows",
  "app/src-tauri/windows/hooks.nsh": "windows",
  "app/src-tauri/Info.plist": "macos",
  "app/src/eqmath.check.ts": null,
  "README.md": null,
  "site/index.html": null,
  "app/src-tauri/tauri.dev.conf.json": null,
})) assert.equal(reaches(file), who, file);

const repo = (versions, changed = []) => ({ version: (s) => versions[s], tags, changed: () => changed });
const both = (v) => ({ windows: v, macos: v });
assert.equal(refuse("v0.6.0", repo(both("0.6.0"), ["src/eq.rs"])), null);
assert.match(refuse("v0.5.5", repo(both("0.5.5"))), /Windows already has 0.5.10/, "a core release behind a system's own is one it never sees");
assert.match(refuse("v0.6.0", repo({ windows: "0.6.0", macos: "0.5.2" })), /macOS is at 0.5.2/);
assert.equal(refuse("macos-v0.5.3", repo({ windows: "0.5.10", macos: "0.5.3" }, ["src/platform/macos/taps.rs", "README.md", "src/platform/windows/mic.rs"])), null);
assert.match(refuse("macos-v0.5.3", repo({ macos: "0.5.3" }, ["src/eq.rs"])), /the core changed since macos-v0.5.2.*src\/eq.rs/);
assert.match(refuse("nonsense", repo(both("0.6.0"))), /no release/);
assert.equal(refuse("macos-v0.5.2", repo({ macos: "0.5.2" })), null, "the tag is already there when CI looks");

const log = "# Changelog\n\n## Windows 0.5.1\n\n- One\n\n## 0.5.0\r\n\r\n- Two\r\n\r\n## 0.4.1\n";
assert.equal(notes(log, parse("windows-v0.5.1")), "- One");
assert.equal(notes(log, parse("v0.5.0")), "- Two");
assert.throws(() => notes(log, parse("v0.5.1")), /nothing under "## 0.5.1"/);
assert.throws(() => notes(log, parse("v0.4.1")), /nothing/);

// The core doesn't ask which system it is on. What may, and why, is in AGENTS.md.
const root = fileURLToPath(new URL("..", import.meta.url));
const asks = /cfg!?\((not\()?(any\(|all\()?(windows|unix|target_os)|\bstd::os::|\b(windows|objc2\w*)::|\bMAC\b/;
const may = { "src/main.rs": 2, "app/src-tauri/src/files.rs": 1, "app/src/main.tsx": 0, "app/src/api.ts": Infinity };
for (const file of execFileSync("git", ["ls-files", "src", "app/src", "app/src-tauri/src"], { cwd: root, encoding: "utf8" }).split("\n").filter((f) => /\.(rs|tsx?)$/.test(f) && !f.includes("/platform/"))) {
  const lines = readFileSync(root + file, "utf8").split("\n").map((l, i) => `${file}:${i + 1}: ${l.trim()}`).filter((l) => asks.test(l.slice(l.indexOf(": "))));
  assert(lines.length <= (may[file] ?? 0), `the core asks which system it runs on. That belongs in platform/ (AGENTS.md):\n${lines.join("\n")}`);
}
console.log("release lines ok");
