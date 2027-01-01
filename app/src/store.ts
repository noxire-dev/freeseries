import type { Preset } from "./api";
import { BUILTIN } from "./builtin.ts";
import { isBroadcast, sameDevice } from "./devices.ts";
import type { ExtraChannel } from "./devices.ts";
import type { EarPoint } from "./eartest.ts";
import { spaced } from "./pace.ts";
import { DEFAULT_SCREEN } from "./screen.ts";
import type { ScreenSettings } from "./screen.ts";
import { DEFAULT_SHORTCUTS, withMic } from "./shortcuts.ts";
import type { Shortcuts } from "./shortcuts.ts";

export interface NamedPreset {
  name: string;
  preset: Preset;
  /** What a built-in one does, in a few words. */
  about?: string;
}

/** One of the user's real outputs. The only EQ that belongs to it is the one that fixes the device itself. */
export interface SavedOutput {
  id: string;
  name: string;
  /** Headphone correction (AutoEq). */
  correction?: Correction | null;
  /** Optional rules: a preset name per channel key, loaded whenever this output starts playing. */
  presets?: Record<string, string>;
  /** The last ear test on this output: when, with which correction on, and what it found. */
  earTest?: { date: string; correction: string | null; points: EarPoint[] };
}

/** Several people measured the same model: `source` and `path` say which measurement this is. Missing before 2026-12-22. */
export type Correction = NamedPreset & { source?: string; path?: string };

/** The microphone path: which mic, whether it runs, and whether its background noise is removed. */
export interface SavedMic {
  /** The mics to use, most preferred first. Names as last listed, so a re-detected headset (new id, "8-" for "7-") is found again. */
  list: { id: string; name: string }[];
  /** One pinned by hand, ahead of the order, until it is unpinned. */
  chosen: string | null;
  /** Move to the next mic when one goes away. Off: only the first is ever used. */
  autoSwitch: boolean;
  on: boolean;
  /** How much background noise is removed, 0 to 1. */
  strength: number;
  /** The mic's volume in dB, -12 to +12. Windows' slider on the virtual mic is held at 100 %. */
  volumeDb: number;
  /** How far quiet and loud speech are brought together, 0 (off) to 1. */
  evenOut: number;
  eq: Preset;
  /** Play the voice back on the output in use. */
  monitor: boolean;
  /** The id of VB-CABLE's input when it was last listed: the voice goes on into it when a list leaves it out. */
  cable?: string;
}

/** A channel: its mixer settings and its sound, the curve the editor edits. Volume is the slider position, 0 to 1. */
export interface SavedChannel {
  volume: number;
  muted: boolean;
  presetName: string;
  preset: Preset;
  /** An agent set this curve and nobody has saved it. */
  agent?: true;
  /** How far quiet and loud moments are brought together, 0 (off) to 1. Stays when another preset loads. */
  evenOut?: number;
  /** Chat only: how much background noise is removed from the other people's voices, 0 (off) to 1. */
  noiseRemoval?: number;
}

/** The channel with another sound. Its mixer settings and its clean-up stay. */
function withSound({ agent: _, ...channel }: SavedChannel, sound: UndoStep["sound"]): SavedChannel {
  return { ...channel, ...sound };
}

export const FLAT: Preset = { preampDb: 0, bands: [] };
export const DEFAULT_CHANNEL: SavedChannel = { volume: 1, muted: false, presetName: "Flat", preset: FLAT };

export interface Saved {
  /** Only set when the virtual device couldn't be found by name and the user picked one. */
  source: string | null;
  /** Most preferred first. */
  outputs: SavedOutput[];
  /** Outputs taken off the list that had something set up, so adding one again brings it back. */
  removed: SavedOutput[];
  running: boolean;
  /** Move between outputs by itself. Off: only the first output is ever used. */
  autoSwitch: boolean;
  /** Take the output for FreeSeries alone: less delay, and no other app can play straight to it. */
  direct: boolean;
  /** An output the user picked to play on now, ahead of the order, until they hand it back. */
  chosen: string | null;
  /** Ask GitHub once a day whether there is a newer version. */
  lookForUpdates: boolean;
  /** Global keyboard shortcuts for the EQ, the mic and switching the sound preset. */
  hotkeys: boolean;
  /** Their keys, by action. */
  shortcuts: Shortcuts;
  /** Mixer settings by channel key ("main", "chat", ...). */
  channels: Record<string, SavedChannel>;
  /** Balance between Game and the channel in `balanceWith`: -1 all game, 0 both, +1 all of the other. */
  balance: number;
  /** Which channel the balance, and so the ChatMix dial, sets against Game when both exist. */
  balanceWith: ExtraChannel;
  bypass: boolean;
  /** Play presets at full level, without their headroom cut; the limiter keeps the peaks in. */
  loud: boolean;
  library: NamedPreset[];
  /** Leave the presets that ship with the app out of the menus and the preset shortcuts. */
  hideBuiltin: boolean;
  /** Which channel an app belongs on, by app name. Apps on the main channel aren't listed: that is where everything plays anyway. */
  assignments: Record<string, string>;
  /** A preset per app name, loaded into the app's channel while the app is open. */
  appPresets: Record<string, string>;
  /** The apps whose preset is loaded right now, per channel, and what to go back to when they close. */
  held: Record<string, Hold[]>;
  /** What a channel goes back to when the output whose rule loaded something into it stops playing. */
  outputHeld: Record<string, OutputHold>;
  /** The spatial format per app name, on the app's channel while it is open: "off" or the format's GUID. What a channel has otherwise is Windows' own setting. */
  appSpatial: Record<string, string>;
  heldSpatial: Record<string, Hold<string>[]>;
  /** The headset's ChatMix dial sets the balance. */
  dial: boolean;
  /** Show the balance on the headset's display while the dial turns. */
  display: boolean;
  /** Say so when the headset's battery runs low. */
  batteryWarning: boolean;
  /** What the headset's display shows the rest of the time, and how it is kept from burning in. */
  screen: ScreenSettings;
  /** The user's choices for a headset's settings, by "model:key". Headsets don't report them, so they are sent again whenever the headset appears. */
  headsetSettings: Record<string, number>;
  /** Let an AI agent in through the local MCP endpoint. The token is made the first time this is switched on. */
  agent: boolean;
  agentToken: string;
  /** The id of each channel's device while the names were right, so one that loses its name gets it back. */
  channelDevices: Record<string, string>;
  mic: SavedMic;
}

export interface SettingsStore {
  load(): Saved;
  /** At once, in place of anything `saveSoon` still holds back. */
  save(saved: Saved): void;
  /** At once too, unless the last save is a moment ago: a drag is saved four times a second, its last step always. */
  saveSoon(saved: Saved): void;
  /** Saves what is held back. */
  flush(): void;
  /** Settings that could not be read, as they were stored. Null: there are none, or they have been dealt with. */
  unreadable(): string | null;
  /** Stop mentioning them. They stay in storage. */
  dismissUnreadable(): void;
}

export const EMPTY: Saved = { source: null, outputs: [], removed: [], running: false, autoSwitch: true, direct: false, chosen: null, lookForUpdates: true, hotkeys: true, shortcuts: DEFAULT_SHORTCUTS, channels: {}, balance: 0, balanceWith: "chat", bypass: false, loud: false, library: [], hideBuiltin: false, assignments: {}, appPresets: {}, held: {}, outputHeld: {}, appSpatial: {}, heldSpatial: {}, dial: true, display: true, batteryWarning: true, screen: DEFAULT_SCREEN, headsetSettings: {}, agent: false, agentToken: "", channelDevices: {}, mic: { list: [], chosen: null, autoSwitch: true, on: false, strength: 1, volumeDb: 0, evenOut: 0, eq: FLAT, monitor: false } };

/** 0.1.x stored a single route with one global preset. */
function fromRoute(raw: Record<string, any>): Record<string, any> {
  if (raw.outputs || !raw.route) return raw;
  return { bypass: raw.bypass, library: raw.library, running: true, outputs: [{ id: raw.route.to, name: "", presetName: raw.presetName ?? "Flat", preset: raw.preset }] };
}

/**
 * Until 0.2.0 the sound preset sat on the output, and a channel could name a second one that ran
 * in series with it: two curves and two preamps, 10 dB quieter than anyone meant. The sound now
 * belongs to the channel alone. A channel that had picked its own keeps it; otherwise the main
 * channel inherits what the first output was playing.
 */
export function migrate(stored: Record<string, any>): Partial<Saved> {
  const raw = fromRoute(stored);
  const old: Record<string, any>[] = raw.outputs ?? [];
  if (!old.some((o) => "preset" in o) && !Object.values<Record<string, any>>(raw.channels ?? {}).some((c) => !c.preset)) return raw;
  const named = [...BUILTIN, ...(raw.library ?? [])] as NamedPreset[];
  const channels: Record<string, SavedChannel> = {};
  for (const [key, c] of Object.entries<Record<string, any>>({ main: {}, ...raw.channels })) {
    const picked = named.find((n) => n.name === c.presetName);
    const sound =
      c.preset ? { presetName: c.presetName ?? "Flat", preset: c.preset }
      : picked ? { presetName: picked.name, preset: picked.preset }
      : key === "main" && old[0]?.preset ? { presetName: old[0].presetName ?? "Flat", preset: old[0].preset }
      : DEFAULT_CHANNEL;
    channels[key] = { volume: c.volume ?? 1, muted: c.muted ?? false, presetName: sound.presetName, preset: sound.preset };
  }
  return { ...raw, channels, outputs: old.map((o) => ({ id: o.id, name: o.name, correction: o.correction })) };
}

/** What a channel's preset is called once its curve is `next`: a hand-made change shows, from Flat too. */
export const editedName = (was: string, next: Preset) => (!next.bands.length && !next.preampDb ? "Flat" : was.endsWith(" (edited)") ? was : `${was} (edited)`);

/** Before 2026-12-19 a curve drawn on Flat was still called Flat, so nothing knew there was something to lose. */
export const nameCustomFlat = (channels: Record<string, SavedChannel>) =>
  Object.fromEntries(Object.entries(channels).map(([key, c]) => [key, c.presetName === "Flat" ? { ...c, presetName: editedName("Flat", c.preset) } : c]));

/** Names a preset of one's own can't have: a lookup by name finds the built-in first, and "(edited)" means unsaved. */
export const reservedName = (name: string) => / \(edited\)$/.test(name) || ["Flat", ...BUILTIN.map((n) => n.name)].some((n) => n.toLowerCase() === name.toLowerCase());

/** The presets the menus and the shortcuts go through: Flat, the built-in ones unless they are hidden, one's own. The one in use is always there. */
export const offered = (library: NamedPreset[], hideBuiltin: boolean, inUse: string): NamedPreset[] =>
  [{ name: "Flat", preset: FLAT }, ...BUILTIN.filter((n) => !hideBuiltin || n.name === baseName(inUse)), ...library];

/** `name`, or "name 2", "name 3" when it is taken. */
export function freeName(library: NamedPreset[], name: string): string {
  let free = name;
  for (let i = 2; reservedName(free) || library.some((n) => n.name === free); i++) free = `${name.replace(/ \(edited\)$/, "")} ${i}`;
  return free;
}

/** A sound to go back to. */
export type UndoStep = { sound: Pick<SavedChannel, "presetName" | "preset" | "agent">; at: number; load: boolean };
const GESTURE_MS = 700;
const SAVE_MS = 250;

/**
 * The undo steps with the sound from before a change added. Edits that follow each other within a moment (a drag, a
 * held arrow key) are one step, back to where it began. Loading a preset is always a step of its own.
 */
export function pushUndo(steps: UndoStep[], sound: UndoStep["sound"], now: number, load = false): UndoStep[] {
  const last = steps[steps.length - 1];
  if (last && !load && !last.load && now - last.at < GESTURE_MS) return [...steps.slice(0, -1), { ...last, at: now }];
  return [...steps.slice(-99), { sound: { presetName: sound.presetName, preset: sound.preset, agent: sound.agent }, at: now, load }];
}

/** The list of outputs after the user changed it. What a removed one had set up is kept, and comes back with it. */
export function changeOutputs(old: SavedOutput[], next: SavedOutput[], removed: SavedOutput[]): { outputs: SavedOutput[]; removed: SavedOutput[] } {
  const gone = old.filter((o) => !next.some((n) => n.id === o.id) && (o.correction || o.earTest || Object.keys(o.presets ?? {}).length > 0));
  let kept = [...removed.filter((r) => !gone.some((g) => sameDevice(g.name, r.name))), ...gone];
  const outputs = next.map((n) => {
    const before = old.some((o) => o.id === n.id) ? undefined : (kept.find((r) => r.id === n.id) ?? kept.find((r) => sameDevice(r.name, n.name)));
    if (!before) return n;
    kept = kept.filter((r) => r !== before);
    return { ...before, id: n.id, name: n.name };
  });
  return { outputs, removed: kept };
}

/** The outputs without the rules that load a preset which is being deleted. */
export const dropRules = (outputs: SavedOutput[], name: string): SavedOutput[] =>
  outputs.map((o) => (Object.values(o.presets ?? {}).includes(name) ? { ...o, presets: Object.fromEntries(Object.entries(o.presets!).filter(([, n]) => n !== name)) } : o));

/** Until 2026-12-19 a preset could be saved as "Footsteps" and then never be found behind the built-in one. */
export const ownNames = (library: NamedPreset[]) => library.map((n) => (reservedName(n.name) ? { ...n, name: freeName(library, n.name) } : n));

/**
 * The library with a channel's unsaved curve added, for when something else is about to load over it.
 * Takes a free name, so it never overwrites. The same library when there is nothing to keep.
 * An agent's curve is kept too, except from the agent itself: it tunes in many small steps.
 */
export function keepUnsaved(library: NamedPreset[], channel: SavedChannel, why: string): NamedPreset[] {
  const same = JSON.stringify(channel.preset);
  const unsaved = channel.presetName.endsWith(" (edited)") || (channel.agent && why !== "before agent");
  if (!unsaved || library.some((n) => JSON.stringify(n.preset) === same)) return library;
  const base = channel.presetName.replace(/ \(edited\)$/, "").replace(new RegExp(` \\(${why}( \\d+)?\\)$`), "");
  let name = `${base} (${why})`;
  for (let i = 2; library.some((n) => n.name === name); i++) name = `${base} (${why} ${i})`;
  return [...library, { name, preset: channel.preset }];
}

/**
 * Everything that plays a preset, after a new curve was saved under its name: the channels that have it unedited, and
 * the sounds that come back when an app closes or the output changes. An agent's curve is its own, whatever its name.
 */
export function renewPreset<S extends Pick<Saved, "channels" | "held" | "outputHeld">>({ channels, held, outputHeld }: S, name: string, preset: Preset): Pick<Saved, "channels" | "held" | "outputHeld"> {
  const renew = <T extends UndoStep["sound"]>(sound: T): T => (sound.presetName === name && !sound.agent ? { ...sound, preset } : sound);
  const each = <A,>(all: Record<string, A>, change: (one: A) => A) => Object.fromEntries(Object.entries(all).map(([key, one]) => [key, change(one)]));
  return {
    channels: each(channels, renew),
    held: each(held, (stack) => stack.map((hold) => ({ ...hold, before: renew(hold.before) }))),
    outputHeld: each(outputHeld, (hold) => ({ ...hold, before: renew(hold.before) })),
  };
}

/**
 * Everything that names a preset, after it got another name: the library, the rules of apps and outputs, the channels
 * (edited or not) and the sounds that come back when an app closes or the output changes.
 */
export function renamePreset<S extends Pick<Saved, "library" | "outputs" | "removed" | "appPresets" | "channels" | "held" | "outputHeld">>(all: S, from: string, to: string): Pick<Saved, "library" | "outputs" | "removed" | "appPresets" | "channels" | "held" | "outputHeld"> {
  const each = <A,>(one: Record<string, A>, change: (value: A) => A) => Object.fromEntries(Object.entries(one).map(([key, value]) => [key, change(value)]));
  const name = (old: string) => (old === from ? to : old);
  const outputs = (list: SavedOutput[]) => list.map((o) => (o.presets ? { ...o, presets: each(o.presets, name) } : o));
  const sound = <T extends UndoStep["sound"]>(old: T) => renameSound(old, from, to);
  return {
    library: all.library.map((n) => (n.name === from ? { ...n, name: to } : n)),
    outputs: outputs(all.outputs),
    removed: outputs(all.removed),
    appPresets: each(all.appPresets, name),
    channels: each(all.channels, sound),
    held: each(all.held, (stack) => stack.map((hold) => ({ ...hold, preset: name(hold.preset), before: sound(hold.before) }))),
    outputHeld: each(all.outputHeld, (hold) => ({ ...hold, preset: name(hold.preset), before: sound(hold.before) })),
  };
}
/** An agent's curve is its own, whatever its name. */
export const renameSound = <T extends UndoStep["sound"]>(sound: T, from: string, to: string): T =>
  baseName(sound.presetName) === from && !sound.agent ? { ...sound, presetName: to + sound.presetName.slice(from.length) } : sound;

const baseName = (presetName: string) => presetName.replace(/ \(edited\)$/, "");
type Find = (name: string) => Preset | null;
const presetFor = (name: string | undefined, find: Find) => (name === "Flat" ? FLAT : name === undefined ? null : find(name));

/** A preset an output loaded into a channel, and what was there before it. */
export type OutputHold = Omit<Hold, "app">;

/**
 * The channels after another output starts playing, and the library with the unsaved curves that had to be kept first.
 * Its rules load their presets. A channel it has no rule for gets back what it had before the last output's rule, unless
 * something else was picked meanwhile (`outputHeld`, saved). Null: nothing changes. A channel already on the rule's
 * preset, edited or not, is left alone. While an app's preset is on a channel it stays, and all this happens to the
 * sound under it.
 */
export function followOutput(
  channels: Record<string, SavedChannel>,
  rules: Record<string, string> | undefined,
  find: Find,
  library: NamedPreset[],
  held: Record<string, Hold[]> = {},
  outputHeld: Record<string, OutputHold> = {},
): { channels: Record<string, SavedChannel>; library: NamedPreset[]; held: Record<string, Hold[]>; outputHeld: Record<string, OutputHold> } | null {
  const next = { ...channels };
  const holds = { ...held };
  const outputHolds = { ...outputHeld };
  let changed = false;
  for (const key of new Set([...Object.keys(outputHeld), ...Object.keys(rules ?? {})])) {
    const channel = channels[key] ?? DEFAULT_CHANNEL;
    const stack = held[key] ?? [];
    const under = stack.length > 0 && baseName(channel.presetName) === stack[stack.length - 1].preset;
    const sound = under ? { ...channel, agent: undefined, ...stack[0].before } : channel;
    const name = rules?.[key];
    const preset = presetFor(name, find); // null too for a preset that is gone
    const hold = outputHeld[key];
    const inEffect = hold && baseName(sound.presetName) === hold.preset;
    if (preset && baseName(sound.presetName) === name) continue;
    const load = preset ? { presetName: name!, preset } : inEffect ? hold.before : null;
    if (hold) (delete outputHolds[key], (changed = true));
    if (!load) continue;
    library = keepUnsaved(library, sound, "before switching output");
    if (preset) outputHolds[key] = { preset: name!, before: inEffect ? hold.before : { presetName: sound.presetName, preset: sound.preset } };
    if (under) holds[key] = [{ ...stack[0], before: load }, ...stack.slice(1)];
    else next[key] = withSound(channel, load);
    changed = true;
  }
  return changed ? { channels: next, library, held: holds, outputHeld: outputHolds } : null;
}

/** An open app whose preset (or spatial format) was loaded into a channel, and what was there before it. */
export interface Hold<S = UndoStep["sound"]> {
  app: string;
  preset: string;
  before: S;
}

/**
 * What a channel plays after apps with a rule opened or closed on it. `stack` has the open ones in order, the last
 * one wins. Closing one brings back what was there before it, unless something else was picked meanwhile.
 * `rule` is what an app loads, null for an app without one.
 */
function settle<S>(held: Hold<S>[], here: string[], rule: (app: string) => { name: string; sound: S } | null, start: S, nameOf: (sound: S) => string, onLoad: (over: S, why: string) => void = () => {}) {
  const stack = [...held];
  let now = start;
  let changed = false;
  const load = (sound: S, why: string) => {
    onLoad(now, why);
    now = sound;
  };
  for (let i = stack.length - 1; i >= 0; i--) {
    const hold = stack[i];
    const above = stack[i + 1];
    const inEffect = nameOf(above ? above.before : now) === hold.preset;
    const isOpen = here.includes(hold.app);
    const wants = rule(hold.app);
    if (isOpen && wants?.name === hold.preset) continue;
    changed = true;
    if (isOpen && wants) {
      // Its rule names something else now.
      if (above && inEffect) stack[i + 1] = { ...above, before: wants.sound };
      else if (!above && nameOf(now) !== wants.name) load(wants.sound, "before app opened");
      stack[i] = { ...hold, preset: wants.name };
      continue;
    }
    // Closed, or moved to another channel. An app that only lost its rule leaves the sound as it is.
    if (!isOpen && inEffect && nameOf(hold.before) !== hold.preset) {
      if (above) stack[i + 1] = { ...above, before: hold.before };
      else load(hold.before, "before app closed");
    }
    stack.splice(i, 1);
  }
  for (const app of here) {
    const wants = rule(app);
    if (!wants || stack.some((h) => h.app === app)) continue;
    changed = true;
    stack.push({ app, preset: wants.name, before: now });
    if (nameOf(now) !== wants.name) load(wants.sound, "before app opened");
  }
  return { stack, now, changed };
}

/**
 * The channels after apps with a preset of their own opened or closed. `held` lists the open ones per channel
 * and is saved: a game that closes while FreeSeries is off still gives its channel back. Null: nothing changes.
 */
export function followApps(
  channels: Record<string, SavedChannel>,
  held: Record<string, Hold[]>,
  open: string[],
  rules: Record<string, string>,
  channelOf: (app: string) => string,
  find: Find,
  library: NamedPreset[],
): { channels: Record<string, SavedChannel>; held: Record<string, Hold[]>; library: NamedPreset[] } | null {
  const next = { ...channels };
  const holds: Record<string, Hold[]> = {};
  let changed = false;
  for (const key of new Set([...Object.keys(held), ...open.map(channelOf)])) {
    const channel = channels[key] ?? DEFAULT_CHANNEL;
    const sound: Hold["before"] = { presetName: channel.presetName, preset: channel.preset, ...(channel.agent && { agent: channel.agent }) };
    const rule = (app: string) => {
      const preset = presetFor(rules[app], find);
      return preset && { name: rules[app], sound: { presetName: rules[app], preset } };
    };
    const result = settle<Hold["before"]>(held[key] ?? [], open.filter((app) => channelOf(app) === key), rule, sound, (s) => baseName(s.presetName), (over, why) => (library = keepUnsaved(library, withSound(channel, over), why)));
    changed ||= result.changed;
    if (result.stack.length) holds[key] = result.stack;
    if (result.now !== sound) next[key] = withSound(channel, result.now);
  }
  return changed ? { channels: next, held: holds, library } : null;
}

/** The same for spatial sound, where a channel has a format instead of a preset. A channel whose format isn't known yet waits. */
export function followSpatial(
  formats: Record<string, string>,
  held: Record<string, Hold<string>[]>,
  open: string[],
  rules: Record<string, string>,
  channelOf: (app: string) => string,
): { formats: Record<string, string>; held: Record<string, Hold<string>[]> } | null {
  const next: Record<string, string> = {};
  const holds = { ...held };
  let changed = false;
  for (const key of new Set([...Object.keys(held), ...open.map(channelOf)])) {
    if (formats[key] === undefined) continue;
    const result = settle(held[key] ?? [], open.filter((app) => channelOf(app) === key), (app) => (rules[app] ? { name: rules[app], sound: rules[app] } : null), formats[key], (format) => format);
    changed ||= result.changed;
    if (result.stack.length) holds[key] = result.stack;
    else delete holds[key];
    if (result.now !== formats[key]) next[key] = result.now;
  }
  return changed ? { formats: next, held: holds } : null;
}

/**
 * Which apps count as open, with how often each was missed: listed now, or missing from the last look only.
 * A game drops its audio for a moment when the device changes, and that isn't closing it.
 */
export function openNow(seen: Record<string, number>, listed: string[]): Record<string, number> {
  const missed = Object.entries(seen).flatMap(([app, times]) => (times < 1 && !listed.includes(app) ? [[app, times + 1] as const] : []));
  return Object.fromEntries([...missed, ...listed.map((app) => [app, 0] as const)]);
}

/** Mic settings from older versions. 0.3.x had a switch for the noise, and until 2026-12-19 there was one mic, not a list. */
export function migrateMic(raw: Record<string, any>): Partial<SavedMic> {
  const { suppress, device, deviceName, ...mic } = raw;
  if (suppress !== undefined) mic.strength = suppress ? 1 : 0;
  if (mic.list) return mic;
  if (isBroadcast(deviceName) && mic.strength === 0) mic.strength = 1; // set by us for that mic, not by the person
  return { ...mic, list: device ? [{ id: device, name: deviceName ?? "" }] : [] };
}

/** Stored settings of any version, brought up to date. Throws on something that isn't settings. */
export function readSettings(stored: Record<string, any>): Saved {
  const raw = migrate(stored);
  const mic = { ...EMPTY.mic, ...migrateMic(raw.mic ?? {}) };
  let all: Saved = { ...EMPTY, ...raw, ...(raw.shortcuts && { shortcuts: withMic(raw.shortcuts) }), mic, channels: nameCustomFlat(raw.channels ?? {}) };
  // A new built-in preset can take the name of one of theirs: theirs gets a free one, and what loads it follows.
  const own = ownNames(all.library);
  all.library.forEach((n, i) => own[i].name !== n.name && (all = { ...all, ...renamePreset(all, n.name, own[i].name) }));
  return { ...all, library: own };
}

export function localSettings(key = "freeseries", storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = localStorage): SettingsStore {
  const [unreadable, seen] = [`${key}.unreadable`, `${key}.unreadable.seen`];
  let written: string;
  const saves = spaced<Saved>(SAVE_MS, (saved, late) => {
    if (late && storage.getItem(key) !== written) return; // replaced or cleared since: that stands
    storage.setItem(key, (written = JSON.stringify(saved)));
  });
  return {
    load() {
      const text = storage.getItem(key);
      try {
        return readSettings(JSON.parse(text ?? "{}"));
      } catch {
        // Start fresh rather than block the app, but the next save would be the end of what was there.
        if (text) storage.setItem(unreadable, text);
        return EMPTY;
      }
    },
    save: saves.now,
    saveSoon: saves.soon,
    flush: saves.flush,
    unreadable: () => storage.getItem(unreadable),
    dismissUnreadable() {
      storage.setItem(seen, storage.getItem(unreadable) ?? "");
      storage.removeItem(unreadable);
    },
  };
}
