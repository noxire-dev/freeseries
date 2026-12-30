// Which release goes to whom. The core is the same for everyone, `platform/` is not (AGENTS.md, Core and platforms):
//   v0.5.0          the core changed: every system gets 0.5.0
//   windows-v0.5.1  only Windows' part changed: only Windows is asked to update
//   macos-v0.5.2    the same for a Mac
//
//   node tools/release.mjs                    what changed since each system's last release, and the release that needs
//   node tools/release.mjs 0.5.0              writes the version of a release for everyone into every file that has one
//   node tools/release.mjs windows 0.5.1      the same for one system
//   node tools/release.mjs version windows    the version a build for that system gets
//   node tools/release.mjs tag <tag>          CI: stops unless this commit is that release; says which systems to build
//   node tools/release.mjs assemble <tag> <dir> [systems]   CI: completes what was built to what the release page holds
//
// GitHub has one latest release, and installed copies and download links ask that one. So every release holds the newest
// files of every system: what this one didn't build is carried over from the one before, version and all.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** `manifest` is what installed copies ask for: one per system, because each has its own newest version. */
export const SYSTEMS = {
  windows: { name: "Windows", manifest: "latest.json", target: "windows-x86_64", update: "FreeSeries-setup.exe", files: ["FreeSeries-setup.exe", "FreeSeries-setup.exe.sha256"] },
  macos: { name: "macOS", manifest: "latest-macos.json", target: "darwin-aarch64", update: "FreeSeries.app.tar.gz", files: ["FreeSeries.dmg", "FreeSeries.dmg.sha256", "FreeSeries.app.tar.gz"] },
};
const ALL = Object.keys(SYSTEMS);
const REPO = "https://github.com/noxire-dev/freeseries";

/** `system` null: for everyone. Null for a tag that is no release. */
export function parse(tag) {
  const m = /^(?:([a-z]+)-)?v(\d+\.\d+\.\d+)$/.exec(tag);
  return m && (!m[1] || m[1] in SYSTEMS) ? { system: m[1] ?? null, version: m[2] } : null;
}

export function newer(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at] > y[at];
}

/** The last release a system got, of all these tags. */
export function last(tags, system) {
  return tags.map((tag) => ({ tag, ...parse(tag) })).filter((t) => t.version && (!t.system || t.system === system)).reduce((a, b) => (a && !newer(b.version, a.version) ? a : b), null);
}

/** Who a changed file reaches: "core" (everyone), one system, or null when it isn't in the app. */
export function reaches(file) {
  const own = /\/platform\/([a-z]+)(?:\/|\.ts$)/.exec(file)?.[1] ?? /^app\/src-tauri\/tauri\.([a-z]+)\.conf\.json$/.exec(file)?.[1];
  if (own in SYSTEMS) return own;
  if (/^app\/src-tauri\/(windows|resources)\//.test(file)) return "windows";
  if (/^app\/src-tauri\/(macos\/|Info\.plist$)/.test(file)) return "macos";
  if (/\.check\.ts$|^app\/src-tauri\/(gen\/|tauri\.(dev|release)\.conf\.json$)/.test(file)) return null;
  return /^(src|app\/src|app\/src-tauri|app\/public)\/|^(app\/)?(Cargo\.(toml|lock)|package(-lock)?\.json|index\.html|vite\.config\.ts)$/.test(file) ? "core" : null;
}

/** Why this can't be released, or null. `version`: what the files say. `changed`: files since that system's last release. */
export function refuse(tag, { version, tags, changed }) {
  const release = parse(tag);
  if (!release) return `${tag} is no release: v1.2.3 is for everyone, ${ALL.map((s) => `${s}-v1.2.3`).join(" or ")} for one system`;
  for (const system of release.system ? [release.system] : ALL) {
    if (version(system) !== release.version) return `tag ${tag}, but ${SYSTEMS[system].name} is at ${version(system)}. Run: node tools/release.mjs ${release.system ? `${system} ` : ""}${release.version}`;
    const before = last(tags.filter((t) => t !== tag), system);
    if (before && !newer(release.version, before.version)) return `${SYSTEMS[system].name} already has ${before.version}: installed copies would never take ${release.version}`;
    const core = release.system && before ? changed(before.tag).filter((f) => reaches(f) === "core") : [];
    if (core.length) return `the core changed since ${before.tag}, and that is for everyone. Release v${release.version} instead. ${core.slice(0, 5).join(", ")}${core.length > 5 ? ` and ${core.length - 5} more` : ""}`;
  }
  return null;
}

/** The part of CHANGELOG.md for a release: under "## 0.5.0", or "## Windows 0.5.1" for one system. */
export function notes(changelog, { system, version }) {
  const title = `## ${system ? `${SYSTEMS[system].name} ` : ""}${version}`;
  const text = changelog.replaceAll("\r\n", "\n").split(/^(?=## )/m).find((part) => part.split("\n")[0].trim() === title);
  const body = text?.split("\n").slice(1).join("\n").trim();
  if (!body) throw new Error(`CHANGELOG.md says nothing under "${title}"`);
  return body;
}

/** What stands under the notes of a release that leaves a system where it was. `carried`: system to version. */
export function unchanged(carried) {
  return Object.entries(carried).map(([system, version]) => `The ${SYSTEMS[system].name} download here is still ${version}: nothing changed for it.`).join("\n");
}

const root = fileURLToPath(new URL("..", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
const text = (file) => readFileSync(join(root, file), "utf8");
const conf = (system) => `app/src-tauri/tauri.${system ? `${system}.` : ""}conf.json`;
const versionOf = (system) => JSON.parse(text(conf(system))).version ?? JSON.parse(text(conf(null))).version;
const releases = () => git("tag").filter(parse);
const changedSince = (tag) => git("diff", "--name-only", tag);

function swap(file, pattern, to) {
  const before = text(file);
  if (!pattern.test(before)) throw new Error(`no version found in ${file}`);
  writeFileSync(join(root, file), before.replace(pattern, to));
}

function setVersion(system, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${version} is no version like 1.2.3`);
  const own = (s, v) => {
    const { version: _, ...rest } = JSON.parse(text(conf(s)));
    writeFileSync(join(root, conf(s)), JSON.stringify(v ? { version: v, ...rest } : rest, null, 2) + "\n");
  };
  if (system) return own(system, version);
  for (const s of ALL) if (JSON.parse(text(conf(s))).version) own(s, null);
  swap(conf(null), /("version": ")[^"]+/, `$1${version}`);
  swap("app/package.json", /("version": ")[^"]+/, `$1${version}`);
  swap("app/package-lock.json", /("version": ")[^"]+("[\s\S]*?"version": ")[^"]+/, `$1${version}$2${version}`);
  for (const file of ["app/src-tauri/Cargo.toml", "app/src-tauri/Cargo.lock"]) swap(file, /(name = "freeseries-app"\r?\nversion = ")[^"]+/, `$1${version}`);
}

function assemble(tag, dir, systems) {
  const release = parse(tag);
  const gh = (...args) => execFileSync("gh", [...args, "-R", REPO], { encoding: "utf8" });
  const before = JSON.parse(gh("release", "view", "--json", "tagName,assets"));
  const carried = {};
  for (const [system, s] of Object.entries(SYSTEMS)) {
    if (systems.includes(system)) {
      const signature = readFileSync(join(dir, `${s.update}.sig`), "utf8").trim();
      const url = `${REPO}/releases/download/${tag}/${s.update}`;
      writeFileSync(join(dir, s.manifest), JSON.stringify({ version: release.version, platforms: { [s.target]: { signature, url } } }, null, 2) + "\n");
    } else if (before.assets.some((a) => a.name === s.manifest)) {
      gh("release", "download", before.tagName, "--dir", dir, ...[...s.files, s.manifest].flatMap((f) => ["--pattern", f]));
      carried[system] = JSON.parse(readFileSync(join(dir, s.manifest), "utf8")).version;
    } else continue; // never released
    const missing = [...s.files, s.manifest].filter((f) => !existsSync(join(dir, f)));
    if (missing.length) throw new Error(`${s.name} would go missing from the release: no ${missing.join(", ")}`);
  }
  if (!existsSync(join(dir, SYSTEMS.windows.manifest))) throw new Error("installed copies on Windows ask for latest.json, and it isn't here");
  writeFileSync(join(dir, "notes.md"), [notes(text("CHANGELOG.md"), release), unchanged(carried)].filter(Boolean).join("\n\n") + "\n");
}

function overview() {
  const tags = releases();
  const waits = Object.fromEntries(ALL.map((system) => {
    const before = last(tags, system);
    const files = before ? changedSince(before.tag).map((f) => [f, reaches(f)]) : [];
    const count = (who) => files.filter(([, r]) => r === who).length;
    console.log(`${SYSTEMS[system].name}: at ${before?.tag ?? "nothing yet"}. Changed since: ${count("core")} files of the core, ${count(system)} of its own`);
    return [system, { core: count("core"), own: count(system) }];
  }));
  const own = ALL.filter((s) => waits[s].own);
  if (ALL.some((s) => waits[s].core)) console.log("The core changed: that is a release for everyone, v<version>");
  else console.log(own.length ? own.map((s) => `Only ${SYSTEMS[s].name} changed: ${s}-v<version>`).join("\n") : "Nothing to release");
}

function main([what, ...rest]) {
  if (!what) return overview();
  if (what === "version") return console.log(versionOf(rest[0]));
  if (what === "tag") {
    const why = refuse(rest[0], { version: versionOf, tags: releases(), changed: changedSince });
    if (why) throw new Error(why);
    const release = parse(rest[0]);
    notes(text("CHANGELOG.md"), release);
    for (const s of ALL) console.log(`${s}=${!release.system || release.system === s}`);
    return console.log(`title=FreeSeries ${release.version}${release.system ? ` for ${SYSTEMS[release.system].name}` : ""} (beta)`);
  }
  if (what === "assemble") return assemble(rest[0], rest[1], rest.slice(2));
  const [system, version] = what in SYSTEMS ? [what, rest[0] ?? ""] : [null, what];
  setVersion(system, version);
  console.log(`${system ? SYSTEMS[system].name : "Everyone"} is at ${version}. Next: "## ${system ? `${SYSTEMS[system].name} ` : ""}${version}" in CHANGELOG.md, then the tag ${system ? `${system}-` : ""}v${version}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`release: ${e.message}`);
    process.exit(1);
  }
}
