// The tray icon's right-click menu: the same switches as the pages, for when the window is away.

/** One entry. `items` makes a submenu, `checked` a check item, a label of "-" a separator. */
export interface TrayItem {
  id: string;
  label: string;
  checked?: boolean;
  items?: TrayItem[];
}

export interface TrayState {
  /** There are channels beside Game, so its name says something. */
  channels: boolean;
  outputs: { id: string; name: string }[];
  /** The output in use, or the one that would be. */
  listening?: string;
  sounds: string[];
  /** The main channel's preset, "(edited)" and all. */
  sound: string;
  /** The main channel's spatial sound, and what it can be. Null: not known. */
  spatial?: { format: string; choices: { id: string; name: string }[] } | null;
  bypass: boolean;
  running: boolean;
  /** The mics to choose from, in order, and the one in use. */
  mics: { id: string; name: string }[];
  micInUse?: string | null;
  /** null when there is no cable or no microphone picked: nothing to switch on. */
  micOn: boolean | null;
  /** A newer version of the app. */
  update?: string | null;
}

/** The items between Open and Quit. A click comes back as the id; `trayPick` reads it. */
export function trayMenu(s: TrayState): TrayItem[] {
  const items: TrayItem[] = [];
  if (s.outputs.length) items.push({ id: "outputs", label: "Play on", items: s.outputs.map((o) => ({ id: `output:${o.id}`, label: o.name, checked: o.id === s.listening })) });
  if (s.sounds.length) items.push({ id: "sounds", label: s.channels ? "Game preset" : "Preset", items: s.sounds.map((n) => ({ id: `sound:${n}`, label: n, checked: n === s.sound.replace(/ \(edited\)$/, "") })) });
  if (s.spatial) items.push({ id: "spatials", label: s.channels ? "Game spatial sound" : "Spatial sound", items: s.spatial.choices.map((c) => ({ id: `spatial:${c.id}`, label: c.name, checked: c.id === s.spatial!.format })) });
  items.push({ id: "bypass", label: "EQ on", checked: !s.bypass });
  if (s.micOn !== null && s.mics.length > 1) items.push({ id: "mics", label: "Talk into", items: s.mics.map((m) => ({ id: `usemic:${m.id}`, label: m.name, checked: m.id === s.micInUse })) });
  if (s.micOn !== null) items.push({ id: "mic", label: "Mic on", checked: s.micOn });
  if (s.outputs.length || s.running) items.push({ id: "running", label: "Audio processing", checked: s.running }); // nothing to play on, nothing to start
  if (s.update) items.push({ id: "update", label: `Update to ${s.update}…` });
  return items;
}

/** What the panel over the tray icon shows. Its clicks come back as the same ids, plus the two below. */
export interface FlyoutState {
  running: boolean;
  outputs: { id: string; name: string; active: boolean; /** 0 to 1, for a headset that reports it. */ battery: number | null; /** Switched off or unplugged. */ away: boolean; /** Why nothing plays there, in two words. */ problem: string | null }[];
  channels: { key: string; label: string; color: string; /** The slider, 0 to 1. */ volume: number; muted: boolean }[];
  eqOn: boolean;
  mics: { id: string; name: string; active: boolean; /** Why it isn't heard, in a few words. */ problem: string | null }[];
  /** Null: there is no virtual microphone to switch on. */
  micOn: boolean | null;
}

export const volumeId = (channel: string, volume: number) => `volume:${volume}:${channel}`;
export const muteId = (channel: string) => `mute:${channel}`;

/** The value of a `volumeId`. Null: it isn't a volume. */
export function pickedVolume(value: string): { channel: string; volume: number } | null {
  const [volume, channel] = trayPick(value);
  return channel && Number(volume) >= 0 && Number(volume) <= 1 ? { channel, volume: Number(volume) } : null;
}

/** "output:wasapi:{...}" is kind "output", value "wasapi:{...}": only the first colon splits. */
export function trayPick(id: string): [kind: string, value: string] {
  const at = id.indexOf(":");
  return at < 0 ? [id, ""] : [id.slice(0, at), id.slice(at + 1)];
}
