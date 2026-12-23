import type { Preset } from "./api";
import { BUILTIN } from "./builtin.ts";
import { isBroadcast, sameDevice } from "./devices.ts";
import type { ExtraChannel } from "./devices.ts";
import type { EarPoint } from "./eartest.ts";
import { DEFAULT_SCREEN } from "./screen.ts";
import type { ScreenSettings } from "./screen.ts";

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
  eq: Preset;
  /** Play the voice back on the output in use. */
  monitor: boolean;
}

/** A channel: its mixer settings and its sound, the curve the editor edits. Volume is the slider position, 0 to 1. */
export interface SavedChannel {
  volume: number;
  muted: boolean;
  presetName: string;
  preset: Preset;
  /** An agent set this curve and nobody has saved it. */
  agent?: true;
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
  /** An output the user picked to play on now, ahead of the order, until they hand it back. */
  chosen: string | null;
  /** Global keyboard shortcuts for bypass and switching the sound preset. */
  hotkeys: boolean;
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
  /** Which channel an app belongs on, by app name. Apps on the main channel aren't listed: that is where everything plays anyway. */
  assignments: Record<string, string>;
  /** A preset per app name, loaded into the app's channel while the app is open. */
  appPresets: Record<string, string>;
  /** The apps whose preset is loaded right now, per channel, and what to go back to when they close. */
  held: Record<string, Hold[]>;
  /** The headset's ChatMix dial sets the balance. */
  dial: boolean;
  /** Show the balance on the headset's display while the dial turns. */
  display: boolean;
  /** What the headset's display shows the rest of the time, and how it is kept from burning in. */
  screen: ScreenSettings;
  /** The user's choices for a headset's settings, by "model:key". Headsets don't report them, so they are sent again whenever the headset appears. */
  headsetSettings: Record<string, number>;
  /** Let an AI agent in through the local MCP endpoint. The token is made the first time this is switched on. */
  agent: boolean;
  agentToken: string;
  mic: SavedMic;
}

export interface SettingsStore {
  load(): Saved;
  save(saved: Saved): void;
}

const EMPTY: Saved = { source: null, outputs: [], removed: [], running: false, autoSwitch: true, chosen: null, hotkeys: true, channels: {}, balance: 0, balanceWith: "chat", bypass: false, loud: false, library: [], assignments: {}, appPresets: {}, held: {}, dial: true, display: true, screen: DEFAULT_SCREEN, headsetSettings: {}, agent: false, agentToken: "", mic: { list: [], chosen: null, autoSwitch: true, on: false, strength: 1, volumeDb: 0, eq: FLAT, monitor: false } };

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

/** `name`, or "name 2", "name 3" when it is taken. */
export function freeName(library: NamedPreset[], name: string): string {
  let free = name;
  for (let i = 2; reservedName(free) || library.some((n) => n.name === free); i++) free = `${name.replace(/ \(edited\)$/, "")} ${i}`;
  return free;
}

/** A sound to go back to. */
export type UndoStep = { sound: Pick<SavedChannel, "presetName" | "preset" | "agent">; at: number; load: boolean };
const GESTURE_MS = 700;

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

const baseName = (presetName: string) => presetName.replace(/ \(edited\)$/, "");
type Find = (name: string) => Preset | null;
const presetFor = (name: string | undefined, find: Find) => (name === "Flat" ? FLAT : name === undefined ? null : find(name));

/**
 * The channels after an output with rules starts playing, and the library with the unsaved curves
 * that had to be kept first. Null: nothing changes. A channel already on the rule's preset, edited or not,
 * is left alone, and a rule naming a preset that is gone is skipped. While an app's preset is on a channel
 * it stays, and the output's becomes the sound to go back to.
 */
export function followOutput(channels: Record<string, SavedChannel>, rules: Record<string, string> | undefined, find: Find, library: NamedPreset[], held: Record<string, Hold[]> = {}): { channels: Record<string, SavedChannel>; library: NamedPreset[]; held: Record<string, Hold[]> } | null {
  const next = { ...channels };
  const holds = { ...held };
  let changed = false;
  for (const [key, name] of Object.entries(rules ?? {})) {
    const channel = channels[key] ?? DEFAULT_CHANNEL;
    const stack = held[key] ?? [];
    const under = stack.length > 0 && baseName(channel.presetName) === stack[stack.length - 1].preset;
    const sound = under ? { ...channel, agent: undefined, ...stack[0].before } : channel;
    const preset = presetFor(name, find);
    if (!preset || baseName(sound.presetName) === name) continue;
    library = keepUnsaved(library, sound, "before switching output");
    if (under) holds[key] = [{ ...stack[0], before: { presetName: name, preset } }, ...stack.slice(1)];
    else next[key] = { volume: channel.volume, muted: channel.muted, presetName: name, preset };
    changed = true;
  }
  return changed ? { channels: next, library, held: holds } : null;
}

/** An open app whose preset was loaded into a channel, and the sound that was there before it. */
export interface Hold {
  app: string;
  preset: string;
  before: UndoStep["sound"];
}

/**
 * The channels after apps with a preset of their own opened or closed. Opening one loads its preset, closing it
 * brings back the sound from before, unless something else was picked meanwhile. With several open on a channel
 * the one opened last wins. `held` lists them per channel in that order, and is saved: a game that closes while
 * FreeSeries is off still gives its channel back. Null: nothing changes.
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
    let channel = channels[key] ?? DEFAULT_CHANNEL;
    const load = (sound: Hold["before"], why: string) => {
      library = keepUnsaved(library, channel, why);
      channel = { volume: channel.volume, muted: channel.muted, ...sound };
    };
    const here = open.filter((app) => channelOf(app) === key);
    const stack = [...(held[key] ?? [])];
    for (let i = stack.length - 1; i >= 0; i--) {
      const hold = stack[i];
      const above = stack[i + 1];
      const now = above ? above.before : channel;
      const inEffect = baseName(now.presetName) === hold.preset;
      const preset = presetFor(rules[hold.app], find);
      const isOpen = here.includes(hold.app);
      if (isOpen && preset && rules[hold.app] === hold.preset) continue;
      changed = true;
      if (isOpen && preset) {
        // Its rule names another preset now.
        const sound = { presetName: rules[hold.app], preset };
        if (above && inEffect) stack[i + 1] = { ...above, before: sound };
        else if (!above && baseName(channel.presetName) !== sound.presetName) load(sound, "before app opened");
        stack[i] = { ...hold, preset: sound.presetName };
        continue;
      }
      // Closed, or moved to another channel. An app that only lost its rule leaves the sound as it is.
      if (!isOpen && inEffect && baseName(hold.before.presetName) !== hold.preset) {
        if (above) stack[i + 1] = { ...above, before: hold.before };
        else load(hold.before, "before app closed");
      }
      stack.splice(i, 1);
    }
    for (const app of here) {
      const preset = presetFor(rules[app], find);
      if (!preset || stack.some((h) => h.app === app)) continue;
      changed = true;
      stack.push({ app, preset: rules[app], before: { presetName: channel.presetName, preset: channel.preset, agent: channel.agent } });
      if (baseName(channel.presetName) !== rules[app]) load({ presetName: rules[app], preset }, "before app opened");
    }
    if (stack.length) holds[key] = stack;
    if (channel !== (channels[key] ?? DEFAULT_CHANNEL)) next[key] = channel;
  }
  return changed ? { channels: next, held: holds, library } : null;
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

export function localSettings(key = "freeseries"): SettingsStore {
  return {
    load() {
      try {
        const raw = migrate(JSON.parse(localStorage.getItem(key) ?? "{}"));
        const mic = { ...EMPTY.mic, ...migrateMic(raw.mic ?? {}) };
        return { ...EMPTY, ...raw, mic, channels: nameCustomFlat(raw.channels ?? {}), library: ownNames(raw.library ?? []) };
      } catch {
        return EMPTY; // unreadable settings start fresh rather than block the app
      }
    },
    save: (saved) => localStorage.setItem(key, JSON.stringify(saved)),
  };
}
