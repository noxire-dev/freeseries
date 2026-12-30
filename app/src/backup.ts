// The settings as a file: for a new PC, a reinstall, or trying something you may want back.

import { EMPTY, followApps, followOutput, readSettings } from "./store.ts";
import type { Saved } from "./store.ts";
import { ACTIONS, isShortcut } from "./shortcuts.ts";

const VERSION = 2;
const usesHighPass = (settings: unknown) => JSON.stringify(settings).includes('"kind":"highPass"');

/** Left out of a file: what only means something on this PC, right now, and the agent's key. */
type Kept = Omit<Saved, "source" | "running" | "agent" | "agentToken" | "held" | "outputHeld" | "heldSpatial" | "channelDevices">;

/** What goes into the file. A channel that is on a game's or an output's preset is saved with the sound it goes back to. */
export function exportSettings(saved: Saved): string {
  const { source, running, agent, agentToken, held, outputHeld, heldSpatial, channelDevices, ...settings } = saved;
  const closed = followApps(saved.channels, held, [], {}, () => "main", () => null, saved.library);
  const own = { channels: saved.channels, library: saved.library, ...closed };
  const { channels, library } = followOutput(own.channels, undefined, () => null, own.library, {}, outputHeld) ?? own;
  const kept: Kept = { ...settings, channels, library };
  return `${JSON.stringify({ app: "FreeSeries", version: usesHighPass(kept) ? VERSION : 1 /* versions before the high pass read it too */, settings: kept }, null, 2)}\n`;
}

type Check = (value: any) => boolean;
const yes: Check = (v) => typeof v === "boolean";
const text: Check = (v) => typeof v === "string";
const number = (lo: number, hi: number): Check => (v) => typeof v === "number" && v >= lo && v <= hi; // NaN fails both
const orNull = (check: Check): Check => (v) => v === null || check(v);
const maybe = (check: Check): Check => (v) => v === undefined || check(v);
const isObject: Check = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (check: Check): Check => (v) => Array.isArray(v) && v.every(check);
const each = (check: Check): Check => (v) => isObject(v) && Object.values(v).every(check);
const shape = (fields: Record<string, Check>): Check => (v) => isObject(v) && Object.entries(fields).every(([key, check]) => check(v[key]));

const gain = number(-60, 60);
const preset = shape({ preampDb: gain, bands: list(shape({ kind: (v) => ["peak", "lowShelf", "highShelf", "highPass"].includes(v), fc: number(1, 24000), gainDb: gain, q: number(0.01, 100) })) });
const named = { name: text, preset };
const output = shape({
  id: text,
  name: text,
  correction: maybe(orNull(shape(named))),
  presets: maybe(each(text)),
  earTest: maybe(shape({ date: text, correction: orNull(text), points: list(shape({ hz: number(1, 24000), deviationDb: gain })) })),
});
const CHECKS: Record<keyof Kept, Check> = {
  outputs: list(output),
  removed: list(output),
  autoSwitch: yes,
  direct: yes,
  chosen: orNull(text),
  hotkeys: yes,
  shortcuts: (v) => isObject(v) && ACTIONS.every(({ action }) => v[action] === null || isShortcut(v[action])),
  channels: each(shape({ volume: number(0, 1), muted: yes, presetName: text, preset, evenOut: maybe(number(0, 1)), noiseRemoval: maybe(number(0, 1)) })),
  balance: number(-1, 1),
  balanceWith: (v) => v === "media" || v === "chat",
  bypass: yes,
  loud: yes,
  library: list(shape(named)),
  hideBuiltin: yes,
  lookForUpdates: yes,
  assignments: each(text),
  appPresets: each(text),
  appSpatial: each(text),
  dial: yes,
  display: yes,
  batteryWarning: yes,
  screen: (v) => isObject(v) && Object.entries(EMPTY.screen).every(([key, now]) => typeof v[key] === typeof now),
  headsetSettings: each(number(-1000, 1000)),
  mic: shape({ list: list(shape({ id: text, name: text })), chosen: orNull(text), autoSwitch: yes, on: yes, strength: number(0, 1), volumeDb: number(-12, 12), evenOut: number(0, 1), eq: preset, monitor: yes, cable: maybe(text) }),
};

/**
 * The settings from a file, on top of what stays this PC's own. Throws a sentence when the file isn't one of ours or
 * a part of it is damaged: half a file is never taken over.
 */
export function importSettings(file: string, now: Saved): Saved {
  let raw: any;
  try {
    raw = JSON.parse(file);
  } catch {
    // said below
  }
  if (!isObject(raw) || raw.app !== "FreeSeries" || !isObject(raw.settings)) throw new Error("That isn't a FreeSeries settings file.");
  if (typeof raw.version === "number" && raw.version > VERSION) throw new Error("That file is from a newer FreeSeries. Update this one first.");
  const read = readable(raw.settings);
  const bad = Object.entries(CHECKS).find(([key, check]) => !check(read?.[key as keyof Kept]));
  if (!read || bad) throw Object.assign(new Error("That file is damaged. Nothing was changed. Try another copy of it."), { part: bad?.[0] });
  const kept = Object.fromEntries(Object.keys(CHECKS).map((key) => [key, read[key as keyof Kept]])) as unknown as Kept;
  const { source, agent, agentToken, channelDevices } = now;
  return { ...kept, source, agent, agentToken, channelDevices, held: {}, outputHeld: {}, heldSpatial: {}, running: now.running && kept.outputs.length > 0, mic: { ...kept.mic, cable: now.mic.cable, on: now.mic.on && kept.mic.list.length > 0 } };
}

/** A file from an older version is brought up to date like stored settings are. Null: it isn't even that. */
function readable(settings: Record<string, unknown>): Saved | null {
  try {
    return readSettings(settings);
  } catch {
    return null;
  }
}
