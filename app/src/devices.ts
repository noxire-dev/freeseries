import type { Device, MicSnapshot } from "./api";
import { SYSTEM } from "./platform/index.ts";

// freeseries only works through a virtual device apps can play into: the FxSound driver it
// installs. Found by name so nobody has to pick it. A Mac has no driver: "FreeSeries (App Audio)" and the like stand for the
// taps on what apps play, and are listed once macOS allows those.
const VIRTUAL = /fxsound|app audio/i;

/** Something apps play into, not something you can listen on. */
export const isVirtualDevice = (device: Device): boolean => VIRTUAL.test(device.name);

/** An end of VB-CABLE, the virtual microphone, under VB-Audio's name ("CABLE Input") or ours ("FreeSeries Mic"). On a Mac it is one device, BlackHole or VB-Cable. */
export const isCable = (device: Device): boolean => /vb-audio virtual cable|^blackhole\b|^vb-cable\b/i.test(device.name);

/** The end the cleaned-up mic goes into (Mic page). Not an output to listen on, not a channel. Its 16-channel twin is hidden by setup; BlackHole 16ch is a cable like the others. */
export const isCableInput = (device: Device): boolean => isCable(device) && (/^blackhole/i.test(device.name) || !/16ch/i.test(device.name));

/** Still under VB-Audio's names: setup hasn't named the cable yet. */
export const isCableUnnamed = (device: Device): boolean => /^cable /i.test(device.name);

// With more than one instance of the driver installed (channels), the main one is the endpoint
// setup named plain "freeseries"; "freeseries Media" and the like are not what apps play into by default.
const MAIN = /^freeseries \(/i;

/** `known`: device id by channel, from when the names were right. One without our name that we don't know is FxSound's own. */
export const findVirtualDevice = (devices: Device[], known: Record<string, string> = {}): Device | undefined =>
  devices.find((d) => MAIN.test(d.name)) ?? devices.find((d) => VIRTUAL.test(d.name) && d.id === known.main);

/** The device FxSound, the app, plays through: the same driver as ours, without our name. */
export const isFxSounds = (device: Device, known: Record<string, string>): boolean =>
  VIRTUAL.test(device.name) && !/^freeseries\b/i.test(device.name) && !Object.values(known).includes(device.id);

/**
 * "Headphones (8- Arctis Nova Pro Wireless)" -> "Arctis Nova Pro Wireless": the bracketed part tells devices apart.
 * Except over HDMI and DisplayPort, where it is the graphics driver and the part before it is the monitor.
 */
export const shortName = (name: string): string => {
  if (!SYSTEM.bracketedNames) return name;
  const [, before, inside] = name.match(/^(.*?) ?\((?:\d+- )?(.+)\)$/) ?? [];
  return !inside ? name : before && /high definition audio|display audio/i.test(inside) ? before : inside;
};

/** NVIDIA Broadcast has already removed the noise: RNNoise on top only adds its own artefacts. */
export const isBroadcast = (name: string | undefined): boolean => !!name?.includes("NVIDIA Broadcast");

/** Listed, and not part of the headset that is switched off (`away`): Windows lists that one all the same. */
export const isThere = (id: string, listed: Device[], away: string | null): boolean => listed.some((d) => d.id === id && !(away && d.name.includes(away)));

/** How a device list stands. `known`: there has been one. `late`: the last question has no answer, or none yet after a while. */
export interface ListState { known: boolean; late: boolean }

/**
 * Reads a device list, one question at a time: asked again meanwhile, it looks once more after that. A list that fails, or
 * takes longer than `patience`, shows as null and is no news about any device. Neither is one without a device that is always
 * there, as Windows leaves out what it can't open right then: `expected` says by id for how many ms such a list isn't believed.
 * Resolves to whether there is a list.
 */
export function deviceReader(ask: () => Promise<Device[]>, show: (found: Device[] | null) => void, expected: (found: Device[]) => Record<string, number> = () => ({}), { patience = 2000 } = {}): () => Promise<boolean> {
  let asking: Promise<boolean> | null = null;
  let next: Promise<boolean> | null = null;
  let missing = "";
  let since = 0;
  const look = async () => {
    const slow = setTimeout(() => show(null), patience);
    const found = await ask().catch(() => null);
    clearTimeout(slow);
    asking = null;
    const gone = found ? Object.entries(expected(found)).filter(([id]) => !found.some((d) => d.id === id)) : [];
    const without = found ? gone.map(([id]) => id).join("|") : missing;
    if (without !== missing) [missing, since] = [without, performance.now()];
    const doubted = performance.now() - since;
    const doubt = Math.max(0, ...gone.map(([, ms]) => ms));
    if (doubted < doubt) {
      if (doubted > patience) show(null);
      setTimeout(read, Math.min(600, doubt * 1.2));
      return false;
    }
    show(found);
    return found !== null;
  };
  const read = (): Promise<boolean> => (asking ? (next ??= asking.then(() => ((next = null), read()))) : (asking = look()));
  return read;
}

/**
 * The microphone to use: the pinned one, then the list in order, the first that is there. `away`: the
 * model of a headset that is switched off, whose mic Windows lists all the same. With none there it is
 * the preferred one, which the mic path keeps trying and reports on. `refused`: listed, but Windows won't open them.
 */
export function pickMic(mic: { list: { id: string; name: string }[]; chosen: string | null; autoSwitch: boolean }, listed: Device[], away: string | null, refused: string[] = []): string | null {
  const ordered = [...mic.list.filter((m) => m.id === mic.chosen), ...mic.list.filter((m) => m.id !== mic.chosen)];
  const here = (id: string) => !refused.includes(id) && isThere(id, listed, away);
  return ((mic.autoSwitch && ordered.find((m) => here(m.id))) || ordered[0])?.id ?? null;
}

/** Why the mic path fails, in the width of the sidebar and in a sentence for the page. */
export function micProblem(why: NonNullable<MicSnapshot["why"]>, name: string): { short: string; long: string } {
  if (why === "cable") return SYSTEM.cableFails;
  if (why === "missing") return { short: "Not plugged in", long: `Mic failed: ${name} isn't plugged in. It goes live again when it is back.` };
  if (why === "off") return { short: "Headset is off", long: `${name} is switched off. It goes live when you switch it on.` };
  // The privacy switch is for all desktop apps, so another microphone wouldn't open either.
  if (why === "blocked") return SYSTEM.micBlocked;
  return { short: "No sound from it", long: `Mic failed: no sound comes from ${name}. Replug it, or switch it off and on.` };
}

export interface VirtualChannel {
  /** Stable key settings are stored under: "main", "media", "chat". */
  key: string;
  /** What the user calls it. The main device is where games go. */
  label: string;
  device: Device;
}

/** The channels a user can add, in the order they are shown. Either can come first. */
export type ExtraChannel = "media" | "chat";
export const EXTRA_CHANNELS: { key: ExtraChannel; label: string }[] = [{ key: "media", label: "Media" }, { key: "chat", label: "Chat" }];

/** The channel on the other side of the balance from Game: the one the user chose, or the only one there is. */
export const balanceChannel = (channels: VirtualChannel[], wanted: ExtraChannel): VirtualChannel | undefined =>
  channels.find((c) => c.key === wanted) ?? channels[1];

/** How much the balance takes off a channel's fader, 0 to -1. It only ever turns one side down, and none while there is no `other` side. */
export const balancePull = (key: string, other: string | undefined, balance: number): number =>
  other === undefined ? 0 : key === other ? Math.min(0, balance) : key === "main" ? Math.min(0, -balance) : 0;

/** Windows plays into something that isn't ours, so nothing done here is heard. Not known (yet) is no. */
export const playsPast = (windowsDefault: string | null | undefined, ours: string[]): boolean => !!windowsDefault && ours.length > 0 && !ours.includes(windowsDefault);

/**
 * The channel an app is on, the first one if it isn't on another. Playing: where Windows has it pinned. Otherwise nothing
 * is pinned (Stop hands every app back), and it is the one it goes to at Start (`remembered`, a channel's key).
 */
export function channelOfApp<C extends { key: string; deviceId: string }>(name: string, apps: { name: string; device: string | null }[], channels: C[], remembered: string | undefined, playing: boolean): C {
  const pinned = apps.find((a) => a.name === name && a.device)?.device;
  return channels.find((c) => (playing ? c.deviceId === pinned : c.key === remembered)) ?? channels[0];
}

/** The channels that exist on this PC: one per freeseries virtual device, Game, Media, Chat, then any other. */
export function virtualChannels(devices: Device[], known: Record<string, string> = {}): VirtualChannel[] {
  const rank = (key: string) => ["media", "chat"].indexOf(key) >>> 0; // unknown ones last
  const main = findVirtualDevice(devices, known);
  if (!main) return [];
  const extras = devices
    .filter((d) => d.id !== main.id && isVirtualDevice(d) && !isFxSounds(d, known))
    .map((device) => {
      const label = device.name.match(/^freeseries (\w+) \(/i)?.[1];
      return { key: label?.toLowerCase() ?? device.id, label: label ?? shortName(device.name), device };
    })
    .sort((a, b) => rank(a.key) - rank(b.key)); // Windows lists them in no useful order
  return [{ key: "main", label: extras.length ? "Game" : "Everything", device: main }, ...extras];
}

/**
 * A saved output whose id Windows no longer lists, while a device of the same name is listed and
 * not saved yet, is that device under a new id: an HDMI or DisplayPort monitor gets a fresh endpoint
 * every time the GPU re-detects it. Returns the same array when nothing moved.
 */
/** The same device under Windows' re-detection counter: "Microphone (7- Arctis ...)" and "Microphone (8- Arctis ...)". */
export const sameDevice = (a: string, b: string): boolean => a.replace(/\(\d+- /, "(") === b.replace(/\(\d+- /, "(");

export function adoptRenamed<T extends { id: string; name: string }>(outputs: T[], devices: Device[]): T[] {
  const saved = new Set(outputs.map((o) => o.id));
  let moved = false;
  const next = outputs.map((o) => {
    if (saved.has(o.id) && devices.some((d) => d.id === o.id)) return o;
    const same = devices.find((d) => sameDevice(d.name, o.name) && !saved.has(d.id) && !isVirtualDevice(d));
    if (!same) return o;
    moved = true;
    saved.add(same.id);
    return { ...o, id: same.id, name: same.name };
  });
  return moved ? next : outputs;
}

/** The channel a virtual device is named for. Null: its name is gone, or it never was one of ours. */
const namedFor = (d: Device): string | null => (!isVirtualDevice(d) ? null : MAIN.test(d.name) ? "main" : (d.name.match(/^freeseries (media|chat) \(/i)?.[1].toLowerCase() ?? null));

/** `known` (device id by channel) with what the names say now. The same object when that is nothing new. */
export function rememberNames(known: Record<string, string>, devices: Device[]): Record<string, string> {
  const named = devices.flatMap((d) => (namedFor(d) ? [[namedFor(d)!, d.id]] : []));
  return named.some(([key, id]) => known[key] !== id) ? { ...known, ...Object.fromEntries(named) } : known;
}

/** Windows (an update, a driver repair) gave one of our devices its factory name back: which ones, by id. */
export const lostNames = (known: Record<string, string>, devices: Device[]): string[] =>
  devices.filter((d) => isVirtualDevice(d) && !namedFor(d) && Object.values(known).includes(d.id)).map((d) => d.id);

/** After so many rounds of putting an app on its channel, one every 5 s, Windows isn't going to. A new process can take one or two. */
export const REFUSED_AFTER = 3;

/** How many rounds in a row each app has been found off its channel. One that is where it belongs, or closed, starts over. */
export const stillOff = (before: Record<string, number>, off: string[]): Record<string, number> =>
  Object.fromEntries([...new Set(off)].map((name) => [name, Math.min((before[name] ?? 0) + 1, REFUSED_AFTER)]));

/**
 * The channel an app plays into although it sits in another one (`own`): it picked that device in its
 * own settings, which beats the pin. Only our channels count, because a recorder listening to real
 * speakers looks the same to Windows as an app playing into them.
 */
export function straysInto<C extends { deviceId: string }>(name: string, apps: { name: string; playing: string[] }[], channels: C[], own: C): C | undefined {
  const on = new Set(apps.filter((a) => a.name === name).flatMap((a) => a.playing));
  return on.has(own.deviceId) ? undefined : channels.find((c) => on.has(c.deviceId));
}

/**
 * Whether to warn about a headset's charge now: once at 20 % and once more at 10 %, until it has been charged. `told` is
 * the last level warned about. Switched off it reports nothing, and that changes nothing.
 */
export function batteryLow(charge: number | null, told: number | null): { told: number | null; warn: boolean } {
  if (charge === null) return { told, warn: false };
  if (charge > 0.25) return { told: null, warn: false };
  const level = [0.1, 0.2].find((l) => charge <= l) ?? null;
  const warn = level !== null && (told === null || level < told);
  return { told: warn ? level : told, warn };
}
