import type { SonarRow } from "./sonar";
import type { UpdateApi } from "./updates";
import type { ExtraChannel } from "./devices";
import type { FlyoutState, TrayItem } from "./tray";
import type { HotkeyAction } from "./shortcuts";
import { OFF } from "./spatial";
import type { Spatial } from "./spatial";
import { MAC } from "./platform/index";
import { THIRDS } from "./voicetune";
export type { TrayItem } from "./tray";
// Everything the UI needs from outside the webview goes through these interfaces. The Tauri
// implementations are built in main.tsx; a browser preview (plain `npm run dev`) gets the mocks.

export type Kind = "peak" | "lowShelf" | "highShelf" | "highPass";
export interface Band { kind: Kind; fc: number; gainDb: number; q: number }
export interface Preset { preampDb: number; bands: Band[] }
/** `spatial`: spatial sound (Atmos, DTS, Sonic) is switched on for it in Windows. */
export interface Device { id: string; name: string; channels: number; sampleRate: number; spatial?: boolean }
/** The virtual device apps play into, and the real outputs in order of preference, each with its own EQ. */
export interface Plan {
  /** One per virtual device apps play into, each with its own volume (0 to 1, linear) and EQ. Mixed together. */
  channels: { id: string; from: string; volume: number; preset: Preset; /** 0 (off) to 1. */ evenOut: number; /** 0 (off) to 1. Only at 48 kHz. */ noiseRemoval: number }[];
  outputs: { id: string; preset: Preset }[];
  /** Take the output for FreeSeries alone where that is possible. */
  direct: boolean;
}
/** A preset from an Equalizer APO file, and the filters in it that we have no band for, by their code ("HP", "NO"). */
export interface Import { preset: Preset; skipped: string[] }
export type Status = { state: "stopped" } | { state: "running"; output: string } | { state: "reconnecting"; error: string };
export interface Snapshot {
  status: Status;
  bypass: boolean;
  /** Outputs that should be playing and that Windows won't open, or that stop as soon as they do, by id. */
  refused: Record<string, { name: string; error: string }>;
  /** Why the output is shared with other apps although the plan wants it alone. Null: it isn't, or nobody asked. */
  notDirect: string | null;
}

/** A polled value comes back from the backend as a fresh object every call, so React would
 *  re-render for a value that never changed. Use with the updating form of a setter:
 *  `setStatus(unchanged(s.status))` keeps the old object when the new one says the same. */
export const unchanged =
  <T,>(next: T) =>
  (old: T): T =>
    JSON.stringify(old) === JSON.stringify(next) ? old : next;

export interface EngineApi {
  listOutputs(): Promise<Device[]>;
  /** Calls `onChange` when Windows says that an output or a microphone came or went, once it has stopped saying so. Resolves to the unsubscribe function. */
  onDevices(onChange: () => void): Promise<() => void>;
  snapshot(): Promise<Snapshot>;
  /** `null` stops audio. The engine plays on the first output that is switched on and moves by itself. */
  setPlan(plan: Plan | null): Promise<void>;
  /** Live EQ edit for the output that is playing. */
  setPreset(preset: Preset): Promise<void>;
  setBypass(bypass: boolean): Promise<void>;
  /** Presets play without their headroom cut; a limiter keeps the peaks in. */
  setLoud(loud: boolean): Promise<void>;
  /** Turns the analyser tap on or off. It only costs anything while it's on. */
  setAnalysing(on: boolean): Promise<void>;
  /** dBFS per log-spaced band from 20 Hz to 20 kHz of what is playing, or null while the analyser is off. */
  spectrum(bands: number): Promise<number[] | null>;
  /** The same for one channel, before its own EQ or after it. Null while the analyser is off or the channel isn't playing through FreeSeries. */
  channelSpectrum(channel: string, afterEq: boolean, bands: number): Promise<number[] | null>;
  /** Plays the ear test's signal in place of everything else; null puts the audio back. Levels are RMS dBFS. */
  setProbe(tone: { hz: number; db: number; referenceDb: number } | null): Promise<void>;
  /** Peak level per channel key, and "out" for the mix, since the last call. Linear: 1 is full scale. */
  levels(): Promise<Record<string, number>>;
  parsePreset(text: string): Promise<Import>;
}

export interface WindowApi {
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  /** Brings the window back from the tray. */
  show(): void;
}

/** To be installed, a restart to finish its installation, or a repair: installed, and not listed all the same. */
export type CableNeeds = "missing" | "restart" | "hidden";

export interface SetupApi {
  /**
   * Installs the virtual audio device. Windows asks for permission first; rejects with a readable reason. `cable`: the virtual
   * microphone along with it. One that fails rejects nothing: a line starts with "cable problem: ".
   */
  installDevice(cable: boolean): Promise<string[]>;
  /** Installs the virtual microphone alone, or repairs one that is installed and doesn't work. Windows asks for permission. */
  installCable(): Promise<string[]>;
  /** What a virtual microphone that isn't listed needs. */
  cableState(): Promise<CableNeeds>;
  /** Restarts the computer. Programs with unsaved work can hold it up. */
  restart(): Promise<void>;
  /** Names the devices of the channels. No prompt. `known`: the id each channel's device had when the names were right; once there are any, only those are named. */
  nameDevice(known: Record<string, string>): Promise<string[]>;
  /** Installs the virtual device for that channel. Windows asks for permission. */
  addChannelDevice(channel: ExtraChannel): Promise<string[]>;
  /** Takes that device off the PC again. Windows asks for permission. */
  removeChannelDevice(channel: ExtraChannel): Promise<string[]>;
  /** Windows plays into the FreeSeries device from now on. */
  makeDefault(): Promise<void>;
  openSoundSettings(): Promise<void>;
  /** Id of the output Windows plays to by default. */
  defaultOutput(): Promise<string | null>;
}

export interface About { version: string; commit: string; dev: boolean }

export interface InfoApi {
  about(): Promise<About>;
  /** Seconds since the keyboard or mouse was last touched. */
  idleSeconds(): Promise<number>;
  /** A notification from the system, seen without the window. */
  notify(text: string): Promise<void>;
}

/** What a headset says about itself beyond audio. Fields it can't report stay null. */
export interface HeadsetState {
  model: string | null;
  online: boolean | null;
  /** 0 to 1. */
  battery: number | null;
  micMuted: boolean | null;
  /** The headset's own volume knob, 0 to 1. Null until it has been turned. */
  volume: number | null;
  /** Game and chat side of a ChatMix dial, each 0 to 1: both full in the middle. */
  dial: [number, number] | null;
  /** Counts what the device said by itself that we can't read: someone is doing something at it that we don't follow. */
  activity: number;
  /** The headset that is switched off, also while its base station says nothing: that is no news about the headset. */
  away: string | null;
}

/** What a headset model can do. The Settings page builds that headset's section from this. */
export interface HeadsetFeatures {
  model: string;
  dial: boolean;
  /** `names`: what the values are called, from `min` up. Empty: a plain level. */
  settings: { key: string; label: string; min: number; max: number; names: string[] }[];
  /** Width and height of a 1-bit display we may draw on. */
  display: [number, number] | null;
}

export interface HeadsetApi {
  state(): Promise<HeadsetState>;
  /** Null: no headset we know is plugged in. */
  features(): Promise<HeadsetFeatures | null>;
  set(key: string, value: number): Promise<void>;
  /** One bit per pixel, row by row, most significant bit first. */
  draw(bits: Uint8Array): Promise<void>;
  /** Gives the display back to the headset's own UI. */
  releaseDisplay(): Promise<void>;
  /** Have the dial report its position to us instead of the hardware using it by itself. */
  setDial(enabled: boolean): Promise<void>;
  subscribe(onChange: (state: HeadsetState) => void): Promise<() => void>;
}

/** The way in for an AI agent: a local MCP endpoint whose messages are answered by the UI (`agent.ts`). */
export interface AgentApi {
  /** Opens or closes the endpoint. Resolves to its URL while open. Rejects when the port is taken. */
  setEnabled(enabled: boolean, token: string): Promise<string | null>;
  /** `answer` gets every JSON-RPC message and resolves to the response, or null for a notification. */
  subscribe(answer: (message: string) => Promise<string | null>): Promise<() => void>;
}

export type { HotkeyAction } from "./shortcuts";

export interface HotkeyApi {
  /** Holds exactly these from now on, none for an empty object. Resolves to the actions whose keys another program already owns. */
  set(wanted: Partial<Record<HotkeyAction, string>>): Promise<HotkeyAction[]>;
  /** Calls `onAction` when a shortcut is pressed, in any app. Resolves to the unsubscribe function. */
  subscribe(onAction: (action: HotkeyAction) => void): Promise<() => void>;
}

/** The tray icon's right-click menu. The UI owns it: see `tray.ts` for what goes in. */
export interface TrayApi {
  /** Replaces the items between Open and Quit. */
  setMenu(items: TrayItem[]): Promise<void>;
  /** Calls `onPick` with the id of the item clicked. Resolves to the unsubscribe function. */
  subscribe(onPick: (id: string) => void): Promise<() => void>;
  /** What a left click on the icon shows. Null: nothing yet, so the click opens the app. */
  setFlyout(state: FlyoutState | null): Promise<void>;
}

/** The other end of `setFlyout`: what the panel over the tray icon needs. */
export interface FlyoutApi {
  state(): Promise<FlyoutState | null>;
  subscribe(onState: (state: FlyoutState | null) => void): Promise<() => void>;
  /** A click, as an id the tray menu could have sent. */
  pick(id: string): Promise<void>;
  /** The page is this high now. The first call puts it on the screen. */
  fit(height: number): Promise<void>;
  hide(): Promise<void>;
  openApp(): Promise<void>;
}

/** Files for the person, in their Downloads folder. */
export interface FilesApi {
  /** Never replaces a file. Resolves to where it went. */
  save(name: string, text: string): Promise<string>;
  /** Opens the folder with that file selected. */
  show(path: string): Promise<void>;
}

/** An app with an audio session. `device` is where it is pinned; null means it follows the Windows default. */
/** Raw pixels of an app icon: `width * height * 4` RGBA bytes. */
export interface Icon { width: number; height: number; rgba: number[] }

/** `device` is where the app is pinned, `playing` where it has a running stream: an app with its own output setting ignores the pin. */
export interface AudioApp { pid: number; name: string; path: string; device: string | null; playing: string[] }

/** Windows spatial sound (Atmos, DTS, Sonic) per device. */
export interface SpatialApi {
  /** A device Windows can't be asked about is missing from the answer. */
  read(devices: string[]): Promise<Record<string, Spatial>>;
  /** `OFF` or one of the device's `available`. Rejects with a word `spatialError` has a sentence for. Its sound cuts out for a moment. */
  set(device: string, format: string): Promise<void>;
}

/** The presets the user made in SteelSeries Sonar. */
export interface SonarApi {
  /** Null: Sonar has never been on this PC. */
  presets(): Promise<SonarRow[] | null>;
}

/** Which app plays into which device: the per-app output setting of the Windows volume mixer. */
export interface AppsApi {
  list(): Promise<AudioApp[]>;
  /** Pins an app to a device; `null` lets it follow the default again. Windows remembers it per app. */
  assign(pid: number, device: string | null): Promise<void>;
  /** The icon Windows shows for that executable, or null. */
  icon(path: string): Promise<Icon | null>;
}

export interface StartupApi {
  startsWithWindows(): Promise<boolean>;
  /** Rejects with a readable message when it can't be changed (e.g. a development build). */
  setStartsWithWindows(enabled: boolean): Promise<void>;
}

export type LogLevel = "info" | "warn" | "error";
export interface LogEntry { level: LogLevel; message: string }

export interface LogApi {
  /** Calls `onEntry` for every engine log line from now on. Resolves to the unsubscribe function. */
  subscribe(onEntry: (entry: LogEntry) => void): Promise<() => void>;
  openFolder(): Promise<void>;
}

export interface AutoEqEntry { name: string; source: string; path: string }

/** The AutoEq headphone database on GitHub. Fetched on demand, nothing is bundled. */
export interface AutoEqApi {
  index(): Promise<AutoEqEntry[]>;
  fetchPreset(entry: AutoEqEntry): Promise<string>;
}

/** `error` is as Windows says it, for the log and the agent: the pages say `why` in words (`micProblem`). Null: it isn't failing. "off" is the page's own: the headset says it is switched off. */
export interface MicSnapshot { running: boolean; error: string | null; why: "refused" | "blocked" | "missing" | "cable" | "off" | null }

/** The microphone path: a real mic, background noise removed, played into VB-CABLE, which apps see as a microphone. */
export interface MicApi {
  listMics(): Promise<Device[]>;
  /** `from` a microphone, `into` the cable's input, `monitor` an output to hear yourself on. `null` stops. A path that dies is reopened by itself. */
  setMic(route: { from: string; into: string; monitor: string | null } | null): Promise<void>;
  /** How much background noise is removed: 0 none, 1 all RNNoise can. */
  setStrength(strength: number): Promise<void>;
  /** The mic's volume, -12 to +12 dB. */
  setVolume(db: number): Promise<void>;
  /** Brings quiet and loud speech together, 0 (off) to 1. */
  setEvenOut(amount: number): Promise<void>;
  setEq(preset: Preset): Promise<void>;
  /** The analyser behind `spectrum` only runs while on. */
  setAnalysing(on: boolean): Promise<void>;
  /** dBFS per log-spaced band (20 Hz to 20 kHz) of the voice as it leaves. Null while the analyser is off. */
  spectrum(bands: number): Promise<number[] | null>;
  /** The same voice as power in third octaves, 63 Hz to 16 kHz (`THIRDS`). Null while the analyser is off. */
  thirds(): Promise<number[] | null>;
  snapshot(): Promise<MicSnapshot>;
  /** Whether a microphone that didn't open would now. */
  opens(id: string): Promise<boolean>;
  /** Peak of the cleaned-up voice since the last call, linear: 1 is full scale. */
  level(): Promise<number>;
  openCableSite(): Promise<void>;
}

const AUTOEQ = "https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results";

export function githubAutoEq(): AutoEqApi {
  let cached: Promise<AutoEqEntry[]> | undefined;
  return {
    index: () =>
      (cached ??= fetch(`${AUTOEQ}/INDEX.md`)
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`AutoEq index: HTTP ${r.status}`))))
        .then(parseAutoEqIndex)
        .catch((e) => {
          cached = undefined; // let the next search retry
          throw e;
        })),
    fetchPreset: async (entry) => {
      const file = `${entry.path}/${encodeURIComponent(entry.name)}%20ParametricEQ.txt`;
      const r = await fetch(`${AUTOEQ}/${file}`);
      if (!r.ok) throw new Error(`AutoEq preset: HTTP ${r.status}`);
      return r.text();
    },
  };
}

/** Lines look like `- [Name](./oratory1990/over-ear/Name) by oratory1990 on GRAS 43AG-7`. */
export function parseAutoEqIndex(markdown: string): AutoEqEntry[] {
  const entries: AutoEqEntry[] = [];
  for (const m of markdown.matchAll(/^- \[(.+?)\]\(\.\/(.+?)\)\s+by\s+(.+)$/gm)) {
    entries.push({ name: m[1], path: m[2], source: m[3].trim() });
  }
  return entries;
}

export async function tauriEngine(): Promise<EngineApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  return {
    listOutputs: () => invoke("list_outputs"),
    onDevices: (onChange) => listen("devices", () => onChange()),
    snapshot: () => invoke("snapshot"),
    setPlan: (plan) => invoke("set_plan", { plan }),
    setPreset: (preset) => invoke("set_preset", { preset }),
    setBypass: (bypass) => invoke("set_bypass", { bypass }),
    setLoud: (loud) => invoke("set_loud", { loud }),
    setAnalysing: (on) => invoke("set_analysing", { on }),
    spectrum: (bands) => invoke("spectrum", { bands }),
    channelSpectrum: (channel, afterEq, bands) => invoke("channel_spectrum", { channel, afterEq, bands }),
    setProbe: (tone) => invoke("set_probe", { tone }),
    levels: () => invoke("levels"),
    parsePreset: (text) => invoke("parse_preset", { text }),
  };
}

export async function tauriSetup(): Promise<SetupApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  return {
    installDevice: (cable) => invoke("install_device", { cable }),
    installCable: () => invoke("install_cable"),
    cableState: () => invoke("cable_state"),
    restart: () => invoke("restart_system"),
    nameDevice: (known) => invoke("name_device", { known }),
    addChannelDevice: (channel) => invoke("add_channel_device", { channel }),
    removeChannelDevice: (channel) => invoke("remove_channel_device", { channel }),
    makeDefault: () => invoke("make_default"),
    openSoundSettings: () => invoke("open_sound_settings"),
    defaultOutput: () => invoke("default_output"),
  };
}

export async function tauriInfo(): Promise<InfoApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  return { about: () => invoke("about"), idleSeconds: () => invoke("idle_seconds"), notify: (text) => invoke("notify", { text }) };
}

export async function tauriUpdates(): Promise<UpdateApi> {
  const { Channel, invoke } = await import("@tauri-apps/api/core");
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  return {
    check: () => invoke("check_update"),
    install: (onProgress) => {
      const progress = new Channel<number>();
      progress.onmessage = onProgress;
      return invoke("install_update", { progress });
    },
    openNotes: async () => {
      const tag = await invoke<string | null>("update_tag");
      return openUrl(`https://github.com/noxire-dev/freeseries/releases${tag ? `/tag/${tag}` : ""}`);
    },
  };
}

/**
 * `?update` previews a newer version, `?offline` a check that fails. The download breaks off the first time. With
 * `?update&blocked` it arrives and the installer doesn't start, so the old version comes back.
 */
export function mockUpdates(): UpdateApi {
  let tries = 0;
  return {
    check: async () => {
      await wait(400);
      if (location.search.includes("offline")) throw new Error("error sending request for url (https://github.com/noxire-dev/freeseries/releases/latest/download/latest.json)");
      return location.search.includes("update") && !sessionStorage.getItem("version") ? "9.9.9" : null;
    },
    install: async (onProgress) => {
      const blocked = location.search.includes("blocked");
      const breaks = !blocked && !tries++;
      for (let part = 0; part <= (breaks ? 0.6 : 1); part += 0.1) (onProgress(part), await wait(120));
      if (breaks) throw new Error("connection closed before message completed");
      if (!blocked) sessionStorage.setItem("version", "9.9.9");
      location.reload();
      await wait(60_000);
    },
    openNotes: async () => void window.open("https://github.com/noxire-dev/freeseries/releases", "_blank"),
  };
}

export async function tauriHotkeys(): Promise<HotkeyApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  return {
    set: (wanted) => invoke("set_hotkeys", { wanted }),
    subscribe: (onAction) => listen<HotkeyAction>("hotkey", (e) => onAction(e.payload)),
  };
}

export async function tauriHeadset(): Promise<HeadsetApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  return {
    state: () => invoke("headset_state"),
    features: () => invoke("headset_features"),
    set: (key, value) => invoke("headset_set", { key, value }),
    draw: (bits) => invoke("display_draw", { bits: Array.from(bits) }),
    releaseDisplay: () => invoke("display_release"),
    setDial: (enabled) => invoke("set_dial", { enabled }),
    subscribe: (onChange) => listen<HeadsetState>("headset", (e) => onChange(e.payload)),
  };
}

export async function tauriAgent(): Promise<AgentApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  return {
    setEnabled: (enabled, token) => invoke("set_agent", { enabled, token }),
    subscribe: (answer) =>
      listen<{ id: number; message: string }>("agent-request", (e) =>
        answer(e.payload.message).then(
          (message) => invoke("agent_reply", { id: e.payload.id, message }),
          () => {}, // no reply: the endpoint answers 503 by itself
        ),
      ),
  };
}

export async function tauriApps(): Promise<AppsApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  return { list: () => invoke("audio_apps"), assign: (pid, device) => invoke("assign_app", { pid, device }), icon: (path) => invoke("app_icon", { path }) };
}

export async function tauriStartup(): Promise<StartupApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  return {
    startsWithWindows: () => invoke("starts_with_windows"),
    setStartsWithWindows: (enabled) => invoke("set_starts_with_windows", { enabled }),
  };
}

export async function tauriLog(): Promise<LogApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { attachLogger } = await import("@tauri-apps/plugin-log");
  // Plugin levels are numeric: 1 trace, 2 debug, 3 info, 4 warn, 5 error.
  const level = (n: number): LogLevel => (n >= 5 ? "error" : n === 4 ? "warn" : "info");
  return {
    // Lines arrive as "[date][time][target][LEVEL] message"; the Log page has its own time column.
    subscribe: (onEntry) => attachLogger((r) => onEntry({ level: level(r.level), message: r.message.replace(/^(\[[^\]]*\])+\s*/, "") })),
    openFolder: () => invoke("open_log_folder"),
  };
}

export async function tauriWindow(): Promise<WindowApi> {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const { invoke } = await import("@tauri-apps/api/core");
  const w = getCurrentWindow();
  return { minimize: () => void w.minimize(), toggleMaximize: () => void w.toggleMaximize(), close: () => void w.close(), show: () => void invoke("open_app") };
}

// `window.windowsPlays(false)`: Windows moves its default to other speakers, `true`: back to FreeSeries.
(window as any).windowsPlays = (ours: boolean) => (preview.isDefault = ours);
// Browser preview state. `?fresh` previews a PC where nothing is set up yet, `?lostname` one where Media lost its name.
const preview = { installed: !location.search.includes("fresh"), isDefault: !location.search.includes("fresh"), media: location.search.includes("media"), chat: location.search.includes("chat"), lost: location.search.includes("lostname"), cable: !location.search.includes("nocable") };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// What is plugged in. `window.unplug("arctis", "cable")`: those are out, anything else is back, and the page hears of it as it
// does from Windows. `?latecable`, `?latertk`, `?latefx` (ours): that one turns up after 3 s, without a word. `?listfail`: Windows doesn't list
// anything for the first 1.5 s, `?listfail=6000` for 6 s, `window.failLists(true)` until `false`.
let unplugged: string[] = [];
let listsFail = false;
const deviceNews = new Set<{ onChange(): void }>();
(window as any).unplug = (...names: string[]) => ((unplugged = names), deviceNews.forEach((l) => l.onChange()));
(window as any).failLists = (on: boolean) => (listsFail = on);
const pluggedIn = ({ id }: { id: string }) => {
  const name = id.replace(/^\w+:/, "");
  return !unplugged.includes(name) && !(location.search.includes(`late${name}`) && performance.now() < 3000);
};
const listed = <T extends { id: string }>(devices: T[]): T[] => {
  const fails = new URLSearchParams(location.search).get("listfail");
  if (listsFail || (fails !== null && performance.now() < Number(fails || 1500))) throw "The audio service is not running.";
  return devices.filter(pluggedIn);
};

/** `window.failSetup("why")`: the next install fails with that. */
let setupFails: string | null = null;
(window as any).failSetup = (why: string) => (setupFails = why);
const install = async () => {
  await wait(1400);
  const why = setupFails;
  setupFails = null;
  if (why) throw why;
};

/** `?cablefails`: Windows shows it only after a restart. `?cablehidden`: it is installed and Windows doesn't show it. */
let cableNeeds: CableNeeds = location.search.includes("cablehidden") ? "hidden" : "missing";
const putInCable = () => {
  if (location.search.includes("cablefails")) {
    cableNeeds = "restart";
    return ["cable problem: VB-CABLE is installed and shows up after a restart. Choose Restart, not Shut down."];
  }
  preview.cable = true;
  return [];
};
export const mockSetup = (): SetupApi => ({
  installDevice: async (cable) => {
    await install();
    preview.installed = true;
    return ["driver installed", "endpoint: 'Speakers' -> 'FreeSeries'", ...(cable ? putInCable() : [])];
  },
  installCable: async () => {
    await install();
    const problem = putInCable()[0]?.replace("cable problem: ", "");
    if (problem) throw problem;
    return [];
  },
  cableState: async () => cableNeeds,
  restart: async () => void ((window as any).restarted = true),
  nameDevice: async () => (preview.lost = false, ["endpoint: 'Speakers' -> 'FreeSeries'"]),
  addChannelDevice: async (channel) => {
    await install();
    preview[channel] = true;
    return ["driver installed", `endpoint: 'Speakers' -> 'FreeSeries ${channel === "chat" ? "Chat" : "Media"}'`];
  },
  removeChannelDevice: async (channel) => {
    await install();
    preview[channel] = false;
    return [`FreeSeries ${channel === "chat" ? "Chat" : "Media"}: removed`];
  },
  makeDefault: async () => void (preview.isDefault = true),
  openSoundSettings: async () => void wait(2500).then(() => (preview.isDefault = true)), // "the user" picks it
  defaultOutput: async () => ((window as any).defaultAsked = ((window as any).defaultAsked ?? 0) + 1, MAC ? (preview.installed ? "tap:main" : "mac:speakers") : preview.installed && preview.isDefault ? "wasapi:fx" : "wasapi:rtk"),
});

/** `?mac`: the taps on what apps play, once that is allowed, and the outputs of a MacBook. */
const macOutputs = () => [
  ...(preview.installed ? [["tap:main", "FreeSeries (App Audio)"], ["tap:media", "FreeSeries Media (App Audio)"], ["tap:chat", "FreeSeries Chat (App Audio)"]] : []),
  ["mac:airpods", "AirPods Pro (2)"],
  ["mac:speakers", "MacBook Pro Speakers"],
  ...(location.search.includes("nocable") ? [] : [["mac:cable", "BlackHole 2ch"]]),
].map(([id, name]) => ({ id, name, channels: 2, sampleRate: 48000 }));

/** Browser preview: a fake engine with the devices of a typical setup. `?resumed`: the shell is already playing what played last. */
export function mockEngine(): EngineApi {
  let state: Snapshot = { status: location.search.includes("resumed") ? { state: "running", output: "wasapi:hdmi" } : { state: "stopped" }, bypass: false, refused: {}, notDirect: null };
  const stuck = location.search.includes("stuck"); // the headset is listed and won't open
  const none = new URLSearchParams(location.search).has("none"); // everything picked is switched off
  const kinds: Record<string, Kind> = { PK: "peak", LSC: "lowShelf", LS: "lowShelf", HSC: "highShelf", HS: "highShelf", HP: "highPass", HPQ: "highPass" };
  let picked: string[] = [];
  // Something that moves like music: a pink-ish slope, a bass pulse, a wandering presence bump.
  const music = (bands: number) => {
    if (state.status.state !== "running") return null;
    const t = performance.now() / 1000;
    return Array.from({ length: bands }, (_, i) => {
      const octave = (i / bands) * 10;
      const bass = 14 * Math.exp(-((octave - 1.6) ** 2)) * (0.6 + 0.4 * Math.sin(t * 7));
      const presence = 9 * Math.exp(-((octave - 6.5 - Math.sin(t * 0.7)) ** 2) / 1.5);
      return -34 - octave * 3.2 + bass + presence + 4 * Math.sin(i * 1.7 + t * 9);
    });
  };
  return {
    onDevices: async (onChange) => {
      const listener = { onChange };
      deviceNews.add(listener);
      return () => void deviceNews.delete(listener);
    },
    listOutputs: async () => listed(MAC ? macOutputs() : [
      ...(preview.installed ? [{ id: "wasapi:fx", name: "FreeSeries (FxSound Audio Enhancer)", channels: 2, sampleRate: 48000, spatial: true }] : []),
      ...(preview.installed && preview.media ? [{ id: "wasapi:fx2", name: preview.lost ? "Speakers (2- FxSound Audio Enhancer)" : "FreeSeries Media (2- FxSound Audio Enhancer)", channels: 2, sampleRate: 48000 }] : []),
      ...(preview.installed && preview.chat ? [{ id: "wasapi:fx3", name: "FreeSeries Chat (3- FxSound Audio Enhancer)", channels: 2, sampleRate: location.search.includes("chat44") ? 44100 : 48000 }] : []),
      { id: "wasapi:hdmi", name: "Odyssey G65B (NVIDIA High Definition Audio)", channels: 2, sampleRate: 48000, spatial: true },
      { id: "wasapi:rtk", name: "Speakers (Realtek(R) Audio)", channels: 2, sampleRate: 48000 },
      { id: "wasapi:arctis", name: "Headphones (Arctis Nova Pro Wireless)", channels: 2, sampleRate: 48000 },
      ...(!preview.cable ? [] : [{ id: "wasapi:cable", name: "FreeSeries Mic Feed - do not pick (VB-Audio Virtual Cable)", channels: 2, sampleRate: 48000 }]),
    ]).filter((d) => !none || !picked.includes(d.id)),
    snapshot: async () => state,
    setPlan: async (plan) => {
      picked = plan?.outputs.map((o) => o.id) ?? [];
      ((window as any).plans ??= []).push(plan);
      if (none && plan) return void (state = { ...state, status: { state: "reconnecting", error: "None of your outputs is on" } });
      const opens = plan?.outputs.filter((o) => !stuck || o.id !== "wasapi:arctis") ?? [];
      const above = stuck && plan?.outputs[0]?.id === "wasapi:arctis";
      const error = "The device did not answer. (0x887C003A)";
      state = {
        ...state,
        status: opens.length ? { state: "running", output: opens[0].id } : above ? { state: "reconnecting", error } : { state: "stopped" },
        notDirect: plan?.direct && location.search.includes("shared") ? "this device would add 105 ms of its own, more than sharing it costs" : null,
        refused: above ? { "wasapi:arctis": { name: "Headphones (Arctis Nova Pro Wireless)", error } } : {},
      };
    },
    setPreset: async (preset) => void ((window as any).heard = preset),
    setBypass: async (bypass) => void (state = { ...state, bypass }),
    setLoud: async () => {},
    setAnalysing: async (on) => void ((window as any).analysing = on),
    // Something that moves like a game, a voice and the two together.
    levels: async (): Promise<Record<string, number>> => {
      if (state.status.state !== "running") return {};
      const t = performance.now() / 1000;
      const main = 0.35 + 0.25 * Math.abs(Math.sin(t * 5.3)) * Math.abs(Math.sin(t * 0.9));
      const media = Math.sin(t * 0.6) > 0 ? 0.12 + 0.2 * Math.abs(Math.sin(t * 9)) : 0.002;
      return { main, media, chat: 0, out: Math.min(1, main + media) };
    },
    spectrum: async (bands) => music(bands),
    setProbe: async (tone) => void ((window as any).probe = tone),
    channelSpectrum: async (channel, afterEq, bands) => {
      if (state.status.state !== "running" || !["main", "media", "chat"].includes(channel)) return null;
      if (channel === "chat") return Array(bands).fill(-120); // nobody talks, as in levels()
      return music(bands)!.map((db) => db + (afterEq ? 3 : 0));
    },
    parsePreset: async (text) => {
      const preset: Preset = { preampDb: 0, bands: [] };
      const skipped: string[] = [];
      for (const line of text.split("\n")) {
        const pre = line.match(/^Preamp:\s*(-?[\d.]+)/i);
        if (pre) preset.preampDb = Number(pre[1]);
        const f = line.match(/^Filter.*?ON\s+(\w+)\s+Fc\s+([\d.]+)\s+Hz\s+Gain\s+(-?[\d.]+)\s+dB(?:\s+Q\s+([\d.]+))?/i);
        if (f && kinds[f[1]]) preset.bands.push({ kind: kinds[f[1]], fc: Number(f[2]), gainDb: Number(f[3]), q: Number(f[4] ?? 0.707) });
        else if (/^Filter.*ON\s+(?!None)/.test(line)) skipped.push(line.match(/ON\s+(\w+)/)![1]);
      }
      return { preset, skipped };
    },
  };
}

export function mockStartup(): StartupApi {
  let on = false;
  return { startsWithWindows: async () => on, setStartsWithWindows: async (enabled) => void (on = enabled) };
}

export const mockInfo = (): InfoApi => ({ about: async () => ({ version: sessionStorage.getItem("version") ?? "0.0.0", commit: "preview", dev: true }), idleSeconds: async () => (window as any).idleSeconds ?? 0, notify: async (text) => void ((window as any).notified ??= []).push(text) });

/** A Nova Pro at 75 %. `window.dial(game, chat)` turns its dial in the preview. */
export const mockHeadset = (): HeadsetApi => {
  let state: HeadsetState = { model: "Arctis Nova Pro Wireless", online: true, battery: 0.75, micMuted: false, volume: null, dial: null, activity: 0, away: null };
  const listeners = new Set<{ onChange(state: HeadsetState): void }>(); // wrapped: React subscribes the same function twice in dev
  (window as any).volume = (volume: number) => listeners.forEach((l) => l.onChange((state = { ...state, volume })));
  (window as any).muteMic = (micMuted: boolean) => listeners.forEach((l) => l.onChange((state = { ...state, micMuted }))); // the button on the headset
  (window as any).touch = () => listeners.forEach((l) => l.onChange((state = { ...state, activity: state.activity + 1 }))); // a button on the device
  // `headsetSays({ online: false })`: switched off. `headsetSays({ model: null, online: null, battery: null })`: its base station is gone.
  (window as any).headsetSays = (next: Partial<HeadsetState>) => {
    state = { ...state, ...next };
    if (state.online !== null) state.away = state.online ? null : state.model;
    listeners.forEach((l) => l.onChange(state));
  };
  (window as any).dial = (game: number, chat: number) => {
    state = { ...state, dial: [game, chat] };
    listeners.forEach((l) => l.onChange(state));
  };
  return {
    state: async () => state,
    features: async () => ({
      model: "Arctis Nova Pro Wireless",
      dial: true,
      settings: [
        { key: "sidetone", label: "Sidetone (hear your own voice)", min: 0, max: 3, names: ["Off", "Low", "Medium", "High"] },
        { key: "anc", label: "Noise cancelling", min: 0, max: 2, names: ["Off", "Transparent", "On"] },
      ],
      display: [128, 64],
    }),
    set: async (key, value) => void ((window as any).headsetWrites = [...((window as any).headsetWrites ?? []), [key, value]]),
    draw: async (bits) => void ((window as any).lastFrame = bits),
    releaseDisplay: async () => void ((window as any).lastFrame = null),
    setDial: async () => {},
    subscribe: async (onChange) => {
      const listener = { onChange };
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
};

/** No endpoint in the browser preview; `window.agent(message)` talks to the same handler instead. */
export const mockAgent = (): AgentApi => ({
  setEnabled: async (enabled) => (enabled ? "http://127.0.0.1:47630/mcp" : null),
  subscribe: async (answer) => {
    (window as any).agent = answer;
    return () => void ((window as any).agent === answer && delete (window as any).agent); // a later subscriber stays
  },
});

/** `window.shortcuts` has the ones held. Ctrl+Shift+T belongs to "another program". */
export const mockHotkeys = (): HotkeyApi => ({
  set: async (wanted) => {
    (window as any).shortcuts = wanted;
    return (Object.keys(wanted) as HotkeyAction[]).filter((action) => wanted[action] === "Ctrl+Shift+T");
  },
  // `window.hotkey("mic")`: that shortcut was pressed.
  subscribe: async (onAction) => ((window as any).hotkey = onAction, () => {}),
});

export async function tauriTray(): Promise<TrayApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  return {
    setMenu: (items) => invoke("set_tray_menu", { items }),
    subscribe: (onPick) => listen<string>("tray", (e) => onPick(e.payload)),
    setFlyout: (state) => invoke("flyout_show", { state }),
  };
}

export async function tauriFlyout(): Promise<FlyoutApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  return {
    state: () => invoke("flyout_state"),
    subscribe: (onState) => listen<FlyoutState | null>("flyout", (e) => onState(e.payload)),
    pick: (id) => invoke("flyout_pick", { id }),
    fit: (height) => invoke("flyout_fit", { height }),
    hide: () => invoke("flyout_hide"),
    openApp: () => invoke("open_app"),
  };
}

// In the browser the panel is its own tab, `/?flyout`, beside one with the app: what one stores, the other hears.
const FLYOUT = "freeseries.preview.flyout";
const PICK = "freeseries.preview.pick";
function onStored(key: string, heard: (value: string) => void): () => void {
  const listener = (e: StorageEvent) => e.key === key && e.newValue !== null && heard(e.newValue);
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

export const mockTray = (): TrayApi => ({
  setMenu: async () => {},
  subscribe: async (onPick) => onStored(PICK, (value) => onPick(JSON.parse(value).id)),
  setFlyout: async (state) => localStorage.setItem(FLYOUT, JSON.stringify(state)),
});

export const mockFlyout = (): FlyoutApi => ({
  state: async () => JSON.parse(localStorage.getItem(FLYOUT) ?? "null"),
  subscribe: async (onState) => onStored(FLYOUT, (value) => onState(JSON.parse(value))),
  pick: async (id) => localStorage.setItem(PICK, JSON.stringify({ id, at: performance.now() })), // the same click twice is two changes
  fit: async () => {},
  hide: async () => {},
  openApp: async () => location.assign(MAC ? "/?mac" : "/"),
});

export async function tauriFiles(): Promise<FilesApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  return { save: (name, text) => invoke("save_download", { name, text }), show: (path) => invoke("show_in_folder", { path }) };
}

/** `window.files` has what was "saved". */
export const mockFiles = (): FilesApi => ({
  save: async (name, text) => {
    (window as any).files = { ...(window as any).files, [name]: text };
    return MAC ? `/Users/you/Downloads/${name}` : `C:\\Users\\you\\Downloads\\${name}`;
  },
  show: async () => {},
});

export async function tauriSonar(): Promise<SonarApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  return { presets: () => invoke("sonar_presets") };
}

/** `?sonar=none`: never installed. `?sonar=empty`: nothing of one's own in it. `?sonar=locked`: it fails until asked again. */
export function mockSonar(): SonarApi {
  const wanted = new URLSearchParams(location.search).get("sonar");
  let failedAt: number | undefined; // by time: in development React asks twice at once
  const filter = (type: string, frequency: number, gain: number, qFactor = 1) => ({ enabled: true, type, frequency, gain, qFactor });
  const row = (name: string, channel: number, filters: object[], more: object = {}, active = false): SonarRow => ({
    name, channel, active,
    data: JSON.stringify({ parametricEQ: { enabled: true, ...Object.fromEntries(filters.map((f, i) => [`filter${i + 1}`, f])) }, ...more }),
  });
  return {
    presets: async () => {
      await wait(400);
      if (wanted === "locked" && performance.now() - (failedAt ??= performance.now()) < 200) throw "database is locked";
      if (wanted === "none") return null;
      if (wanted === "empty") return [];
      return [
        row("Ranked night", 1, [filter("highPass", 35, 0, 0.71), filter("lowShelving", 110, -4, 0.71), filter("peakingEQ", 3100, 4.5)], { bassBoostState: { enabled: true, value: -2 } }, true),
        row("Story games", 1, [filter("lowShelving", 80, 3, 0.71), filter("notchFilter", 6100, 0, 8)], { smartVolume: { enabled: true } }),
        row("A preset with a rather long name for this narrow menu", 1, [filter("highShelving", 9000, 2)]),
        row("Playlist", 4, [filter("lowShelving", 60, 4, 0.71), filter("highShelving", 10000, 2, 0.71)], {}, true),
        row("Friends", 2, [filter("peakingEQ", 2500, 3, 0.8)], {}, true),
        row("Untouched", 1, []),
        row("My voice", 3, [filter("peakingEQ", 3000, 2)], {}, true),
      ];
    },
  };
}

export async function tauriSpatial(): Promise<SpatialApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  return { read: (devices) => invoke("spatial_sound", { devices }), set: (device, format) => invoke("set_spatial_sound", { device, format }) };
}

/** Atmos on Game and on the monitor, as on the PC this was built on. `?sonic`: neither Dolby's nor DTS's app is installed. DTS's trial has ended. */
export function mockSpatial(): SpatialApi {
  const [sonic, atmos, dts] = ["{B53D940C-B846-4831-9F76-D102B9B725A0}", "{1459AC38-3875-49BF-BB59-0FE80F4D395D}", "{4444ACB0-8DC0-4C2C-A0D8-2C76DB470F86}"];
  const free = location.search.includes("sonic");
  const formats: Record<string, string> = free ? {} : { "wasapi:fx": atmos, "wasapi:hdmi": atmos, ...JSON.parse(sessionStorage.getItem("spatial") ?? "{}") };
  return {
    read: async (devices) => MAC ? {} : Object.fromEntries(devices.map((id) => [id, { format: formats[id] ?? OFF, available: free ? [sonic] : [sonic, atmos, dts] }])),
    set: async (device, format) => {
      await new Promise((done) => setTimeout(done, 200));
      if (format === dts) throw "license";
      formats[device] = format;
      sessionStorage.setItem("spatial", JSON.stringify(formats)); // Windows remembers it, so a reload does too
    },
  };
}

export function mockApps(): AppsApi {
  const apps: AudioApp[] = [
    { pid: 101, name: "Discord", path: "", device: null, playing: [] },
    { pid: 102, name: "Discord", path: "", device: null, playing: [] },
    { pid: 201, name: MAC ? "Google Chrome" : "chrome", path: "", device: null, playing: [] },
    { pid: 301, name: "Spotify", path: "", device: null, playing: [] },
    { pid: 401, name: MAC ? "Baldur's Gate 3" : "VALORANT-Win64-Shipping", path: "", device: null, playing: [] },
  ];
  // `apps.close("Spotify")` and `apps.open("Spotify")` in the preview's console. `apps.fail(true)`: Windows doesn't answer. `apps.slow(200)`: it takes that long.
  // `apps.keep("Spotify")`: Windows won't move it, `apps.free("Spotify")`: it does again.
  const closed = new Set<string>();
  let failing = false;
  let slow = 0;
  const kept = new Set<string>();
  (window as any).apps = { all: () => apps, open: (name: string) => closed.delete(name), close: (name: string) => closed.add(name), fail: (on: boolean) => (failing = on), slow: (ms: number) => (slow = ms), keep: (name: string) => kept.add(name), free: (name: string) => kept.delete(name) };
  return {
    list: async () => {
      if (failing) throw "The audio service is not running.";
      const now = apps.filter((a) => !closed.has(a.name)).map((a) => ({ ...a }));
      await wait(slow);
      return now;
    },
    assign: async (pid, device) => {
      await wait(slow);
      const app = apps.find((a) => a.pid === pid)!;
      if (kept.has(app.name)) throw "Access is denied. (0x80070005)";
      app.device = device;
    },
    icon: async () => null,
  };
}

export const mockLog = (): LogApi => ({
  subscribe: async (onEntry) => {
    onEntry({ level: "info", message: `[preview] opening ${MAC ? "FreeSeries (App Audio)" : "FxSound Audio Enhancer"} (2 ch) -> Arctis Nova Pro Wireless (2 ch) at 48000 Hz` });
    onEntry({ level: "info", message: "[preview] engine Running" });
    onEntry({ level: "warn", message: "[preview] capture glitch: A buffer underrun or overrun occurred." });
    onEntry({ level: "error", message: "[preview] capture stream died: device invalidated" });
    return () => {};
  },
  openFolder: async () => {},
});

export const mockWindow = (): WindowApi => ({ minimize() {}, toggleMaximize() {}, close() {}, show() {} });

export async function tauriMic(): Promise<MicApi> {
  const { invoke } = await import("@tauri-apps/api/core");
  return {
    listMics: () => invoke("list_mics"),
    setMic: (route) => invoke("set_mic", { from: route?.from ?? null, into: route?.into ?? null, monitor: route?.monitor ?? null }),
    setStrength: (strength) => invoke("set_mic_strength", { strength }),
    setVolume: (db) => invoke("set_mic_volume", { db }),
    setEvenOut: (amount) => invoke("set_mic_even_out", { amount }),
    setEq: (preset) => invoke("set_mic_eq", { preset }),
    setAnalysing: (on) => invoke("set_mic_analysing", { on }),
    spectrum: (bands) => invoke("mic_spectrum", { bands }),
    thirds: () => invoke("mic_thirds"),
    snapshot: () => invoke("mic_snapshot"),
    opens: (id) => invoke("mic_opens", { id }),
    level: () => invoke("mic_level"),
    openCableSite: () => invoke("open_cable_site"),
  };
}

/** Browser preview: the mics of this PC and a voice that moves. `?nocable` previews a PC without VB-CABLE. */
export function mockMic(): MicApi {
  let running = false;
  let error: string | null = null;
  let why: MicSnapshot["why"] = null;
  // `window.failMic("refused")`, "missing" or "cable", and null to have it work again.
  (window as any).failMic = (kind: MicSnapshot["why"]) => {
    why = kind;
    error = kind && `${kind === "cable" ? "virtual mic" : "mic"}: The device did not answer. (0x887C003A)`;
    running = !kind;
  };
  // `?stuck`: the headset's mic is listed and won't open, until window.unstick(). `window.stick()`: from now on.
  let stuck = location.search.includes("stuck");
  (window as any).unstick = () => (stuck = false);
  (window as any).stick = () => (stuck = true);
  let from: string | undefined;
  let voice = true;
  (window as any).voice = (on: unknown) => (voice = !!on);
  return {
    listMics: async () => listed(MAC ? [
      ...(location.search.includes("nocable") ? [] : [{ id: "mic:cable", name: "BlackHole 2ch", channels: 2, sampleRate: 48000 }]),
      { id: "mic:built-in", name: "MacBook Pro Microphone", channels: 1, sampleRate: 48000 },
      { id: "mic:airpods", name: "AirPods Pro (2)", channels: 1, sampleRate: 24000 },
    ] : [
      { id: "mic:cable", name: "FreeSeries Mic (VB-Audio Virtual Cable)", channels: 2, sampleRate: 48000 },
      { id: "mic:arctis", name: "Microphone (7- Arctis Nova Pro Wireless)", channels: 1, sampleRate: 48000 },
      { id: "mic:rtk", name: "Microphone Array (Realtek(R) Audio)", channels: 2, sampleRate: 48000 },
    ]),
    setMic: async (route) => {
      from = route?.from;
      error = stuck && route?.from === "mic:arctis" ? "mic: The device did not answer. (0x887C003A)" : null;
      why = error === null ? null : "refused";
      running = route !== null && !error;
    },
    opens: async (id) => !(stuck && id === "mic:arctis"),
    setStrength: async () => {},
    setVolume: async () => {},
    setEvenOut: async () => {},
    setEq: async () => {},
    setAnalysing: async () => {},
    // A voice: energy from 100 Hz to 4 kHz, a room below and hiss above.
    spectrum: async (bands) => (running ? Array.from({ length: bands }, (_, i) => -70 + 30 * Math.exp(-(((i / bands) * 10 - 4) ** 2) / 4) + 6 * Math.sin(i * 1.3 + performance.now() / 150)) : null),
    // Somebody reading: a boomy, quiet voice with a breath every three seconds. `window.voice(null)`: they say nothing.
    thirds: async () => {
      if (!running) return null;
      const t = performance.now();
      const says = voice && t % 3000 > 500;
      return THIRDS.map((hz, i) => (says ? -41 + 5 * Math.sin(t / 420) + 2 * Math.sin(i * 1.7) - Math.max(0, 4 * Math.log2(hz / 500)) + (hz > 110 && hz < 260 ? 6 : 0) - (hz < 90 ? 20 : 0) : -90));
    },
    snapshot: async () => {
      const gone = !from ? null : !pluggedIn({ id: "mic:cable" }) ? "cable" : !pluggedIn({ id: from }) ? "missing" : null;
      return gone ? { running: false, error: `${gone === "cable" ? "virtual mic" : "mic"}: Element not found. (0x80070490)`, why: gone } : { running, error, why };
    },
    level: async () => (running ? 0.03 + 0.6 * Math.abs(Math.sin(performance.now() / 300)) * Math.abs(Math.sin(performance.now() / 1700)) : 0),
    openCableSite: async () => void window.open(MAC ? "https://existential.audio/blackhole/" : "https://vb-audio.com/Cable/", "_blank"),
  };
}
