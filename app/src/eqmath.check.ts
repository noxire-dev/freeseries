// Runnable check that the drawn curve matches the engine's filters: `npm run check`.
import { bandGainDb, combine, formatPreset, levelMatch, loudnessDb, peakDb, pointDb, totalGainDb, parseValue } from "./eqmath.ts";
import { EMPTY, FLAT, offered, localSettings, changeOutputs, dropRules, editedName, followApps, followOutput, followSpatial, openNow, pushUndo, freeName, keepUnsaved, migrate, nameCustomFlat, ownNames, readSettings, renamePreset, renewPreset, reservedName } from "./store.ts";
import { BUILTIN, MIC_PRESETS } from "./builtin.ts";
import { batteryLow } from "./devices.ts";
import { spaced, watch } from "./pace.ts";
import { muteId, pickedVolume, trayMenu, trayPick, volumeId } from "./tray.ts";
import { DEFAULT_SHORTCUTS, isShortcut, readPress, showKeys, withMic } from "./shortcuts.ts";
import { exportSettings, importSettings } from "./backup.ts";
import { adoptRenamed, balanceChannel, balancePull, channelOfApp, deviceReader, isCable, isCableInput, isFxSounds, isThere, isVirtualDevice, lostNames, micProblem, pickMic, playsPast, rememberNames, REFUSED_AFTER, sameDevice, shortName, stillOff, straysInto, virtualChannels } from "./devices.ts";
import { readSonar, sonarPresets } from "./sonar.ts";
import { migrateMic } from "./store.ts";
import { THIRDS, spoken, tuneVoice } from "./voicetune.ts";
import { OFF, spatialByName, spatialError, spatialMissing } from "./spatial.ts";

const near = (actual: number, expected: number, what: string) => {
  if (Math.abs(actual - expected) >= 0.1) throw new Error(`${what}: got ${actual.toFixed(2)}, expected ${expected}`);
};

near(bandGainDb({ kind: "peak", fc: 1000, gainDb: 6, q: 1 }, 1000), 6, "peak at its centre");
near(bandGainDb({ kind: "peak", fc: 1000, gainDb: 6, q: 1 }, 60), 0, "peak far below its centre");
near(bandGainDb({ kind: "lowShelf", fc: 200, gainDb: -4, q: 1 }, 20), -4, "low shelf plateau");
const highPass = { kind: "highPass" as const, fc: 200, gainDb: 0, q: Math.SQRT1_2 };
near(bandGainDb(highPass, 50), -24.1, "a high pass falls 12 dB per octave");
near(bandGainDb(highPass, 200), -3.01, "and is 3 dB down at its frequency");
near(pointDb(highPass), -3.01, "where its point sits");
if (formatPreset({ preampDb: 0, bands: [highPass] }) !== "Preamp: 0.0 dB\nFilter 1: ON HPQ Fc 200 Hz Q 0.71\n") throw new Error("a high pass as text has no gain");
near(bandGainDb({ kind: "highShelf", fc: 4000, gainDb: 5, q: 1 }, 18000), 5, "high shelf plateau");
// Same band the engine measured on hardware: +6 dB peak at 1 kHz, Q 1.41 read +1.1 dB at 500 Hz.
near(bandGainDb({ kind: "peak", fc: 1000, gainDb: 6, q: 1.41 }, 500), 1.1, "skirt matches the hardware measurement");
near(totalGainDb({ preampDb: -3, bands: [{ kind: "peak", fc: 1000, gainDb: 6, q: 1 }] }, 1000), 3, "preamp adds in");
const correction = { preampDb: -5.8, bands: [{ kind: "peak" as const, fc: 4875, gainDb: 6.6, q: 1.76 }] };
const sound = { preampDb: -4.7, bands: [{ kind: "lowShelf" as const, fc: 110, gainDb: -4, q: 0.71 }] };
const both = combine(correction, sound);
if (both.preampDb !== -10.5 || both.bands.length !== 2) throw new Error(`layers should add up, got ${JSON.stringify(both)}`);
if (combine(undefined, sound) !== sound) throw new Error("no correction means the sound preset as it is");
const text = formatPreset(both);
if (text !== "Preamp: -10.5 dB\nFilter 1: ON PK Fc 4875 Hz Gain 6.6 dB Q 1.76\nFilter 2: ON LSC Fc 110 Hz Gain -4.0 dB Q 0.71\n") throw new Error(`unexpected export:\n${text}`);
// Loudness for a blind A/B: pink noise through the curve, K-weighted. A preamp moves it one for one,
// a boost where the ear is sensitive counts more than the same boost in the sub-bass, and Loud drops a negative preamp.
near(loudnessDb({ preampDb: 0, bands: [] }), 0, "flat is 0");
near(loudnessDb({ preampDb: -6, bands: [] }), -6, "a preamp is a level change");
const presence = loudnessDb({ preampDb: 0, bands: [{ kind: "peak", fc: 3000, gainDb: 6, q: 1 }] });
const subBass = loudnessDb({ preampDb: 0, bands: [{ kind: "peak", fc: 30, gainDb: 6, q: 1 }] });
if (!(presence > subBass && subBass > 0 && presence < 6)) throw new Error(`a presence boost is louder than a sub-bass one: ${presence} vs ${subBass}`);
near(loudnessDb({ preampDb: -6, bands: [] }, true), 0, "Loud skips a negative preamp");
// The louder one comes down to the quieter one, never the other way: nothing gets louder than it was.
const match = levelMatch({ preampDb: -6, bands: [] }, { preampDb: -2, bands: [] }, false);
near(match[0], 0, "the quieter one stays");
near(match[1], -4, "the louder one comes down");
// A narrow band sits between two steps of any grid: the loudest point is at the band itself.
near(peakDb({ preampDb: 0, bands: [{ kind: "peak", fc: 1030, gainDb: 12, q: 100 }] }), 12, "a narrow boost is not missed");
console.log("eqmath ok");

// Settings from before the sound moved onto the channels: a channel that named a preset keeps it,
// the main channel otherwise inherits what the output played, and outputs keep only their correction.
const curve = { preampDb: -2, bands: [] };
const stacked = migrate({ outputs: [{ id: "a", name: "A", presetName: "Mine (edited)", preset: curve, correction: null }], channels: { main: { volume: 0.5, muted: false, presetName: "PSense Game" }, chat: { volume: 1, muted: true, presetName: null } } });
if (stacked.channels!.main.presetName !== "PSense Game" || stacked.channels!.main.preset.preampDb !== -4.5 || stacked.channels!.main.volume !== 0.5) throw new Error(`a channel's own pick wins: ${JSON.stringify(stacked.channels!.main)}`);
if (stacked.channels!.chat.presetName !== "Flat" || !stacked.channels!.chat.muted) throw new Error(`chat starts flat: ${JSON.stringify(stacked.channels!.chat)}`);
if ("preset" in stacked.outputs![0]) throw new Error("outputs keep no sound");
const single = migrate({ outputs: [{ id: "a", name: "A", presetName: "Mine (edited)", preset: curve }] });
if (single.channels!.main.presetName !== "Mine (edited)" || single.channels!.main.preset !== curve) throw new Error(`main inherits the output's sound: ${JSON.stringify(single.channels)}`);
const old = migrate({ route: { to: "a" }, presetName: "Bass boost", preset: curve });
if (old.channels!.main.preset !== curve || old.outputs![0].id !== "a") throw new Error(`0.1.x settings come through: ${JSON.stringify(old)}`);
const current = { outputs: [{ id: "a", name: "A" }], channels: { main: { volume: 1, muted: false, presetName: "Flat", preset: curve } } };
if (migrate(current) !== current) throw new Error("current settings are left alone");

// A curve drawn by hand says so, from Flat too, and loading another preset keeps it under a free name.
const band = { preampDb: 0, bands: [{ kind: "peak" as const, fc: 1000, gainDb: 3, q: 1 }] };
if (editedName("Flat", band) !== "Flat (edited)" || editedName("Footsteps (edited)", band) !== "Footsteps (edited)" || editedName("Footsteps", FLAT) !== "Flat") throw new Error("editedName");
const tuned = { volume: 1, muted: false, presetName: "Flat (edited)", preset: band };
const once = keepUnsaved([], tuned, "unsaved");
if (once.length !== 1 || once[0].name !== "Flat (unsaved)" || once[0].preset !== band) throw new Error(`keeps the curve: ${JSON.stringify(once)}`);
if (keepUnsaved(once, tuned, "unsaved") !== once || keepUnsaved(once, { ...tuned, presetName: "Footsteps" }, "unsaved") !== once) throw new Error("a kept curve and a saved preset aren't kept again");
const other = { ...band, preampDb: -1 };
if (keepUnsaved(once, { ...tuned, preset: other }, "unsaved").map((n) => n.name).join() !== "Flat (unsaved),Flat (unsaved 2)") throw new Error("a second curve doesn't overwrite the first");
if (keepUnsaved(once, { ...tuned, presetName: "Flat (unsaved) (edited)", preset: other }, "unsaved")[1].name !== "Flat (unsaved 2)") throw new Error("suffixes don't pile up");
const renamed = nameCustomFlat({ main: { ...tuned, presetName: "Flat" }, chat: { ...tuned, presetName: "Flat", preset: FLAT } });
if (renamed.main.presetName !== "Flat (edited)" || renamed.chat.presetName !== "Flat") throw new Error("a curve stored as Flat by older versions is marked");

// A curve from an agent is kept when a person loads over it, not each time the agent tunes it again.
const byAgent = { ...tuned, presetName: "Agent", agent: true as const };
if (keepUnsaved([], byAgent, "unsaved")[0]?.name !== "Agent (unsaved)" || keepUnsaved([], byAgent, "before agent").length) throw new Error("an agent's curve");
// A preset of one's own can't share a name with a built-in one: every lookup by name would find the built-in.
if (!reservedName("Footsteps") || !reservedName("flat") || !reservedName("Mine (edited)") || reservedName("Mine")) throw new Error("reservedName");
if (freeName([{ name: "Arctis", preset: band }], "Arctis") !== "Arctis 2" || freeName([], "Footsteps") !== "Footsteps 2" || freeName([], "Arctis") !== "Arctis") throw new Error("freeName");
{
  // 0.8.0 brought built-in presets under names people may have used: theirs keeps its curve, and what loads it follows.
  const was = { library: [{ name: "Battle royale", preset: band }], appPresets: { Apex: "Battle royale", CS2: "Footsteps" }, channels: { main: { volume: 1, muted: false, presetName: "Battle royale (edited)", preset: band } } };
  const now = readSettings(was);
  if (now.library[0].name !== "Battle royale 2" || now.appPresets.Apex !== "Battle royale 2" || now.appPresets.CS2 !== "Footsteps" || now.channels.main.presetName !== "Battle royale 2 (edited)") throw new Error(`a preset of one's own under a new built-in name: ${JSON.stringify(now)}`);
}
for (const n of BUILTIN) if (peakDb(n.preset) > 0) throw new Error(`${n.name} goes over full scale`);
if (ownNames([{ name: "Footsteps", preset: band }, { name: "Mine", preset: band }]).map((n) => n.name).join() !== "Footsteps 2,Mine") throw new Error("a stored preset hidden behind a built-in gets a name of its own");

// Presets that follow the output: a rule loads its preset, an unsaved edit is kept as a preset first,
// a channel already on the rule's preset (even edited) and a rule naming a deleted preset change nothing.
const footsteps = { preampDb: -3, bands: [] };
const find = (name: string) => (name === "Footsteps" ? footsteps : null);
const ch = (presetName: string) => ({ volume: 0.7, muted: false, presetName, preset: curve });
const followed = followOutput({ main: ch("Music (edited)"), media: ch("Footsteps (edited)"), chat: ch("Flat") }, { main: "Footsteps", media: "Footsteps", chat: "Gone" }, find, [{ name: "Music (before switching output)", preset: band }]);
if (!followed || followed.channels.main.preset !== footsteps || followed.channels.main.presetName !== "Footsteps" || followed.channels.main.volume !== 0.7) throw new Error(`a rule loads its preset: ${JSON.stringify(followed)}`);
if (followed.library.length !== 2 || followed.library[0].preset !== band || followed.library[1].name !== "Music (before switching output 2)" || followed.library[1].preset !== curve) throw new Error(`an unsaved edit is kept, and so is the one before it: ${JSON.stringify(followed.library)}`);
if (followed.channels.media.presetName !== "Footsteps (edited)" || followed.channels.chat.presetName !== "Flat") throw new Error("a channel already on it, and a deleted preset, are left alone");
if (followOutput({ main: ch("Flat") }, undefined, find, []) !== null || followOutput({ main: ch("Footsteps") }, { main: "Footsteps" }, find, []) !== null) throw new Error("nothing to do is null");
if (followOutput({}, { main: "Footsteps" }, find, [])?.channels.main.presetName !== "Footsteps") throw new Error("a channel never touched still follows");

// Presets that follow an app: opening it loads its preset, closing it brings back the sound from before.
{
  const bass = { preampDb: -5, bands: [] };
  const look = (name: string) => ({ Footsteps: footsteps, Bass: bass })[name] ?? null;
  const rules = { Game: "Footsteps", Music: "Bass" };
  const onMain = () => "main";
  const start = { main: ch("Mine") };
  const step = (s: { channels: Record<string, any>; held: Record<string, any>; library: any[] }, open: string[], r: Record<string, string> = rules, on: (app: string) => string = onMain) => followApps(s.channels, s.held, open, r, on, look, s.library) ?? s;
  const is = (s: any, name: string, what: string, key = "main") => {
    if (s.channels[key]?.presetName !== name) throw new Error(`${what}: ${JSON.stringify(s)}`);
  };
  const idle = { channels: start, held: {}, library: [] };
  if (followApps(start, {}, ["Discord"], rules, onMain, look, []) !== null) throw new Error("an app without a rule changes nothing");
  const playing = step(idle, ["Discord", "Game"]);
  is(playing, "Footsteps", "opening loads");
  if (playing.channels.main.preset !== footsteps || playing.channels.main.volume !== 0.7) throw new Error("the preset, at the channel's own volume");
  if (step(playing, ["Game"]) !== playing) throw new Error("nothing more happens while it stays open");
  const done = step(JSON.parse(JSON.stringify(playing)), []); // as read back from the settings after a restart
  is(done, "Mine", "closing brings back what was there, also after a restart");
  if (JSON.stringify(done.channels.main.preset) !== JSON.stringify(curve) || Object.keys(done.held).length) throw new Error("nothing is held afterwards");
  // Something else picked during the game stays, during it and after it.
  const picked = { ...playing, channels: { main: ch("Bass") } };
  if (step(picked, ["Game"]) !== picked) throw new Error("a pick during the game is not overruled");
  is(step(picked, []), "Bass", "nor taken back afterwards");
  // Tuned during the game: the old sound comes back and the tuning is kept as a preset.
  const tuning = step({ ...playing, channels: { main: { ...ch("Footsteps (edited)"), preset: band } } }, []);
  is(tuning, "Mine", "a tuned preset still goes back");
  if (tuning.library.length !== 1 || tuning.library[0].preset !== band) throw new Error(`the tuning is kept: ${JSON.stringify(tuning.library)}`);
  // An unsaved curve from before the game is kept too, and comes back as it was.
  const unsaved = step({ ...idle, channels: { main: ch("Mine (edited)") } }, ["Game"]);
  if (unsaved.library.length !== 1) throw new Error("an unsaved curve is kept when a game loads over it");
  is(step(unsaved, []), "Mine (edited)", "and comes back");
  // Two on one channel: the one opened last wins, and each closing uncovers what was under it.
  const two = step(step(idle, ["Music"]), ["Music", "Game"]);
  is(two, "Footsteps", "the one opened last wins");
  is(step(two, ["Music"]), "Bass", "closing it uncovers the other");
  is(step(step(two, ["Music"]), []), "Mine", "and then the sound from before both");
  is(step(two, ["Game"]), "Footsteps", "closing the lower one is not heard");
  is(step(step(two, ["Game"]), []), "Mine", "and its preset doesn't come back from the dead");
  is(step(two, []), "Mine", "both closing at once");
  // Rules changed while the app is open.
  is(step(playing, ["Game"], {}), "Footsteps", "removing the rule leaves the sound alone");
  if (Object.keys(step(playing, ["Game"], {}).held).length) throw new Error("and lets go of it");
  is(step(playing, ["Game"], { Game: "Bass" }), "Bass", "a new preset for an open app loads");
  is(step(step(playing, ["Game"], { Game: "Bass" }), [], { Game: "Bass" }), "Mine", "and still goes back to before");
  is(step(idle, ["Game"], { Game: "Gone" }), "Mine", "a preset that is gone is skipped");
  is(step(idle, ["Game"], { Game: "Flat" }), "Flat", "Flat counts");
  // Made while its preset was already loaded: there is no other sound to go back to.
  const already = step({ ...idle, channels: { main: ch("Footsteps") } }, ["Game"]);
  is(step({ ...already, channels: { main: ch("Footsteps (edited)") } }, []), "Footsteps (edited)", "nothing to go back to");
  // Moved to another channel while open: its old channel gets its sound back.
  const moved = step(playing, ["Game"], rules, () => "chat");
  is(moved, "Mine", "the old channel goes back");
  is(moved, "Footsteps", "the new one loads", "chat");
  // An output with a rule starts playing during the game: the game keeps its preset, the output's is what it goes back to.
  const under = followOutput(playing.channels, { main: "Bass" }, look, [], playing.held)!;
  is(under, "Footsteps", "the game's preset stays over the output's");
  is(step(under, []), "Bass", "and the output's is there afterwards");
  is(followOutput(picked.channels, { main: "Footsteps" }, look, [], picked.held)!, "Footsteps", "unless the game's preset was already replaced by hand");

  // The monitor has a rule and the headset has none: the monitor's curve stayed on the headphones (2026-12-27).
  const monitor = followOutput({ main: ch("Mine") }, { main: "Bass" }, look, [])!;
  is(monitor, "Bass", "the monitor's rule loads");
  const headset = followOutput(monitor.channels, undefined, look, [], {}, JSON.parse(JSON.stringify(monitor.outputHeld)));
  is(headset, "Mine", "an output without a rule gets back what was there");
  if (Object.keys(headset!.outputHeld).length) throw new Error("nothing is held afterwards");
  const second = followOutput(monitor.channels, { main: "Footsteps" }, look, [], {}, monitor.outputHeld)!;
  is(second, "Footsteps", "from one rule to the next");
  is(followOutput(second.channels, undefined, look, [], {}, second.outputHeld), "Mine", "still goes back to one's own");
  const byHand = followOutput({ main: ch("Footsteps") }, undefined, look, [], {}, monitor.outputHeld)!;
  is(byHand, "Footsteps", "something picked on the monitor stays");
  if (Object.keys(byHand.outputHeld).length) throw new Error("and the old sound is let go");
  // The headset comes back during a game with a preset of its own: the game keeps it, one's own sound is back under it.
  const gaming = step({ channels: monitor.channels, held: {}, library: [] }, ["Game"]);
  const back2 = followOutput(gaming.channels, undefined, look, [], gaming.held, monitor.outputHeld)!;
  is(back2, "Footsteps", "the game's preset stays");
  is(step(back2, []), "Mine", "and one's own is there afterwards");

  // Spatial sound follows an app the same way, on the channel's device.
  const film = followSpatial({ main: "atmos" }, {}, ["Game"], { Game: OFF }, onMain)!;
  if (film.formats.main !== OFF || film.held.main[0].before !== "atmos") throw new Error(`a game with spatial off: ${JSON.stringify(film)}`);
  if (followSpatial({ main: OFF }, film.held, ["Game"], { Game: OFF }, onMain) !== null) throw new Error("switched: nothing more to do");
  const back = followSpatial({ main: OFF }, film.held, [], { Game: OFF }, onMain)!;
  if (back.formats.main !== "atmos" || back.held.main) throw new Error(`and back when it closes: ${JSON.stringify(back)}`);
  if (Object.keys(followSpatial({ main: "dts" }, film.held, [], { Game: OFF }, onMain)!.formats).length) throw new Error("another format picked meanwhile stays, and so does one Windows refused to switch");
  if (followSpatial({}, film.held, [], { Game: OFF }, onMain) !== null) throw new Error("a channel whose format isn't known yet waits");
  if (Object.keys(followSpatial({ main: OFF }, {}, ["Game"], { Game: OFF }, onMain)!.formats).length) throw new Error("already on it: no switch, so no gap in the sound");

  // One missed look isn't a closed app: games drop their audio for a moment when the device changes.
  let seen = openNow({}, ["Game"]);
  seen = openNow(seen, []);
  if (!("Game" in seen)) throw new Error("missed once: still open");
  if (!("Game" in openNow(openNow(seen, ["Game"]), []))) throw new Error("seen again: the count starts over");
  if ("Game" in openNow(seen, [])) throw new Error("missed twice: closed");
}

// The agent's door: MCP handshake, tool listing, a checked and clamped set_eq with its automatic preamp.
import { createAgent, toPreset } from "./agent.ts";
import type { AgentHost } from "./agent.ts";
const applied: { channel: string; name: string; preset: ReturnType<typeof toPreset> }[] = [];
const saved: { name: string; preset: ReturnType<typeof toPreset> }[] = [];
const listened: unknown[] = [];
const rules: [string, string | null][] = [];
const appRules: [string, unknown][] = [];
const ATMOS = "{1459AC38-3875-49BF-BB59-0FE80F4D395D}";
const switched: string[] = [];
let comparing: [string, string, string] | null = null;
let ended: unknown;
let earOpened = false;
const cleaned: [string, unknown][] = [];
let mic = { strength: 1, evenOut: 0, eq: { preampDb: 0, bands: [] } as ReturnType<typeof toPreset> };
const host = {
  state: () => ({ running: true, bypass: false, channels: [{ key: "main", label: "Game", presetName: "Flat", preset: { preampDb: 0, bands: [] }, volume: 1, muted: false, spatial: { format: OFF, available: [ATMOS] } }], output: { name: "Arctis", lowestDelay: "off", correction: null, spatial: ATMOS, presets: {}, earTest: { date: "2026-12-18", correction: null, points: [{ hz: 63, deviationDb: 4.5, limited: false }] } }, headset: { model: "Arctis Nova Pro Wireless", settings: { "Noise cancelling": "On" } }, presets: ["Footsteps"], apps: [{ name: "Game.exe", open: true, channel: "Game", preset: null, spatial: null }], comparison: null }),
  preset: (name: string) => (name === "Footsteps" ? { preampDb: -3, bands: [{ kind: "peak", fc: 3000, gainDb: 3, q: 1.41 }] } : null),
  saveCurve: (name: string, preset: ReturnType<typeof toPreset>) => void saved.push({ name, preset }),
  setSound: (channel: string, name: string, preset: ReturnType<typeof toPreset>) => void applied.push({ channel, name, preset }),
  usePreset: () => false,
  openEarTest: () => void (earOpened = true),
  startComparison: (channel: string, a: { name: string }, b: { name: string }) => void (comparing = [channel, a.name, b.name]),
  endComparison: (keep: 1 | 2 | null) => (comparing ? ((ended = keep), { one: comparing[1], two: comparing[2], kept: keep && comparing[keep] }) : null),
  setDevicePreset: (channel: string, name: string | null) => void rules.push([channel, name]),
  setAppRule: (app: string, rule: unknown) => void appRules.push([app, rule]),
  setSpatial: async (channel: string, format: string) => void switched.push(`${channel} ${format}`),
  mic: async () => ({ cable: true, cableName: "FreeSeries Mic", on: true, running: true, error: null, device: "Arctis", devices: ["Arctis"], ...mic }),
  setCleanup: (channel: string, change: unknown) => void cleaned.push([channel, change]),
  setMic: (change: Partial<typeof mic>) => void (mic = { ...mic, ...change }),
  spectrum: async (bands: number, channel?: { key: string; afterEq: boolean }) => (listened.push(channel), new Array(bands).fill(channel?.afterEq === false ? -30 : -20)),
  micSpectrum: async (bands: number) => Array.from({ length: bands }, (_, i) => (i === 10 || i === 11 ? -20 : -80)),
} as unknown as AgentHost;
const agent = createAgent(host, "0.0.0");
const rpc = async (method: string, params?: unknown, notify = false) => JSON.parse((await agent(JSON.stringify({ jsonrpc: "2.0", ...(!notify && { id: 1 }), method, params }))) ?? "null");

const hello = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } });
if (hello.result.protocolVersion !== "2025-06-18" || !hello.result.capabilities.tools) throw new Error(`initialize: ${JSON.stringify(hello)}`);
if ((await rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion !== "2025-11-25") throw new Error("an unknown version gets our latest");
if ((await rpc("notifications/initialized", undefined, true)) !== null) throw new Error("notifications get no answer");
if ((await rpc("tools/list")).result.tools.length !== 19) throw new Error("nineteen tools");
if ((await rpc("nope")).error.code !== -32601) throw new Error("unknown method");
if ((await rpc("tools/call", { name: "nope" })).error.code !== -32602) throw new Error("unknown tool");

const set = await rpc("tools/call", { name: "set_eq", arguments: { channel: "game", name: "Test", bands: [{ type: "peak", fc: 3000, gain_db: 4 }, { type: "peak", fc: 5, gain_db: -40, q: 99 }, { type: "high_shelf", fc: 9000, gain_db: -2 }] } });
if (set.result.isError) throw new Error(`set_eq: ${set.result.content[0].text}`);
const made = applied[0].preset;
if (applied[0].channel !== "main" || applied[0].name !== "Test") throw new Error("set_eq finds the channel by its label");
if (made.bands[0].q !== 1.41 || made.bands[1].fc !== 20 || made.bands[1].gainDb !== -18 || made.bands[1].q !== 10 || made.bands[2].kind !== "highShelf" || made.bands[2].q !== 0.71) throw new Error(`defaults and clamps: ${JSON.stringify(made)}`);
near(made.preampDb, -4, "automatic preamp cancels the loudest boost");
near(JSON.parse(set.result.content[0].text).loudest_point_db, 0, "so the loudest point sits at 0 dB");
for (const bad of [{ channel: "nope", bands: [] }, { channel: "main", bands: [{ type: "notch", fc: 1000, gain_db: 1 }] }, { channel: "main", bands: [{ type: "peak", fc: "1k", gain_db: 1 }] }, { channel: "main", bands: new Array(21).fill({ type: "peak", fc: 1000, gain_db: 1 }) }]) {
  const refused = await rpc("tools/call", { name: "set_eq", arguments: bad });
  if (!refused.result.isError) throw new Error(`should have been refused: ${JSON.stringify(bad)}`);
}
if (applied.length !== 1) throw new Error("a refused set_eq changes nothing");
const missing = await rpc("tools/call", { name: "use_preset", arguments: { channel: "main", name: "Nope" } });
if (!missing.result.isError || !missing.result.content[0].text.includes("Footsteps")) throw new Error("a missing preset names the ones there are");
if ((await agent("{")) === null || JSON.parse((await agent("{"))!).error.code !== -32700) throw new Error("parse error");

// The mic tools: get_mic reads the host, set_mic applies the strength and a preamp-corrected EQ, listen_mic averages and sums.
const tool = async (name: string, args: object) => {
  const reply = (await rpc("tools/call", { name, arguments: args })).result;
  return reply.isError ? { error: reply.content[0].text } : JSON.parse(reply.content[0].text);
};
if (!(await tool("get_mic", {})).virtual_microphone.startsWith("running")) throw new Error("get_mic reads the host");
const micSet = await tool("set_mic", { strength: 0.6, bands: [{ type: "high_shelf", fc: 3000, gain_db: 3 }] });
if (micSet.error || mic.strength !== 0.6 || mic.eq.bands.length !== 1 || mic.eq.preampDb >= 0) throw new Error(`set_mic: ${JSON.stringify(micSet)}`);
if ((await tool("set_mic", { even_out: 7 })).error || mic.evenOut !== 1 || mic.strength !== 0.6) throw new Error("set_mic even_out is clamped and leaves the rest");
await tool("set_channel_cleanup", { channel: "Game", even_out: 0.4 });
if (JSON.stringify(cleaned) !== '[["main",{"evenOut":0.4}]]') throw new Error(`set_channel_cleanup: ${JSON.stringify(cleaned)}`);
if (!(await tool("set_channel_cleanup", { channel: "main", remove_noise: 1 })).error || !(await tool("set_channel_cleanup", { channel: "main" })).error || cleaned.length !== 1) throw new Error("noise removal is for Chat, and nothing is nothing");
if (!(await tool("set_mic", {})).error || !(await tool("set_mic", { strength: "loud" })).error) throw new Error("set_mic refuses nothing and nonsense");
const heard = await tool("listen_mic", { seconds: 1 });
if (heard.error || heard.bands.length !== 30 || heard.bands[10].db !== -20) throw new Error(`listen_mic: ${JSON.stringify(heard)}`);
near(heard.level_db, -17, "two -20 dB bands make a -17 dB level");
// Curves an agent works out or stores never reach the live sound.
const preview = await tool("preview_eq", { bands: [{ type: "peak", fc: 1000, gain_db: 6, q: 1 }] });
if (preview.error || preview.curve.length !== 30 || applied.length !== 1) throw new Error(`preview_eq applies nothing: ${JSON.stringify(preview)}`);
const top = Math.max(...preview.curve.map((p: { db: number }) => p.db));
if (top > 0 || top < -0.5) throw new Error(`the previewed curve includes the automatic preamp: top ${top}`); // third-octave points straddle the peak
if (!(await tool("preview_eq", { channel: "nope", bands: [] })).error) throw new Error("preview_eq refuses an unknown channel");
const stored = await tool("save_preset", { name: "Silent", bands: [{ type: "low_shelf", fc: 100, gain_db: -3 }] });
if (stored.error || saved.length !== 1 || saved[0].name !== "Silent" || applied.length !== 1) throw new Error(`save_preset with bands saves silently: ${JSON.stringify(stored)}`);
if (!(await tool("save_preset", { name: "Footsteps", bands: [] })).error || !(await tool("set_eq", { channel: "main", name: "Flat", bands: [] })).error || saved.length !== 1 || applied.length !== 1) throw new Error("an agent can't take a built-in preset's name");
const read = await tool("get_preset", { name: "Footsteps" });
if (read.error || read.bands[0].fc !== 3000 || !(await tool("get_preset", { name: "Nope" })).error) throw new Error(`get_preset: ${JSON.stringify(read)}`);
const state = await tool("get_state", {});
if (state.channels[0].spatial_sound !== "Off" || state.channels[0].spatial_sound_choices.join() !== "Off,Atmos Headphones" || state.output.spatial_sound !== "Atmos Headphones" || state.headset.set_by_freeseries["Noise cancelling"] !== "On") throw new Error(`get_state: ${JSON.stringify(state)}`);
// set_device_preset: a known preset or null reaches the host by channel key; an unknown one doesn't.
if ((await tool("set_device_preset", { channel: "Game", name: "Footsteps" })).error || (await tool("set_device_preset", { channel: "main", name: null })).error) throw new Error("set_device_preset");
if (!(await tool("set_device_preset", { channel: "main", name: "Nope" })).error || JSON.stringify(rules) !== '[["main","Footsteps"],["main",null]]') throw new Error(`set_device_preset rules: ${JSON.stringify(rules)}`);
// set_app_preset: the same for an app get_state knows, however it is capitalised.
if ((await tool("set_app_preset", { app: "game.EXE", name: "Footsteps" })).error || (await tool("set_app_preset", { app: "Game.exe", name: null })).error) throw new Error("set_app_preset");
if (!(await tool("set_app_preset", { app: "Game.exe", name: "Nope" })).error || !(await tool("set_app_preset", { app: "Other", name: "Flat" })).error || JSON.stringify(appRules) !== '[["Game.exe",{"preset":"Footsteps"}],["Game.exe",{"preset":null}]]') throw new Error(`set_app_preset rules: ${JSON.stringify(appRules)}`);
if ((await tool("set_app_preset", { app: "Game.exe", name: null, spatial_sound: "atmos headphones" })).error || JSON.stringify(appRules[2]) !== JSON.stringify(["Game.exe", { preset: null, spatial: ATMOS }])) throw new Error(`a rule for spatial sound alone: ${JSON.stringify(appRules)}`);
// set_spatial_sound: by name, only what the channel can have, and a warning when the output does it too.
const atmosOn = await tool("set_spatial_sound", { channel: "Game", format: "Atmos Headphones" });
if (atmosOn.error || switched.join() !== `main ${ATMOS}` || !JSON.stringify(atmosOn).includes("twice")) throw new Error(`set_spatial_sound: ${JSON.stringify(atmosOn)} ${switched}`);
if (!(await tool("set_spatial_sound", { channel: "Game", format: "DTS Headphone:X" })).error || (await tool("set_spatial_sound", { channel: "Game", format: "off" })).error || switched.length !== 1) throw new Error("a format it can't have, and the one it already has");
if (spatialByName("OFF", []) !== OFF || spatialMissing([ATMOS]).join() !== "DTS needs DTS Sound Unbound" || !spatialError(ATMOS, "license").includes("Dolby Access")) throw new Error("spatial names");
// compare_presets: both presets must exist and differ; end_comparison passes keep through and names them.
if (!(await tool("compare_presets", { channel: "main", a: "Flat", b: "Flat" })).error || !(await tool("compare_presets", { channel: "main", a: "Flat", b: "Nope" })).error || comparing) throw new Error("compare_presets refuses a pair it can't play");
if ((await tool("compare_presets", { channel: "Game", a: "Flat", b: "Footsteps" })).error || JSON.stringify(comparing) !== '["main","Flat","Footsteps"]') throw new Error(`compare_presets: ${JSON.stringify(comparing)}`);
const over = await tool("end_comparison", { keep: 2 });
if (over.error || over.kept !== "Footsteps" || ended !== 2 || !(await tool("end_comparison", { keep: 3 })).error) throw new Error(`end_comparison: ${JSON.stringify(over)}`);
// ear_test reads the last run without opening anything; open: true opens it.
const earRead = await tool("ear_test", {});
if (earRead.error || earRead.last_run.bands[0].vs_typical_db !== 4.5 || earOpened || (await tool("ear_test", { open: true })).error || !earOpened) throw new Error(`ear_test: ${JSON.stringify(earRead)}`);
// listen: one channel before its EQ reaches the host as that channel; a stage without a channel is refused.
const before = await tool("listen", { seconds: 1, channel: "Game", stage: "before_eq" });
if (before.error || before.stage !== "before_eq" || before.bands[0].db !== -30 || JSON.stringify(listened[0]) !== '{"key":"main","afterEq":false}') throw new Error(`listen per channel: ${JSON.stringify(before)}`);
if (!(await tool("listen", { stage: "after_eq" })).error || !(await tool("listen", { channel: "main", stage: "raw" })).error) throw new Error("listen refuses a stage without a channel, and an unknown stage");
console.log("agent ok");

// The tray menu: the output in use is ticked, an edited preset still ticks the one it came from,
// no mic item without a cable, and a device id with colons in it survives the round trip.
const tray = trayMenu({ channels: true, outputs: [{ id: "wasapi:{a}", name: "Arctis" }, { id: "wasapi:{b}", name: "Odyssey" }], listening: "wasapi:{b}", sounds: ["Flat", "PSense Game"], sound: "PSense Game (edited)", bypass: false, running: true, mics: [], micOn: null });
const plays = tray.find((i) => i.id === "outputs")!.items!;
if (plays[0].checked || !plays[1].checked) throw new Error(`the output in use is ticked: ${JSON.stringify(plays)}`);
if (trayPick(plays[0].id).join("|") !== "output|wasapi:{a}") throw new Error(`device id round trip: ${trayPick(plays[0].id)}`);
if (!tray.find((i) => i.id === "sounds")!.items![1].checked) throw new Error("an edited preset ticks the one it came from");
if (tray.some((i) => i.id === "mic")) throw new Error("no mic item without a cable");
if (!tray.find((i) => i.id === "bypass")!.checked) throw new Error("EQ on is ticked while not bypassed");
const micTray = trayMenu({ channels: true, outputs: [], sounds: [], sound: "Flat", bypass: false, running: true, mics: [{ id: "a:1", name: "Arctis" }, { id: "r", name: "Array" }], micInUse: "a:1", micOn: true }).find((i) => i.id === "mics");
if (!micTray?.items![0].checked || micTray.items![1].checked || trayPick(micTray.items![0].id).join("|") !== "usemic|a:1") throw new Error(`mics in the tray: ${JSON.stringify(micTray)}`);
const spatialTray = trayMenu({ channels: true, outputs: [], sounds: [], sound: "Flat", spatial: { format: ATMOS, choices: [{ id: OFF, name: "Off" }, { id: ATMOS, name: "Atmos" }] }, bypass: false, running: true, mics: [], micOn: null }).find((i) => i.id === "spatials");
if (spatialTray?.items![0].checked || !spatialTray?.items![1].checked || trayPick(spatialTray.items![1].id).join("|") !== `spatial|${ATMOS}`) throw new Error(`spatial sound in the tray: ${JSON.stringify(spatialTray)}`);
// The panel's own ids: a channel made from a device id has colons in it.
if (JSON.stringify(pickedVolume(trayPick(volumeId("wasapi:{x}", 0.42))[1])) !== '{"channel":"wasapi:{x}","volume":0.42}' || pickedVolume("2:main") || pickedVolume("loud:main") || trayPick(muteId("a:b"))[1] !== "a:b") throw new Error("volume ids");
if (micTray && trayMenu({ channels: false, outputs: [], sounds: [], sound: "Flat", bypass: false, running: false, mics: [], micOn: null }).some((i) => i.id === "running")) throw new Error("nothing to play on, nothing to start");
const alone = trayMenu({ channels: false, outputs: [], sounds: ["Flat"], sound: "Flat", spatial: { format: OFF, choices: [] }, bypass: false, running: true, mics: [], micOn: null }).map((i) => i.label);
if (alone[0] !== "Preset" || alone[1] !== "Spatial sound" || tray[1].label !== "Game preset") throw new Error(`one channel isn't called Game: ${alone}`);
for (const why of ["refused", "blocked", "missing", "cable"] as const) {
  const { short, long } = micProblem(why, "Arctis");
  if (short.length > 24 || long.includes("Arctis") !== (why === "refused" || why === "missing")) throw new Error(`mic problem: ${short} / ${long}`);
}
console.log("tray ok");

// A monitor back under a new endpoint id is adopted by its saved entry (correction and all); a
// device that is already saved is not stolen; nothing moved returns the same array.
const savedOutputs = [{ id: "wasapi:{old}", name: "Odyssey G65B (NVIDIA High Definition Audio)", correction: { name: "x", preset: FLAT } }, { id: "wasapi:{a}", name: "Headphones (Arctis)" }];
const listed = [{ id: "wasapi:{new}", name: "Odyssey G65B (NVIDIA High Definition Audio)", channels: 2, sampleRate: 48000 }, { id: "wasapi:{a}", name: "Headphones (Arctis)", channels: 2, sampleRate: 48000 }];
const adopted = adoptRenamed(savedOutputs, listed);
if (adopted[0].id !== "wasapi:{new}" || adopted[0].correction?.name !== "x" || adopted[1].id !== "wasapi:{a}") throw new Error(`adoption: ${JSON.stringify(adopted)}`);
if (adoptRenamed(adopted, listed) !== adopted) throw new Error("nothing moved should return the same array");
if (adoptRenamed([{ id: "wasapi:{gone}", name: "Headphones (Arctis)" }, savedOutputs[1]], listed)[0].id !== "wasapi:{gone}") throw new Error("a saved device must not be stolen by another entry");
// Windows' re-detection counter ("7-" -> "8-") is the same device; a different device is not.
if (!sameDevice("Microphone (7- Arctis Nova Pro Wireless)", "Microphone (8- Arctis Nova Pro Wireless)") || !sameDevice("Microphone (Arctis Nova Pro Wireless)", "Microphone (2- Arctis Nova Pro Wireless)")) throw new Error("counter should not matter");
if (sameDevice("Microphone (8- Arctis Nova Pro Wireless)", "Headphones (8- Arctis Nova Pro Wireless)")) throw new Error("mic is not headphones");
const counted = adoptRenamed([{ id: "wasapi:{7}", name: "Headphones (7- Arctis Nova Pro Wireless)" }], [{ id: "wasapi:{8}", name: "Headphones (8- Arctis Nova Pro Wireless)", channels: 2, sampleRate: 48000 }]);
if (counted[0].id !== "wasapi:{8}" || counted[0].name !== "Headphones (8- Arctis Nova Pro Wireless)") throw new Error(`counter adoption: ${JSON.stringify(counted)}`);
// A monitor goes by its own name, not its graphics driver's; everything else by the bracketed part,
// because Windows translates the part before it ("Speakers", "Hoparlör").
for (const [full, short] of [
  ["Odyssey G65B (NVIDIA High Definition Audio)", "Odyssey G65B"],
  ["DELL U2720Q (2- AMD High Definition Audio Device)", "DELL U2720Q"],
  ["LG TV (Intel(R) Display Audio)", "LG TV"],
  ["Headphones (8- Arctis Nova Pro Wireless)", "Arctis Nova Pro Wireless"],
  ["Hoparlör (Realtek(R) Audio)", "Realtek(R) Audio"],
]) if (shortName(full) !== short) throw new Error(`shortName("${full}") = "${shortName(full)}"`);
// A Mac's taps are the channels, and BlackHole in any size is the cable, as is VB-Cable. Real outputs are neither.
const macs = ["MacBook Pro Speakers", "FreeSeries Chat (App Audio)", "AirPods Pro", "FreeSeries (App Audio)", "FreeSeries Media (App Audio)", "BlackHole 2ch", "BlackHole 16ch", "VB-Cable"].map((name) => ({ id: name, name, channels: 2, sampleRate: 48000 }));
if (virtualChannels(macs).map((c) => `${c.key} ${c.label}`).join() !== "main Game,media Media,chat Chat") throw new Error(`Mac channels: ${JSON.stringify(virtualChannels(macs))}`);
if (virtualChannels(macs.filter((d) => !isVirtualDevice(d))).length || macs.some((d) => isFxSounds(d, {}))) throw new Error("no taps, no channels, and none of them is FxSound's");
if (macs.filter(isCable).map((d) => d.name).join() !== "BlackHole 2ch,BlackHole 16ch,VB-Cable" || macs.filter(isCableInput).length !== 3) throw new Error("the cables of a Mac");
if (["CABLE Input (VB-Audio Virtual Cable)", "CABLE In 16ch (VB-Audio Virtual Cable)"].map((name) => isCableInput({ id: "", name, channels: 2, sampleRate: 48000 })).join() !== "true,false") throw new Error("the cables of Windows");
// The mic in use: the first one that is there, the pinned one before the order, a switched-off headset's
// mic skipped although Windows still lists it, and the preferred one (so it is retried) when none is there.
const arctisMic = { id: "a", name: "Microphone (7- Arctis Nova Pro Wireless)" };
const laptopMic = { id: "r", name: "Microphone Array (Realtek(R) Audio)" };
const there = (...d: { id: string; name: string }[]) => d.map((x) => ({ ...x, channels: 1, sampleRate: 48000 }));
const set2 = { list: [arctisMic, laptopMic], chosen: null as string | null, autoSwitch: true };
for (const [what, got, want] of [
  ["first in the order", pickMic(set2, there(arctisMic, laptopMic), null), "a"],
  ["next when unplugged", pickMic(set2, there(laptopMic), null), "r"],
  ["next when the headset is off", pickMic(set2, there(arctisMic, laptopMic), "Arctis Nova Pro"), "r"],
  ["next when Windows won't open it", pickMic(set2, there(arctisMic, laptopMic), null, ["a"]), "r"],
  ["also when pinned", pickMic({ ...set2, chosen: "a" }, there(arctisMic, laptopMic), null, ["a"]), "r"],
  ["none opens: the preferred one", pickMic(set2, there(arctisMic, laptopMic), null, ["a", "r"]), "a"],
  ["pinned beats the order", pickMic({ ...set2, chosen: "r" }, there(arctisMic, laptopMic), null), "r"],
  ["pinned and gone falls back", pickMic({ ...set2, chosen: "r" }, there(arctisMic), null), "a"],
  ["no switching: only the first", pickMic({ ...set2, autoSwitch: false }, there(laptopMic), null), "a"],
  ["none there: the preferred one", pickMic(set2, [], null), "a"],
  ["a pin on a removed mic is ignored", pickMic({ ...set2, chosen: "x" }, there(arctisMic), null), "a"],
  ["no mics", pickMic({ ...set2, list: [] }, there(arctisMic), null), null],
] as const) if (got !== want) throw new Error(`pickMic, ${what}: ${got}`);
if (isThere("a", there(arctisMic), "Arctis Nova Pro") || !isThere("a", there(arctisMic), null) || isThere("a", there(laptopMic), null)) throw new Error("a mic is there when it is listed and its headset isn't off");
// A device list that fails, hangs or leaves one of ours out for a moment is no news.
{
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let answer: () => Promise<ReturnType<typeof there>> = async () => { throw "not running"; };
  let asked = 0;
  const shown: string[] = [];
  const read = deviceReader(() => (asked++, answer()), (found) => shown.push(found?.map((d) => d.id).join("") ?? "none"), () => ({ a: 40 }), { patience: 60 });
  const expect = (want: string, what: string) => { if (shown.splice(0).join() !== want) throw new Error(`device lists, ${what}`); };
  if (await read()) throw new Error("a list that failed is no list");
  expect("none", "a failure is told");
  answer = async () => there(arctisMic, laptopMic);
  if (!(await read())) throw new Error("a list is a list");
  expect("ar", "one that comes is shown");
  answer = async () => there(laptopMic);
  if (await read()) throw new Error("ours was there a moment ago");
  answer = async () => there(arctisMic, laptopMic);
  await pause(90);
  expect("ar", "it looked again by itself, and only that list counts");
  answer = async () => there(laptopMic);
  await read();
  await pause(90);
  expect("r", "missing twice is gone");
  await read();
  expect("r", "and stays gone without being doubted again");
  let arrive = (_: ReturnType<typeof there>) => {};
  answer = () => new Promise((done) => (arrive = done));
  asked = 0;
  const slow = read();
  const after = [read(), read(), read()];
  await pause(100);
  expect("none", "one that takes long is late");
  answer = async () => there(arctisMic);
  arrive(there(arctisMic, laptopMic));
  if (!(await slow) || !(await Promise.all(after)).every(Boolean) || asked !== 2) throw new Error(`one question at a time, and one more for all that came meanwhile: ${asked}`);
  expect("ar,a", "in the order they were asked for");
}
// Settings from before the list had one mic. Strength 0 was forced by NVIDIA Broadcast, it wasn't a choice.
const oneMic = migrateMic({ device: "a", deviceName: arctisMic.name, on: true, strength: 0.4 });
if (JSON.stringify(oneMic.list) !== JSON.stringify([arctisMic]) || oneMic.strength !== 0.4 || !oneMic.on || "device" in oneMic) throw new Error(`migrateMic: ${JSON.stringify(oneMic)}`);
if (migrateMic({ device: "n", deviceName: "Microphone (NVIDIA Broadcast)", strength: 0 }).strength !== 1 || migrateMic({ device: null }).list!.length) throw new Error("migrateMic: Broadcast, and no mic picked");
// Discord pinned to Media, with the Game device picked in its own settings (2026-12-21).
const [game, media] = [{ deviceId: "game" }, { deviceId: "media" }];
// An app Windows keeps off its channel is told of after a few rounds, not at the first, and one that got there starts over.
{
  let off: Record<string, number> = {};
  for (let i = 1; i < REFUSED_AFTER; i++) off = stillOff(off, ["Discord", "Discord", "Spotify"]); // two processes are one app
  if (off.Discord !== REFUSED_AFTER - 1) throw new Error(`too early: ${JSON.stringify(off)}`);
  off = stillOff(off, ["Discord"]);
  if (off.Discord !== REFUSED_AFTER || "Spotify" in off) throw new Error(`refused, and Spotify arrived: ${JSON.stringify(off)}`);
  if (stillOff(off, ["Discord"]).Discord !== REFUSED_AFTER) throw new Error("it stays refused");
}
const stray = (...playing: string[][]) => straysInto("Discord", [...playing.map((on) => ({ name: "Discord", playing: on })), { name: "Steam", playing: ["game"] }], [game, media], media);
if (stray([], ["game"]) !== game) throw new Error("an app playing into another channel is noticed");
if (stray([]) || stray(["media"]) || stray(["game"], ["media"]) || stray(["headphones"])) throw new Error("silent, at home, on both, or on a real device: nothing to say");
// Channels: Chat can be added without Media, and Windows lists devices in any order.
{
  const fx = (id: string, name: string) => ({ id, name: `${name} (FxSound Audio Enhancer)`, channels: 2, sampleRate: 48000 });
  const [main, media, chat] = [fx("1", "FreeSeries"), fx("2", "FreeSeries Media"), fx("3", "FreeSeries Chat")];
  const keys = (...d: ReturnType<typeof fx>[]) => virtualChannels(d).map((c) => c.key).join();
  if (keys(chat, media, main) !== "main,media,chat") throw new Error(`channel order: ${keys(chat, media, main)}`);
  if (keys(chat, main) !== "main,chat") throw new Error("Chat without Media");
  const other = (wanted: "media" | "chat", ...d: ReturnType<typeof fx>[]) => balanceChannel(virtualChannels(d), wanted)?.key;
  if (other("chat", main, media, chat) !== "chat" || other("media", main, media, chat) !== "media") throw new Error("the balance follows the choice");
  if (other("chat", main, media) !== "media" || other("media", main, chat) !== "chat") throw new Error("the only other channel is the other side, whatever was chosen");
  if (other("chat", main) !== undefined) throw new Error("nothing to balance against");
}
// Windows gives a device its factory name back: we still know it by id. Somebody's own FxSound device is not ours to name.
const fx = (id: string, name: string) => ({ id, name: `${name} (FxSound Audio Enhancer)`, channels: 2, sampleRate: 48000 });
const knownNames = rememberNames({}, [fx("1", "FreeSeries"), fx("2", "FreeSeries Media"), fx("9", "FxSound Speakers")]);
if (JSON.stringify(knownNames) !== '{"main":"1","media":"2"}') throw new Error(`rememberNames: ${JSON.stringify(knownNames)}`);
const factory = [fx("1", "FreeSeries"), fx("2", "Speakers"), fx("9", "FxSound Speakers")];
if (rememberNames(knownNames, factory) !== knownNames || lostNames(knownNames, factory).join() !== "2" || lostNames({}, factory).length) throw new Error("only a device we know has lost its name");
console.log("devices ok");

// Settings: what can't be read is kept, and a file carries everything over but this PC's own.
{
const look = (name: string) => (["Footsteps", "Bass"].includes(name) ? band : null);
const disk = new Map<string, string>([["k", "{\"outputs\": [bro"]]);
const store = localSettings("k", { getItem: (key) => disk.get(key) ?? null, setItem: (key, value) => void disk.set(key, value), removeItem: (key) => void disk.delete(key) });
if (store.load() !== EMPTY) throw new Error("unreadable settings start fresh");
store.save(EMPTY);
if (store.unreadable() !== "{\"outputs\": [bro") throw new Error("unreadable settings must survive the next save");
store.dismissUnreadable();
if (store.unreadable() !== null || ![...disk.values()].includes("{\"outputs\": [bro")) throw new Error("dismissed, not deleted");
// A drag: its first step is saved at once, its last one always. A save that replaces everything also drops what is held.
const volume = (v: number) => ({ ...EMPTY, balance: v });
const onDisk = () => JSON.parse(disk.get("k")!).balance;
const expect = (want: number, what: string) => {
  if (onDisk() !== want) throw new Error(`${what}: saved ${onDisk()}, not ${want}`);
};
await new Promise((r) => setTimeout(r, 260));
store.saveSoon(volume(0.1));
expect(0.1, "the first step is saved at once");
store.saveSoon(volume(0.2));
store.saveSoon(volume(0.3));
expect(0.1, "a drag is held back");
store.flush();
expect(0.3, "quitting saves the last step");
store.saveSoon(volume(0.4));
await new Promise((r) => setTimeout(r, 300));
expect(0.4, "the last step comes by itself");
store.saveSoon(volume(0.5));
store.saveSoon(volume(0.6));
store.save(volume(0.9));
store.flush();
await new Promise((r) => setTimeout(r, 300));
expect(0.9, "a settings file replaces what was held");
store.saveSoon(volume(0.5));
store.saveSoon(volume(0.6));
disk.set("k", JSON.stringify(volume(0)));
store.flush();
expect(0, "settings that were reset stay reset");
const tuned = { ...ch("Footsteps"), volume: 0.5, evenOut: 0.4 };
const mine = { ...EMPTY, source: "here", running: true, agent: true, agentToken: "secret", channelDevices: { main: "1" }, outputs: [{ id: "a", name: "A" }], channels: { main: tuned }, held: { main: [{ app: "Game", preset: "Footsteps", before: { presetName: "Flat", preset: FLAT } }] } };
const file = exportSettings(mine);
if (/secret|"here"|"held"/.test(file)) throw new Error(`the file has this PC's own in it: ${file}`);
const other = { ...EMPTY, source: "there", agentToken: "theirs" };
const loaded = importSettings(file, other);
if (loaded.channels.main.presetName !== "Flat" || loaded.channels.main.evenOut !== 0.4 || loaded.channels.main.volume !== 0.5) throw new Error(`a game's preset is not the channel's own: ${JSON.stringify(loaded.channels.main)}`);
if (loaded.source !== "there" || loaded.agentToken !== "theirs" || loaded.running || loaded.outputs[0].id !== "a") throw new Error("what is this PC's own stays");
const refuses = (text: string, why: RegExp, part?: string) => {
  try {
    importSettings(text, other);
  } catch (e) {
    if (why.test((e as Error).message) && (!part || (e as { part?: string }).part === part)) return;
    throw e;
  }
  throw new Error(`took a bad file: ${text.slice(0, 80)}`);
};
const broken = (change: (settings: any) => void) => {
  const raw = JSON.parse(file);
  change(raw.settings);
  return JSON.stringify(raw);
};
refuses("nope", /isn't a FreeSeries/);
refuses("null", /isn't a FreeSeries/);
refuses('{"app":"Other","settings":{}}', /isn't a FreeSeries/);
refuses(file.replace('"version": 1', '"version": 3'), /newer/);
// A high pass is new in version 2, so an older FreeSeries says "newer" instead of "damaged". Without one it still reads the file.
const rumble = exportSettings({ ...mine, library: [{ name: "Rumble", preset: { preampDb: 0, bands: [{ kind: "highPass", fc: 40, gainDb: 0, q: 0.71 }] } }] });
if (!rumble.includes('"version": 2') || !file.includes('"version": 1')) throw new Error("only a file with a high pass is version 2");
if (importSettings(rumble, other).library[0].preset.bands[0].kind !== "highPass") throw new Error("a high pass comes back");
refuses(broken((s) => (s.outputs = [{ id: 4 }])), /damaged\. Nothing was changed/, "outputs");
refuses(broken((s) => (s.outputs = 5)), /damaged/);
refuses(broken((s) => (s.channels.main.preset.bands = [{ kind: "peak", fc: null, gainDb: 3, q: 1 }])), /damaged\. Nothing was changed/, "channels");
refuses(broken((s) => (s.library = [{ name: "x" }])), /damaged\. Nothing was changed/, "library");
refuses(broken((s) => (s.shortcuts.bypass = "Ctrl+C")), /damaged\. Nothing was changed/, "shortcuts");
if (importSettings(broken((s) => delete s.shortcuts), other).shortcuts !== DEFAULT_SHORTCUTS) throw new Error("a file from before shortcuts gets the default ones");
// From before the mic had one: it gets its keys, unless they are in use, and "none" stays none.
if (importSettings(broken((s) => delete s.shortcuts.mic), other).shortcuts.mic !== "Ctrl+Shift+F8") throw new Error("older shortcuts get one for the mic");
if (withMic({ ...DEFAULT_SHORTCUTS, bypass: "Ctrl+Shift+F8", mic: undefined! }).mic !== null || withMic({ ...DEFAULT_SHORTCUTS, mic: null }).mic !== null) throw new Error("the mic's keys are not taken from another shortcut");
refuses(broken((s) => (s.mic.volumeDb = 90)), /damaged\. Nothing was changed/, "mic");
// What evens out a channel is the channel's: neither an output's rule nor a game takes it along.
if (followOutput({ main: tuned }, { main: "Bass" }, look, [])?.channels.main.evenOut !== 0.4) throw new Error("an output's preset keeps evenOut");
const gameOpen = followApps({ main: { ...ch("Flat"), evenOut: 0.4 } }, {}, ["G"], { G: "Footsteps" }, () => "main", look, [])!;
if (gameOpen.channels.main.evenOut !== 0.4 || "evenOut" in gameOpen.held.main[0].before) throw new Error("a game's preset keeps evenOut");
if (followApps({ main: { ...gameOpen.channels.main, evenOut: 0.7 } }, gameOpen.held, [], {}, () => "main", look, [])!.channels.main.evenOut !== 0.7) throw new Error("closing the game keeps what was set meanwhile");
}
// The meters ask at their own pace, not while the page is hidden, and again by themselves when it is back.
{
const page = Object.assign(new EventTarget(), { hidden: false });
(globalThis as any).document = page;
const show = (hidden: boolean) => (page.hidden = hidden, page.dispatchEvent(new Event("visibilitychange")));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let asked = 0;
let shown = 0;
const stop = watch(20, async () => (asked++ === 2 ? Promise.reject("no answer") : asked), () => shown++);
await wait(410);
if (asked < 18 || asked > 22 || shown !== asked - 1) throw new Error(`20 ms apart: asked ${asked} times in 410 ms, shown ${shown}`);
show(true);
await wait(30);
asked = 5;
await wait(100);
if (asked !== 5) throw new Error("asks for a hidden page");
show(false);
if ((asked as number) !== 6) throw new Error("back in sight it asks at once");
stop();
shown = 0;
await wait(60);
show(false);
if ((asked as number) !== 6 || shown) throw new Error("stopped is stopped");
// Looked at early a few times, the next one still comes one step later.
asked = 0;
const rest = watch(60, async () => asked++);
for (let i = 0; i < 4; i++) (await wait(2), show(false));
const early = asked;
await wait(100);
rest();
if (asked === early) throw new Error("the next look was put off");
// Hidden, nothing is held back: the timers there are late.
const sent: number[] = [];
const steps = spaced<number>(1000, (v) => sent.push(v));
[1, 2, 3].forEach(steps.soon);
page.hidden = true;
steps.soon(4);
steps.flush();
if (sent.join() !== "1,4") throw new Error(`sent ${sent}`);
delete (globalThis as any).document;
}
console.log("pace ok");

// Hidden built-in presets are out of the tray and the shortcuts, but never the one that is playing.
const names = (hide: boolean, inUse: string) => offered([{ name: "Mine", preset: FLAT }], hide, inUse).map((n) => n.name).join();
if (names(true, "Mine") !== "Flat,Mine" || names(true, "Footsteps (edited)") !== "Flat,Footsteps,Mine" || !names(false, "Mine").startsWith("Flat,Footsteps,Tactical shooter")) throw new Error(`offered: ${names(true, "Footsteps (edited)")}`);
console.log("settings ok");

// Shortcuts are taken from every app, so nothing that types, copies or closes a window gets through.
const press = (keyCode: number, held = "") => JSON.stringify(readPress({ keyCode, ctrlKey: held.includes("C"), shiftKey: held.includes("S"), altKey: held.includes("A"), metaKey: held.includes("W") }));
const pressed: [string, RegExp][] = [
  [press(120, "CS"), /"Ctrl\+Shift\+F9"/], [press(75, "CS"), /"Ctrl\+Shift\+K"/], [press(124), /"keys":"F13"/], [press(38, "AS"), /"Alt\+Shift\+Up"/], [press(120, "CA"), /"Ctrl\+Alt\+F9"/],
  [press(17, "C"), /"held":"Ctrl"/], [press(120), /problem/], [press(67, "C"), /problem/], [press(65, "S"), /problem/], [press(81, "CA"), /types characters/], [press(115, "A"), /closes/], [press(75, "CSW"), /problem/], [press(13, "CS"), /problem/],
];
for (const [got, want] of pressed) if (!want.test(got)) throw new Error(`shortcut: ${got}, not ${want}`);
if (!Object.values(DEFAULT_SHORTCUTS).every(isShortcut) || ["Shift+Ctrl+F9", "F9", "", "Ctrl+Shift+", null].some(isShortcut)) throw new Error("isShortcut");
// On a Mac Command counts too, Option types characters, and a letter is the key's place: Y on a German keyboard is Z here.
const macPress = (keyCode: number, held = "", code = "") => JSON.stringify(readPress({ keyCode, code, ctrlKey: held.includes("C"), shiftKey: held.includes("S"), altKey: held.includes("A"), metaKey: held.includes("W") }, true));
for (const [got, want] of [
  [macPress(120, "CS"), /"Ctrl\+Shift\+F9"/], [macPress(75, "CW"), /"Ctrl\+Super\+K"/], [macPress(75, "CA"), /"Ctrl\+Alt\+K"/], [macPress(89, "CS", "KeyZ"), /"Ctrl\+Shift\+Z"/], [macPress(93, "W"), /"held":"Super"/],
  [macPress(120), /problem/], [macPress(67, "W"), /problem/], [macPress(75, "AS"), /problem/], [macPress(75, "C"), /problem/], [macPress(90, "SW"), /problem/],
] as const) if (!want.test(got)) throw new Error(`Mac shortcut: ${got}, not ${want}`);
if (!["Ctrl+Super+K", "Ctrl+Alt+K", "Alt+Shift+K"].every(isShortcut) || isShortcut("Super+K")) throw new Error("a settings file from the other system");
if (showKeys("Ctrl+Alt+Shift+Super+F9", true) !== "⌃⌥⇧⌘F9" || showKeys("Ctrl+Shift+F9") !== "Ctrl+Shift+F9") throw new Error("showKeys");
console.log("shortcuts ok");

// Typed values: what a field shows can be typed back into it, and nonsense changes nothing.
for (const [text, want] of [["1200", 1200], ["1.2k", 1200], ["1,5 kHz", 1500], ["2.5 kHz", 2500], ["110 Hz", 110], ["\u22124.0 dB", -4], ["+3dB", 3], [".5", 0.5], ["5.", 5], ["", null], ["-", null], ["abc", null], ["1.2.3", null], ["3 dogs", null]] as const)
  if (parseValue(text) !== want) throw new Error(`parseValue(${JSON.stringify(text)}) = ${parseValue(text)}`);

// Undo: a drag is one step, two separate edits are two, a loaded preset is always its own.
{
  const sound = (n: number) => ({ presetName: `s${n}`, preset: { preampDb: n, bands: [] } });
  let steps = pushUndo([], sound(1), 1000);
  steps = pushUndo(pushUndo(steps, sound(2), 1100), sound(3), 1700); // each within a moment of the one before
  if (steps.length !== 1 || steps[0].sound.presetName !== "s1") throw new Error("a drag undoes to where it began");
  steps = pushUndo(steps, sound(4), 5000);
  steps = pushUndo(steps, sound(5), 5100, true);
  if (steps.map((s) => s.sound.presetName).join() !== "s1,s4,s5") throw new Error("separate edits");
  if (pushUndo(steps, sound(6), 5200).length !== 4) throw new Error("an edit right after a load must not swallow the load");
}

// Another name for a preset goes everywhere the old one stood, and nowhere else.
{
  const at = (presetName: string, more = {}) => ({ volume: 1, muted: false, presetName, preset: FLAT, ...more });
  const all = {
    library: [{ name: "Mine", preset: FLAT }, { name: "Mine 2", preset: FLAT }],
    outputs: [{ id: "a", name: "A", presets: { main: "Mine", media: "Mine 2" } }, { id: "b", name: "B" }],
    removed: [{ id: "c", name: "C", presets: { main: "Mine" } }],
    appPresets: { Game: "Mine", Other: "Footsteps" },
    channels: { main: at("Mine (edited)"), media: at("Mine 2"), chat: at("Mine", { agent: true as const }) },
    held: { main: [{ app: "Game", preset: "Mine", before: { presetName: "Mine", preset: FLAT } }] },
    outputHeld: { main: { preset: "Mine", before: { presetName: "Mine 2", preset: FLAT } } },
  };
  const got = JSON.stringify(renamePreset(all, "Mine", "Best"));
  const want = JSON.stringify({ ...all, channels: { ...all.channels, chat: null } }).replace(/"Mine( \(edited\))?"/g, '"Best$1"').replace('"chat":null', `"chat":${JSON.stringify(all.channels.chat)}`);
  if (got !== want) throw new Error(`renamePreset:\n${got}\n${want}`);
}
// A low battery is said once per level, and again only after charging.
{
  let told: number | null = null;
  const said = [0.5, 0.2, 0.19, null, 0.18, 0.1, 0.05, 0.2, 0.6, 0.125].map((charge) => {
    const low = batteryLow(charge, told);
    told = low.told;
    return low.warn ? charge : "";
  }).join();
  if (said !== ",0.2,,,,0.1,,,,0.125") throw new Error(`battery: ${said}`);
}
// Nothing that ships plays over full scale, and none is quieter than it has to be.
for (const { name, preset } of [...BUILTIN, ...MIC_PRESETS]) if (Math.abs(peakDb(preset)) > 0.1) throw new Error(`${name}: its loudest point is ${peakDb(preset).toFixed(2)} dB`);

// An output taken off the list keeps its correction, rules and ear test for when it comes back, also under a new id.
{
  const headset = { id: "a", name: "Headphones (7- Arctis)", correction: { name: "Arctis", preset: FLAT }, presets: { main: "Mine" } };
  const other = { id: "b", name: "Speakers" };
  const gone = changeOutputs([headset, other], [other], []);
  if (gone.outputs.length !== 1 || gone.removed[0]?.id !== "a") throw new Error("remembers what was removed");
  const back = changeOutputs(gone.outputs, [other, { id: "c", name: "Headphones (8- Arctis)" }], gone.removed);
  if (back.outputs[1].id !== "c" || back.outputs[1].correction?.name !== "Arctis" || back.outputs[1].presets?.main !== "Mine" || back.removed.length) throw new Error("gets it back");
  if (changeOutputs([other], [], []).removed.length) throw new Error("nothing set up, nothing to remember");
  if (changeOutputs([headset, other], [other, headset], []).removed.length) throw new Error("a new order removes nothing");
  if (dropRules([headset, other], "Mine")[0].presets?.main !== undefined || dropRules([headset], "Yours")[0].presets?.main !== "Mine") throw new Error("a deleted preset takes its rules along");
}
console.log("edits ok");

// QA 2026-12-28. A balance without another side turned everything down; past us is only what isn't one of ours.
if ([balancePull("main", undefined, 1), balancePull("main", "media", 1), balancePull("main", "media", -1), balancePull("media", "media", -0.5), balancePull("chat", "media", 1)].map((n) => n + 0).join() !== "0,-1,0,-0.5,0") throw new Error("balancePull");
if (!playsPast("tv", ["fx", "fx2"]) || playsPast("fx2", ["fx", "fx2"]) || playsPast(null, ["fx"]) || playsPast(undefined, ["fx"]) || playsPast("tv", [])) throw new Error("playsPast");
{
  const strips = [{ key: "main", deviceId: "fx" }, { key: "media", deviceId: "fx2" }];
  const apps = [{ name: "Spotify", device: null }, { name: "Spotify", device: "fx2" }, { name: "Game", device: null }, { name: "Odd", device: "tv" }];
  const at = (name: string, remembered: string | undefined, playing: boolean) => channelOfApp(name, apps, strips, remembered, playing).key;
  if ([at("Spotify", undefined, true), at("Game", "media", true), at("Odd", undefined, true), at("Game", "media", false), at("Spotify", undefined, false), at("Game", "chat", false)].join() !== "media,main,main,media,main,main") throw new Error("channelOfApp");
}
// A preset saved again: whoever plays it, or goes back to it, gets the new curve. An edit of it and an agent's stay.
{
  const [was, next] = [{ preampDb: -1, bands: [] }, { preampDb: -2, bands: [] }];
  const on = (presetName: string, more = {}) => ({ volume: 1, muted: false, presetName, preset: was, ...more });
  const before = { presetName: "Mine", preset: was };
  const all = renewPreset({ channels: { main: on("Mine"), media: on("Mine (edited)"), chat: on("Mine", { agent: true }), x: on("Yours") }, held: { main: [{ app: "Game", preset: "Footsteps", before }] }, outputHeld: { main: { preset: "Footsteps", before } } }, "Mine", next);
  if (Object.values(all.channels).map((c) => c.preset.preampDb).join() !== "-2,-1,-1,-1" || all.held.main[0].before.preset !== next || all.outputHeld.main.before.preset !== next) throw new Error(`renewPreset: ${JSON.stringify(all)}`);
}
console.log("sound state ok");

// Sonar's presets: bands as they are, the sliders as the peaks they are heard as, and what can't come along named.
{
  const filter = (type: string, frequency: unknown, gain: unknown, qFactor: unknown = 1, enabled = true) => ({ enabled, type, frequency, gain, qFactor });
  const sonar = (filters: object[], more: object = {}, enabled = true) => JSON.stringify({ parametricEQ: { enabled, ...Object.fromEntries(filters.map((f, i) => [`filter${i + 1}`, f])) }, ...more });
  const full = readSonar(sonar(
    [filter("lowShelving", 95, 3.5, 0.5), filter("highShelving", 9000, 2.5, 2), filter("peakingEQ", 420, -2.25, 1.3), filter("peakingEQ", 3100, 4, 3, false), filter("notchFilter", 6100, 0, 8), filter("highPass", 25, 0, 0.7071), filter("peakingEQ", 8000, 0), filter("wobble", 800, 3)],
    { bassBoostState: { enabled: true, value: 4 }, trebleBoostState: { enabled: false, value: 2 }, voiceClarityState: { enabled: true }, generalGain: 6, virtualSurroundState: true, smartVolume: { enabled: true } },
  ));
  const bands = full.preset.bands.map((b) => [b.kind, b.fc, b.gainDb, b.q].join(" "));
  const want = ["lowShelf 95 3.5 0.5", "highShelf 9000 2.5 2", "peak 420 -2.25 1.3", "highPass 25 0 0.71", "peak 80 4 2.02"];
  if (bands.join() !== want.join() || full.preset.preampDb !== 6) throw new Error(`Sonar's bands: ${JSON.stringify(full)}`);
  if (full.without.length !== 4 || !full.without[0].startsWith("a notch at 6.1 kHz") || !/doesn't have at 800 Hz/.test(full.without[1])) throw new Error(`what is left behind is named: ${full.without}`);
  // Gaps: numbers as text, nothing where a number should be, a filter without a frequency.
  const gaps = readSonar(sonar([filter("peakingEQ", "110", 2), filter("peakingEQ", 2600, null), filter("highShelving", 7000, -40, null), filter("peakingEQ", null, 3)], { generalGain: null }));
  if (JSON.stringify(gaps.preset) !== JSON.stringify({ preampDb: 0, bands: [{ kind: "peak", fc: 110, gainDb: 2, q: 1 }, { kind: "highShelf", fc: 7000, gainDb: -18, q: 0.71 }] }) || gaps.without.length !== 1) throw new Error(`gaps: ${JSON.stringify(gaps)}`);
  const row = (name: string, channel: number, data: string) => ({ name, channel, data, active: false });
  const offered = sonarPresets([row(" Mine ", 1, sonar([filter("peakingEQ", 100, 3)])), row("Off", 1, sonar([filter("peakingEQ", 100, 3)], {}, false)), row("Voice", 3, sonar([filter("peakingEQ", 100, 3)])), row("Torn", 4, '{"parametricEQ":'), row("Null", 5, "null")]);
  if (offered.presets.length !== 1 || offered.presets[0].name !== "Mine" || offered.presets[0].from !== "Game" || offered.flat !== 1 || offered.mic !== 1 || offered.unreadable !== 2) throw new Error(`what is offered: ${JSON.stringify(offered)}`);
}
// Ear test: ISO 226 says a typical ear needs more level in the bass at 60 phon; the staircase closes in
// on the level that sounds the same, a "same" ends a band at once, and a flat result makes a flat preset.
import { EAR_BANDS, REFERENCE_DB, answer, earPreset, startEar, typicalDb } from "./eartest.ts";
near(typicalDb(1000), 0, "1 kHz is the reference");
if (!(typicalDb(63) > 20 && typicalDb(63) < 30 && typicalDb(3150) < 0)) throw new Error(`ISO 226 at 60 phon: 63 Hz ${typicalDb(63)}, 3150 Hz ${typicalDb(3150)}`);
let ear = startEar();
if (ear.band !== 0 || ear.db !== REFERENCE_DB + typicalDb(EAR_BANDS[0])) throw new Error(`starts where a typical ear would match: ${JSON.stringify(ear)}`);
// Someone whose headset is 6 dB weak at 63 Hz: matches at typical + 6.
const truth = REFERENCE_DB + typicalDb(EAR_BANDS[0]) + 6;
for (let i = 0; i < 20 && ear.band === 0; i++) ear = answer(ear, Math.abs(ear.db - truth) < 1 ? "same" : ear.db > truth ? "louder" : "quieter");
const first = ear.points[0];
if (ear.band !== 1 || Math.abs(first.deviationDb - 6) > 1.5) throw new Error(`the staircase finds the 6 dB dip: ${JSON.stringify(first)}`);
ear = answer(ear, "same");
if (ear.band !== 2 || ear.points[1].deviationDb !== 0) throw new Error("same on the first try is no deviation");
// Always "quieter": it stops at the ceiling and says it couldn't match.
for (let i = 0; i < 30 && ear.band === 2; i++) ear = answer(ear, "quieter");
if (ear.band !== 3 || !ear.points[2].limited) throw new Error(`a band that never matches is marked: ${JSON.stringify(ear.points[2])}`);
const fix = earPreset([{ hz: 63, deviationDb: 6, limited: false }, { hz: 4000, deviationDb: -0.5, limited: false }, { hz: 8000, deviationDb: -12, limited: false }]);
if (fix.bands.length !== 2 || fix.bands[0].gainDb !== 6 || fix.bands[1].gainDb !== -6 || fix.preampDb > -5) throw new Error(`a dip is filled, a tiny one ignored, a big one capped, headroom kept: ${JSON.stringify(fix)}`);
console.log("ear ok");

// "Set up my voice": looks like the engine's, every 100 ms, a breath every three seconds. `off`: how this voice differs, by frequency.
{
  const TYPICAL_READER = [-20, -17, -13, -8, -1, 3, 4, 3, 5, 6, 5, 3, 0, -1, -1, -3, -4, -6, -6, -6, -8, -14, -30, -40, -40];
  const reader = (level: number, off: (hz: number) => number = () => 0, room = -90, swing = 6) =>
    Array.from({ length: 150 }, (_, t) => THIRDS.map((hz, i) => (t % 30 < 5 ? room : Math.max(room, level - 15 + TYPICAL_READER[i] + off(hz) + swing * Math.sin(t))))); // eslint-disable-line
  const near1 = (hz: number, fc: number) => Math.abs(Math.log2(hz / fc)) < 0.6;
  const plain = tuneVoice(reader(-20));
  if (plain.words.length || plain.eq.bands.length !== 1 || plain.evenOut !== 0) throw new Error(`a normal voice is left alone: ${JSON.stringify(plain)}`);
  const expect = (what: string, off: (hz: number) => number, up: boolean) => {
    const t = tuneVoice(reader(-20, off));
    if (!t.words.includes(what) || t.eq.bands.slice(1).some((b) => b.gainDb > 0 !== up)) throw new Error(`${what}: ${JSON.stringify(t)}`);
    if (peakDb(t.eq) > 0.1) throw new Error(`${what}: its boost is not taken off again, ${peakDb(t.eq)} dB`);
  };
  expect("Less boom", (hz) => (near1(hz, 200) ? 10 : 0), false);
  expect("A fuller voice", (hz) => (hz < 350 ? -12 : 0), true);
  expect("Less nasal", (hz) => (near1(hz, 1000) ? 8 : 0), false);
  expect("Clearer words", (hz) => (hz > 2400 && hz < 4500 ? -7 : 0), true);
  expect("Softer S", (hz) => (hz > 4900 ? 10 : 0), false);
  if (tuneVoice(reader(-20, (hz) => (hz > 4900 ? -40 : 0))).words.length) throw new Error("what a microphone doesn't pick up is not boosted");
  const quiet = tuneVoice(reader(-32));
  near(quiet.volumeDb - plain.volumeDb, 12 - Math.max(0, quiet.volumeDb - 12), "12 dB quieter gets 12 dB more, up to the most there is");
  if (quiet.tooQuiet || !tuneVoice(reader(-45)).tooQuiet) throw new Error("only a voice beyond the volume's reach is called too quiet");
  if (tuneVoice(reader(-20, undefined, undefined, 14)).evenOut < 0.3) throw new Error("a voice that jumps up and down is evened out");
  if (spoken(reader(-20)).length !== 125) throw new Error(`breaths don't count: ${spoken(reader(-20)).length}`);
  if (spoken(Array.from({ length: 100 }, () => THIRDS.map(() => -40))).length) throw new Error("a fan is not a voice");
}
console.log("voice setup ok");
