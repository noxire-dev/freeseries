import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentApi, CableNeeds, HotkeyAction, HeadsetApi, HeadsetFeatures, HeadsetState, FilesApi, AppsApi, AutoEqApi, AutoEqEntry, Device, EngineApi, HotkeyApi, InfoApi, LogApi, LogEntry, MicApi, MicSnapshot, Preset, SetupApi, Snapshot, SonarApi, SpatialApi, StartupApi, Status, TrayApi, WindowApi } from "./api";
import { micCue } from "./cue";
import { pickedVolume, trayMenu, trayPick } from "./tray";
import type { FlyoutState } from "./tray";
import { exportSettings, importSettings } from "./backup";
import { unchanged } from "./api";
import type { ExtraChannel, ListState } from "./devices";
import { batteryLow, adoptRenamed, balanceChannel, balancePull, deviceReader, findVirtualDevice, isBroadcast, isCable, isCableInput, isCableUnnamed, isFxSounds, isThere, lostNames, micProblem, pickMic, playsPast, rememberNames, REFUSED_AFTER, shortName, stillOff, virtualChannels } from "./devices";
import { BUILTIN } from "./builtin";
import { createAgent } from "./agent";
import { useScreen } from "./screen";
import { useUpdates } from "./updates";
import type { UpdateApi } from "./updates";
import type { AgentHost } from "./agent";
import { DEFAULT_CHANNEL, FLAT, changeOutputs, dropRules, editedName, followApps, followOutput, followSpatial, openNow, freeName, offered, keepUnsaved, pushUndo, renamePreset, renameSound, renewPreset } from "./store";
import type { NamedPreset, Saved, SavedChannel, SavedMic, SavedOutput, SettingsStore, UndoStep } from "./store";
import { levelMatch } from "./eqmath";
import { spaced, watch } from "./pace";
import type { VoiceSettings } from "./voicetune";
import { OS, SYSTEM } from "./platform/index";
import { OFF, spatialError, spatialName } from "./spatial";
import type { Spatial } from "./spatial";
import { BlindTest, Devices, EarTest, Equalizer, Log, Mic, Mixer, Plugins, Settings, Setup, channelColor } from "./views";
import { PresetPicker, PresetTools } from "./presets";

/** "channel" is the EQ page of the channel in `editingKey`: its sound, its presets, its switches. */
type View = "mixer" | "channel" | "devices" | "ear" | "mic" | "plugins" | "settings" | "log" | "setup";

/** The pages without a channel colour get a drawing in its place, so every row in the rail starts with something to find it by. */
const NAV_ICONS = {
  mixer: "M3.5 2v5M3.5 10v4M8 2v2M8 7v7M12.5 2v7M12.5 12v2M1.75 8.5h3.5M6.25 5.5h3.5M10.75 10.5h3.5",
  devices: "M2.5 11V8a5.5 5.5 0 0 1 11 0v3M2.5 9.5h2v4h-2zM11.5 9.5h2v4h-2z",
  plugins: "M5.5 2v3.5M10.5 2v3.5M3.5 5.5h9V8a4.5 4.5 0 0 1-9 0zM8 12.5V15",
  settings: "M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4",
};

const TITLES: Partial<Record<View, string>> = { mixer: "Mixer", devices: "Devices", ear: "Ear test", mic: "Mic", plugins: "Plugins", settings: "Settings", log: "Log", setup: "Set up FreeSeries" };
/** Pages reached from Settings keep it lit in the sidebar. */
const UNDER_SETTINGS = new Set<View>(["log"]);

/** How often a drag sends the engine its next step. */
const PLAN_MS = 33;

/** How setup starts a line about a virtual microphone that didn't install (`resources/setup.ps1`). */
const CABLE_PROBLEM = "cable problem: ";

export default function App(p: {
  engine: EngineApi;
  win: WindowApi;
  log: LogApi;
  startup: StartupApi;
  setup: SetupApi;
  info: InfoApi;
  hotkeys: HotkeyApi;
  apps: AppsApi;
  spatial: SpatialApi;
  agent: AgentApi;
  headset: HeadsetApi;
  mic: MicApi;
  tray: TrayApi;
  autoEq: AutoEqApi;
  settings: SettingsStore;
  files: FilesApi;
  sonar: SonarApi;
  /** Null: a development build or a Mac, which isn't updated. */
  updates: UpdateApi | null;
  /** A settings file has just taken over (`undo` brings the old ones back), or the old ones are back (`undo` is null). */
  replaced: { undo: (() => void) | null } | null;
  /** Starts the app over with these settings. */
  onReplace(next: Saved, before: Saved): void;
  onReplacedSeen(): void;
  /** A development build sits next to the installed app, so it must not start playing by itself. */
  autoStart: boolean;
}) {
  const { engine, settings } = p;
  const [saved] = useState(() => settings.load());
  const [view, setView] = useState<View>(p.replaced ? "settings" : saved.outputs.length ? "mixer" : "devices");
  // Offered on that page only: undone later, it would take everything since with it.
  const seen = p.replaced !== null && view !== "settings";
  useEffect(() => void (seen && p.onReplacedSeen()), [seen]); // eslint-disable-line react-hooks/exhaustive-deps
  const [unreadable, setUnreadable] = useState(() => settings.unreadable());
  const [unreadableFile, setUnreadableFile] = useState<{ path?: string; error?: string }>({});
  const [devices, setDevices] = useState<Device[]>([]);
  const [source, setSource] = useState<string | null>(saved.source);
  const [outputs, setOutputs] = useState<SavedOutput[]>(saved.outputs);
  const [running, setRunning] = useState(saved.running && p.autoStart);
  const [autoSwitch, setAutoSwitch] = useState(saved.autoSwitch);
  const [direct, setDirect] = useState(saved.direct);
  const [notDirect, setNotDirect] = useState<string | null>(null);
  const [chosenOutput, setChosenOutput] = useState<string | null>(saved.chosen ?? null);
  // A development build must not open a second mic path next to the installed app's.
  const [mic, setMicSettings] = useState<SavedMic>({ ...saved.mic, on: saved.mic.on && p.autoStart });
  const [micTrial, setMicTrial] = useState<VoiceSettings | null>(null);
  const [outputsRefused, setOutputsRefused] = useState<Snapshot["refused"]>({});
  const [micSays, setMicStatus] = useState<MicSnapshot>({ running: false, error: null, why: null });
  const [mics, setMics] = useState<Device[]>([]);
  const [hotkeysOn, setHotkeysOn] = useState(saved.hotkeys);
  const [shortcuts, setShortcuts] = useState(saved.shortcuts);
  /** Settings is waiting for new keys: ours are let go, or Windows would keep them from the page. */
  const [recording, setRecording] = useState(false);
  const [mixer, setMixer] = useState(saved.channels);
  const [balance, setBalance] = useState(saved.balance);
  const [balanceWith, setBalanceWith] = useState(saved.balanceWith);
  const [editingKey, setEditingKey] = useState("main");
  /** The channel whose preset menu is open. */
  const [pickerOpen, setPickerOpen] = useState<string | null>(null);
  // A blind A/B on one channel: two presets in a random order, the louder one turned down to match.
  // The channel's own sound is untouched underneath, so ending the test without keeping one puts it back.
  const [comparison, setComparison] = useState<{ channel: string; presets: [NamedPreset, NamedPreset]; playing: 0 | 1; revealed: boolean } | null>(null);
  useEffect(() => void (view !== "channel" && view !== "mixer" && setPickerOpen(null)), [view]);
  // Leaving the channel ends its test: a way in has a way out, and nothing keeps playing a preset nobody sees.
  useEffect(() => setComparison((c) => (c && (view !== "channel" || c.channel !== editingKey) ? null : c)), [view, editingKey]);
  // So does the window going to the tray, where the presets and "EQ on" have to work again.
  useEffect(() => {
    const end = () => document.hidden && setComparison(null);
    document.addEventListener("visibilitychange", end);
    return () => document.removeEventListener("visibilitychange", end);
  }, []);
  // Which output's correction the Devices page should open with, when another page sends people there. That one time.
  const [openCorrection, setOpenCorrection] = useState<string>();
  useEffect(() => void (view !== "devices" && setOpenCorrection(undefined)), [view]);
  const [refused, setRefused] = useState<HotkeyAction[]>([]);
  const [bypass, setBypass] = useState(saved.bypass);
  const [loud, setLoud] = useState(saved.loud);
  // A blind test always plays through the EQ: bypassed, its two presets would sound the same.
  const testing = comparison !== null;
  useEffect(() => void engine.setBypass(bypass && !testing), [engine, bypass, testing]);
  const eqOff = bypass && !testing;
  /** From the tray or a shortcut, which end a blind test rather than do nothing. */
  const toggleBypass = () => {
    setComparison(null);
    setBypass(!bypass);
  };
  const [library, setLibrary] = useState(saved.library);
  const [hideBuiltin, setHideBuiltin] = useState(saved.hideBuiltin);
  const [removed, setRemoved] = useState(saved.removed);
  const [lookForUpdates, setLookForUpdates] = useState(saved.lookForUpdates);
  const updates = useUpdates(p.updates, lookForUpdates, () => p.info.about().then((a) => a.version), (worked) => {
    if (!worked) setView("settings"); // where it says so
    p.win.show();
  });
  const newer = updates.update.state === "found" || updates.update.state === "installing" ? updates.update.version : null;
  // Where each channel's sound (and the mic's EQ) was before the last changes. For this run of the app only.
  const [undoSteps, setUndoSteps] = useState<Record<string, UndoStep[]>>({});
  /** What Undo took back, until the next change. */
  const [redoSteps, setRedoSteps] = useState<Record<string, UndoStep[]>>({});
  const remember = (key: string, before: UndoStep["sound"], load = false) => {
    setUndoSteps((old) => ({ ...old, [key]: pushUndo(old[key] ?? [], before, Date.now(), load) }));
    setRedoSteps(({ [key]: _, ...rest }) => rest);
  };
  /** The last preset deleted or replaced, and how to have it back. */
  const [lost, setLost] = useState<{ text: string; restore(): void } | null>(null);
  const [assignments, setAssignments] = useState(saved.assignments);
  const [appPresets, setAppPresets] = useState(saved.appPresets);
  const [held, setHeld] = useState(saved.held);
  const [outputHeld, setOutputHeld] = useState(saved.outputHeld);
  const [appSpatial, setAppSpatial] = useState(SYSTEM.spatial ? saved.appSpatial : {}) /* none there, and a settings file from Windows can bring some */;
  const [heldSpatial, setHeldSpatial] = useState(saved.heldSpatial);
  /** Windows spatial sound by device id, for the channels and the outputs. Windows owns it: this is what it last said. */
  const [spatial, setSpatial] = useState<Record<string, Spatial>>({});
  const [spatialProblem, setSpatialProblem] = useState<string | null>(null);
  /** The apps with an audio session, by name. Null: audio is stopped, so nobody is looking. */
  const [openApps, setOpenApps] = useState<string[] | null>(null);
  const [dialOn, setDialOn] = useState(saved.dial);
  const [headset, setHeadset] = useState<HeadsetState>();
  const [features, setFeatures] = useState<HeadsetFeatures | null>(null);
  const [displayOn, setDisplayOn] = useState(saved.display);
  const [batteryWarning, setBatteryWarning] = useState(saved.batteryWarning);
  const [screen, setScreen] = useState(saved.screen);
  const [headsetSettings, setHeadsetSettings] = useState(saved.headsetSettings);
  const [agentOn, setAgentOn] = useState(saved.agent);
  const [agentToken, setAgentToken] = useState(saved.agentToken);
  const [channelDevices, setChannelDevices] = useState(saved.channelDevices);
  const [agentUrl, setAgentUrl] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string>();
  const [status, setStatus] = useState<Status>({ state: "stopped" });
  const [entries, setEntries] = useState<(LogEntry & { time: string })[]>([]);
  /** Counted apart: the page keeps the last 500 lines only. */
  const [problems, setProblems] = useState(0);

  // Subscribed for the whole life of the app, so the Log page has history whenever it is opened.
  useEffect(() => {
    const stop = p.log.subscribe((entry) => {
      setEntries((old) => [...old.slice(-499), { ...entry, time: new Date().toLocaleTimeString([], { hour12: false }) }]);
      if (entry.level !== "info") setProblems((n) => n + 1);
    });
    return () => void stop.then((unsubscribe) => unsubscribe());
  }, [p.log]);

  useEffect(() => {
    engine.setLoud(saved.loud);
    const ask = () => engine.snapshot().then((s) => {
      // Open for a moment, and it has died every time so far: that is not playing.
      const dying = s.status.state === "running" ? s.refused[s.status.output] : undefined;
      setStatus(unchanged<Status>(dying ? { state: "reconnecting", error: dying.error } : s.status));
      setOutputsRefused(unchanged(s.refused));
      setNotDirect(s.notDirect);
    }, () => {});
    ask(); // the shell may be playing already
    const poll = setInterval(ask, 1000);
    return () => clearInterval(poll);
  }, [engine]);

  // Both device lists, read again whenever something may have changed. One that doesn't come changes nothing, and is asked
  // for until it is there (`searching`).
  const [outputList, setOutputList] = useState<ListState>({ known: false, late: false });
  const [micList, setMicList] = useState<ListState>({ known: false, late: false });
  const expected = useRef<(found: Device[]) => Record<string, number>>(() => ({}));
  expected.current = (found) => ({
    ...Object.fromEntries([...Object.values(channelDevices), source, mic.cable].flatMap((id) => (id ? [[id, 500]] : []))),
    // Without ours the sound stops and setup opens, so that takes longer to believe. Unless it is there under another id.
    ...(channelDevices.main && !findVirtualDevice(found, channelDevices) ? { [channelDevices.main]: 15_000 } : {}),
  });
  const [readOutputs] = useState(() => deviceReader(engine.listOutputs, (found) => {
    if (found) setDevices(unchanged(found));
    setOutputList((was) => unchanged({ known: was.known || found !== null, late: found === null })(was));
  }, (found) => expected.current(found)));
  const [readMics] = useState(() => deviceReader(p.mic.listMics, (found) => {
    if (found) setMics(unchanged(found));
    setMicList((was) => unchanged({ known: was.known || found !== null, late: found === null })(was));
  }));
  useEffect(() => {
    const look = () => (readOutputs(), readMics());
    const stop = engine.onDevices(look);
    stop.then(look, look); // listening first, so nothing that changes in between is missed
    return () => void stop.then((unsubscribe) => unsubscribe(), () => {});
  }, [engine, readOutputs, readMics]);
  // Nothing to play into yet: this PC hasn't been set up (unless the user picked their own virtual cable).
  useEffect(() => {
    if (outputList.known && !findVirtualDevice(devices, saved.channelDevices) && !saved.source) setView("setup");
  }, [outputList.known]); // eslint-disable-line react-hooks/exhaustive-deps

  // Setup and the installer run on when someone leaves their page, so what they are doing is kept here.
  /** What is being installed: the device itself, or a channel's. */
  const [adding, setAdding] = useState<"device" | "cable" | ExtraChannel | null>(null);
  const [removing, setRemoving] = useState<ExtraChannel | null>(null);
  const [setupError, setSetupError] = useState<{ what: "device" | "cable" | ExtraChannel; text: string } | null>(null);
  /** `withCable`: the virtual microphone too, for the device itself. */
  const add = (what: "device" | "cable" | ExtraChannel, withCable = false) => {
    if (adding) return;
    setAdding(what);
    setSetupError(null);
    (what === "device" ? p.setup.installDevice(withCable) : what === "cable" ? p.setup.installCable() : p.setup.addChannelDevice(what))
      .then(async (did) => {
        const problem = did.find((line) => line.startsWith(CABLE_PROBLEM));
        if (problem) setSetupError({ what: "cable", text: problem.slice(CABLE_PROBLEM.length) });
        while (!(await readOutputs())) await new Promise((wait) => setTimeout(wait, 1000)); // ready again before it shows, the button would install it twice
        readMics();
      }, (e) => setSetupError({ what, text: String(e) }))
      .finally(() => setAdding(null));
  };
  /** Takes a channel's device off the PC. What was set up on it stays saved, so adding it again brings that back. */
  const removeChannel = (key: ExtraChannel) => {
    if (adding || removing) return;
    const device = channels.find((c) => c.key === key)?.device.id;
    setRemoving(key);
    setSetupError(null);
    p.setup.removeChannelDevice(key)
      .then(async () => {
        setChannelDevices(({ [key]: _, ...rest }) => rest);
        while (!(await readOutputs())) await new Promise((wait) => setTimeout(wait, 1000));
        // Its open apps are still pinned to it: back to the default, which is Game.
        for (const app of await p.apps.list().catch(() => [])) if (device && app.device === device) await p.apps.assign(app.pid, null).catch(() => {});
      })
      .catch((e) => setSetupError({ what: key, text: String(e) }))
      .finally(() => setRemoving(null));
  };
  /** Id of the output Windows plays to, as the last page that asked heard it. */
  const [windowsDefault, setWindowsDefault] = useState<string | null>();
  const makeDefault = () => p.setup.makeDefault().then(() => p.setup.defaultOutput()).then(setWindowsDefault).catch((e) => setSetupError({ what: "device", text: String(e) }));
  /** Start was pressed in setup: Windows is pointed at us as soon as the engine is there to play what arrives. */
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    if (!starting) return;
    if (!running) setStarting(false);
    else if (status.state === "running") void makeDefault().finally(() => setStarting(false));
  }, [starting, running, status.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const current: Saved = { source, outputs, removed, running, autoSwitch, direct, chosen: chosenOutput, lookForUpdates, hotkeys: hotkeysOn, shortcuts, channels: mixer, balance, balanceWith, bypass, loud, library, hideBuiltin, assignments, appPresets, held, outputHeld, appSpatial, heldSpatial, dial: dialOn, display: displayOn, batteryWarning, screen, headsetSettings, agent: agentOn, agentToken, channelDevices, mic };
  const installing = updates.update.state === "installing"; // the installer ends the app without a word to it
  useEffect(
    () => (installing ? settings.save(current) : settings.saveSoon(current)),
    [installing, source, outputs, removed, running, autoSwitch, direct, chosenOutput, lookForUpdates, hotkeysOn, shortcuts, mixer, balance, balanceWith, bypass, loud, library, hideBuiltin, assignments, appPresets, held, outputHeld, appSpatial, heldSpatial, dialOn, displayOn, batteryWarning, screen, headsetSettings, agentOn, agentToken, channelDevices, mic], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const [plan] = useState(() => spaced(PLAN_MS, engine.setPlan));
  // Nothing stays held back once the page can be gone. It isn't told when the app quits, but the tray takes the focus first.
  useEffect(() => {
    const flush = () => (settings.flush(), plan.flush());
    window.addEventListener("pagehide", flush);
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", flush);
      flush(); // started over with other settings: the old plan must not come after the new one
    };
  }, [settings, plan]);

  // The mic path follows its settings; the backend keeps it open and reopens it by itself.
  // A monitor comes back from a restart under a new endpoint id; the saved entry follows it.
  useEffect(() => {
    const moved = adoptRenamed(outputs, devices);
    if (moved === outputs) return;
    setOutputs(moved);
    const was = outputs.findIndex((o) => o.id === chosenOutput);
    if (was >= 0 && moved[was].id !== chosenOutput) setChosenOutput(moved[was].id);
  }, [devices]); // eslint-disable-line react-hooks/exhaustive-deps
  const cable = devices.find(isCableInput);
  // Asked while somebody looks at it, and again after each try.
  const [cableNeeds, setCableNeeds] = useState<CableNeeds | null>(SYSTEM.bringsCable ? null : "missing");
  const askCable = SYSTEM.bringsCable && outputList.known && !cable && adding === null && (view === "mic" || view === "setup");
  useEffect(() => {
    if (!askCable) return;
    let live = true;
    p.setup.cableState().then((needs) => live && setCableNeeds(needs), () => live && setCableNeeds("missing"));
    return () => void (live = false);
  }, [p.setup, askCable]);
  useEffect(() => void (cable && setMicSettings((m) => (m.cable === cable.id ? m : { ...m, cable: cable.id }))), [cable?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // A cable that was there and isn't listed is one that fails: the shell keeps trying it while the mic is on, and says so.
  const cableId = cable?.id ?? mic.cable;
  /** The microphone apps pick to get the voice. macOS doesn't let us name it. */
  const cableName = SYSTEM.micName ?? cable?.name ?? "the virtual cable";
  // A cable still under VB-Audio's names gets ours: "FreeSeries Mic" to pick, "FreeSeries Mic Feed - do not pick" the other end.
  useEffect(() => {
    if (!cable || !isCableUnnamed(cable)) return;
    p.setup.nameDevice(channelDevices).then(() => (readOutputs(), readMics()), () => {});
  }, [p.setup, readOutputs, readMics, cable?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  // A Windows update or a driver repair can give our devices their factory name back, and a channel is found by its
  // name: Media would turn into a stranger, with its sound and its apps gone. We know them by id, so they get it back.
  useEffect(() => setChannelDevices((known) => rememberNames(known, devices)), [devices]);
  const lostDevices = lostNames(channelDevices, devices).join("|");
  useEffect(() => {
    if (lostDevices) p.setup.nameDevice(channelDevices).then(readOutputs, () => {});
  }, [p.setup, readOutputs, lostDevices]); // eslint-disable-line react-hooks/exhaustive-deps
  // "Hear yourself" plays on the output in use, or the first one when the engine is not running.
  const listening = status.state === "running" ? status.output : (outputs.find((o) => o.id === chosenOutput) ?? outputs[0])?.id;
  // An output that is ours alone lets nobody else in, the mic's own playback included.
  const alone = SYSTEM.directOutput && direct;
  const monitor = mic.monitor && !(alone && running) ? listening ?? null : null;
  const headsetAway = headset?.away?.replace(/ Wireless$/, "") ?? null; // the engine goes by the same
  // Mics that are there and don't open. The next one in the list takes over until they do.
  const [micsRefused, setMicsRefused] = useState<string[]>([]);
  const micInUse = pickMic(mic, mics, headsetAway, micsRefused);
  const micName = mics.find((d) => d.id === micInUse)?.name ?? mic.list.find((m) => m.id === micInUse)?.name;
  // Windows opens the mic of a headset that is off all the same, and hears nothing.
  const micStatus: MicSnapshot = mic.on && headsetAway && micName?.includes(headsetAway) ? { running: false, error: "The headset is switched off.", why: "off" } : micSays;
  const micOpening = mic.on && !micSays.running && !micSays.error;
  const strength = isBroadcast(micName) ? 0 : mic.strength;
  const micsAsked = micList.known || micList.late; // before that the first mic in the order would open, only to make way for the right one
  useEffect(() => {
    if (!micsAsked) return;
    const route = mic.on && micInUse && cableId ? { from: micInUse, into: cableId, monitor } : null;
    p.mic.setMic(route).catch((e) => setMicStatus({ running: false, error: String(e), why: "refused" }));
  }, [p.mic, micsAsked, mic.on, micInUse, cableId, monitor]);
  // The headset re-detected over USB comes back as a new mic ("8-" for "7-"); the old id stays
  // listed by Windows as unplugged and fails to open for ever. Follow it by name, and re-list the
  // mics whenever the path reports an error so that happens without a restart.
  useEffect(() => {
    const found = mics.filter((d) => !isCable(d));
    const list = adoptRenamed(mic.list, found).map((m) => {
      const name = found.find((d) => d.id === m.id)?.name;
      return name && name !== m.name ? { ...m, name } : m;
    });
    if (list.every((m, i) => m === mic.list[i])) return;
    const was = mic.list.findIndex((m) => m.id === mic.chosen);
    setMicSettings((m) => ({ ...m, list, chosen: was < 0 ? m.chosen : list[was].id }));
  }, [mics]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void readMics(), [readMics, micStatus.error, headsetAway, view === "mic", mic.on]); // eslint-disable-line react-hooks/exhaustive-deps
  // Four seconds is two attempts: a headset waking up with the PC gets those.
  useEffect(() => {
    if (!mic.on || !mic.autoSwitch || !micInUse || (micStatus.why !== "refused" && micStatus.why !== "missing")) return;
    const giveUp = setTimeout(() => setMicsRefused((r) => (r.includes(micInUse) ? r : [...r, micInUse])), 4000);
    return () => clearTimeout(giveUp);
  }, [mic.on, mic.autoSwitch, micInUse, micStatus.why]);
  useEffect(() => setMicsRefused((r) => (r.length ? [] : r)), [mic.on, mic.chosen]); // asked for by hand: try it
  useEffect(() => {
    if (!micsRefused.length) return;
    let asking = false; // a device in trouble can take long to answer
    const ask = setInterval(async () => {
      if (asking) return;
      asking = true;
      for (const id of micsRefused) if (await p.mic.opens(id).catch(() => false)) setMicsRefused((r) => r.filter((x) => x !== id));
      asking = false;
    }, 5000);
    return () => clearInterval(ask);
  }, [p.mic, micsRefused]);
  useEffect(() => void p.mic.setStrength(strength).catch(() => {}), [p.mic, strength]);
  // While a voice is being set up, what goes out is what is tried; the saved settings stay as they are until it is used.
  const { volumeDb, evenOut, eq: micEq } = micTrial ?? mic;
  useEffect(() => void p.mic.setVolume(volumeDb).catch(() => {}), [p.mic, volumeDb]);
  useEffect(() => void p.mic.setEvenOut(evenOut).catch(() => {}), [p.mic, evenOut]);
  useEffect(() => void p.mic.setEq(micEq).catch(() => {}), [p.mic, micEq]);
  useEffect(() => {
    if (!mic.on) return setMicStatus({ running: false, error: null, why: null }); // or it would say "live" the moment it is switched on again
    const check = () => p.mic.snapshot().then((s) => setMicStatus(unchanged(s)), () => {});
    check();
    const poll = setInterval(check, micOpening ? 200 : 1000);
    return () => clearInterval(poll);
  }, [p.mic, mic.on, micOpening]);
  useEffect(() => {
    if (recording) return void p.hotkeys.set({}).catch(() => {});
    const wanted = hotkeysOn ? Object.fromEntries(Object.entries(shortcuts).filter(([, keys]) => keys)) : {};
    p.hotkeys.set(wanted).then(setRefused, () => {});
  }, [p.hotkeys, hotkeysOn, shortcuts, recording]);

  const nameOf = (id: string) => shortName(devices.find((d) => d.id === id)?.name ?? outputs.find((o) => o.id === id)?.name ?? "Unknown device");
  /** 0 to 1, when that output is the headset that reports it. */
  const batteryOf = (id: string) => (headset?.online && headset.model && nameOf(id).includes(headset.model.replace(/ Wireless$/, "")) ? headset.battery : null);

  // The virtual device is found by name; `source` only matters when that fails and the user picked one.
  const virtual = findVirtualDevice(devices, channelDevices)?.id ?? source;

  // Every channel owns its sound; an output only carries the correction for the device itself.
  // A plan whose devices are unchanged retunes the running session, so editing a curve is just a new plan.
  // One channel per freeseries virtual device. A manually picked cable (no freeseries device) is one channel too.
  const found = virtualChannels(devices, channelDevices);
  const channels = found.length ? found : virtual ? [{ key: "main", label: "Everything", device: devices.find((d) => d.id === virtual) ?? { id: virtual, name: "", channels: 2, sampleRate: 48000 } }] : [];
  // The other side of the balance from Game.
  const other = balanceChannel(channels, balanceWith);
  // Sliders are positions; gains are their square, which is closer to how loudness is heard.
  const gainOf = (key: string) => {
    const c = mixer[key] ?? DEFAULT_CHANNEL;
    return c.muted ? 0 : (c.volume * (1 + balancePull(key, other?.key, balance))) ** 2;
  };
  const sounds = [...BUILTIN, ...library];
  // Everything that can be loaded by name; `offered` is the part the menus and the hotkeys go through.
  const loadable: NamedPreset[] = [{ name: "Flat", preset: FLAT }, ...sounds];
  const matchDb = comparison ? levelMatch(comparison.presets[0].preset, comparison.presets[1].preset, loud) : null;
  const plannedChannels = channels.map((c) => {
    const testing = comparison?.channel === c.key ? comparison : null;
    return {
      id: c.key,
      from: c.device.id,
      volume: gainOf(c.key) * (testing && matchDb ? 10 ** (matchDb[testing.playing] / 20) : 1),
      preset: testing ? testing.presets[testing.playing].preset : (mixer[c.key] ?? DEFAULT_CHANNEL).preset,
      evenOut: mixer[c.key]?.evenOut ?? 0,
      noiseRemoval: c.key === "chat" ? (mixer.chat?.noiseRemoval ?? 0) : 0, // made for voices: music and game sound are noise to it
    };
  });

  // With switching off the engine only ever hears about the first output, so it can't move.
  // The output picked by hand goes first; the order still stands behind it, so audio has somewhere to go when it switches off.
  const ordered = [...outputs.filter((o) => o.id === chosenOutput), ...outputs.filter((o) => o.id !== chosenOutput)];
  const planned = autoSwitch ? ordered : ordered.slice(0, 1);
  const latest = useRef({ planned, plannedChannels });
  latest.current = { planned, plannedChannels };
  const activeNow = status.state === "running" ? status.output : undefined;
  // Off the first output or the first mic, or the mic failing: Windows may have re-detected the device under a new
  // id, which only a fresh list shows. Looked for every 5 s until it is back, not only on a change
  // of error (2026-11-16 council: the first error came before the new id was listed, then none).
  // Windows' word that a device came or went (`onDevices`) doesn't cover a list that failed or left one out.
  const micSettled = !micStatus.error && !!cable && (!mic.autoSwitch || (micInUse === (mic.chosen ?? mic.list[0]?.id) && (!micInUse || isThere(micInUse, mics, headsetAway))));
  const searching = outputList.late || micList.late || (outputList.known && !devices.length) || (running && !!ordered[0] && activeNow !== ordered[0].id) || (mic.on && !micSettled);
  useEffect(() => {
    if (!searching) return;
    const look = setInterval(() => (readOutputs(), readMics()), outputList.known ? 5000 : 1000);
    return () => clearInterval(look);
  }, [searching, outputList.known, readOutputs, readMics]);
  const idle = planned.filter((o) => o.id !== activeNow).map((o) => o.correction?.preset);
  const shape = running && plannedChannels.length && planned.length ? `${JSON.stringify(plannedChannels)}|${planned.map((o) => o.id).join("|")}|${JSON.stringify(idle)}|${alone}` : null;
  // At a start the shell plays what played last before this page is up. That goes on until the devices are known.
  const nothing = !shape && (!running || devices.length > 0);
  useEffect(() => {
    const now = latest.current;
    if (shape) plan.soon({ channels: now.plannedChannels, outputs: now.planned.map((o) => ({ id: o.id, preset: o.correction?.preset ?? FLAT })), direct: alone });
    else if (nothing) plan.now(null);
  }, [plan, shape, nothing]);

  // Windows keeps an app pinned to a channel's device whether FreeSeries runs or not, and without the
  // engine that device is a dead end. So quitting hands every app back to the Windows default
  // (`release_apps` in lib.rs), and this puts them where they belong whenever audio is running:
  // apps that were there before the quit, and apps that start later.
  const placing = useRef({ assignments, channels, adopted: false, placed: new Set<number>() });
  placing.current.assignments = assignments;
  placing.current.channels = channels;
  const audioOn = running && status.state === "running"; // Stop counts at once: an app placed after it would sit on a dead channel

  // Windows can move its default to another device at any time, and then apps play past us. Said, not taken back: it can be
  // the user's choice. Devices and Setup ask by themselves, and a development build never has the default.
  // On a Mac nothing can play past us.
  const ours = SYSTEM.ownDevice && findVirtualDevice(devices, channelDevices) ? channels.map((c) => c.device.id) : [];
  const watchDefault = audioOn && ours.length > 0 && p.autoStart && view !== "devices" && view !== "setup";
  useEffect(() => (watchDefault ? watch(3000, p.setup.defaultOutput, setWindowsDefault) : undefined), [p.setup, watchDefault]);
  const pastNow = audioOn && p.autoStart && !starting && playsPast(windowsDefault, ours);
  const [past, setPast] = useState(false);
  const [pastSeen, setPastSeen] = useState(false);
  useEffect(() => {
    if (!pastNow) return setPast(false);
    const sure = setTimeout(() => setPast(true), 4000); // right after Start the default is still on its way to us
    return () => clearTimeout(sure);
  }, [pastNow]);
  const isOurs = !!windowsDefault && ours.includes(windowsDefault);
  useEffect(() => void (isOurs && setPastSeen(false)), [isOurs]);

  /** Apps that Windows keeps off their channel: how many rounds in a row, by name. */
  const [misplaced, setMisplaced] = useState<Record<string, number>>({});
  const seenApps = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!audioOn) {
      setMisplaced({});
      return setOpenApps(null);
    }
    let live = true;
    const place = async () => {
      const found = await p.apps.list().catch(() => null);
      if (!found || !live) return; // no answer is not the same as every app having closed
      seenApps.current = openNow(seenApps.current, found.map((a) => a.name));
      setOpenApps(unchanged<string[] | null>(Object.keys(seenApps.current)));
      const now = placing.current;
      const extra = now.channels.slice(1);
      // Pins from before FreeSeries kept track (or made in Windows' own volume mixer) are taken over once.
      if (!now.adopted && found.length) {
        now.adopted = true;
        const adopted = Object.fromEntries(found.flatMap((a) => (extra.find((c) => c.device.id === a.device) && !now.assignments[a.name] ? [[a.name, extra.find((c) => c.device.id === a.device)!.key]] : [])));
        if (Object.keys(adopted).length) setAssignments((old) => ({ ...adopted, ...old }));
      }
      const off = found.filter((app) => extra.some((c) => c.key === now.assignments[app.name] && c.device.id !== app.device));
      setMisplaced((old) => unchanged<Record<string, number>>(stillOff(old, off.map((app) => app.name)))(old));
      for (const app of found) {
        const target = extra.find((c) => c.key === now.assignments[app.name])?.device.id;
        // Once per process even if it looks right: pins made before 2026-12-21 miss the communications role.
        if (target && (app.device !== target || !now.placed.has(app.pid))) p.apps.assign(app.pid, target).then(() => now.placed.add(app.pid), () => {}); // not ready yet: the next round tries again
      }
    };
    place();
    const poll = setInterval(place, 5000);
    return () => {
      live = false;
      clearInterval(poll);
    };
  }, [p.apps, audioOn]);

  // Spatial sound can be changed in Windows as well, so it is looked at again: often while someone may be looking
  // at it here, rarely behind a closed window, where only the tray menu and the rules care.
  const spatialIds = [...channels.map((c) => c.device.id), ...outputs.map((o) => o.id).filter((id) => devices.some((d) => d.id === id))].join("|");
  const spatialNow = useRef(spatialIds); // switching takes a while, and the list is read again after it
  spatialNow.current = spatialIds;
  const spatialRound = useRef(0); // an answer from before a switch is old news
  const readSpatial = useCallback(async () => {
    const round = ++spatialRound.current;
    const found = await p.spatial.read(spatialNow.current ? spatialNow.current.split("|") : []).catch(() => null);
    if (found && round === spatialRound.current) setSpatial(unchanged(found));
  }, [p.spatial]);
  useEffect(() => {
    let last = 0;
    const look = () => {
      if (document.hidden && Date.now() - last < 30_000) return;
      last = Date.now();
      readSpatial();
    };
    look();
    const poll = setInterval(look, 5000);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", look);
    };
  }, [readSpatial, spatialIds]);
  /** Switches a device's spatial sound. Its audio cuts out for a moment. Rejects with a sentence, which the pages show too. */
  const switchSpatial = async (device: string, format: string) => {
    spatialRound.current++;
    setSpatialProblem(null);
    try {
      await p.spatial.set(device, format);
      setSpatial((old) => (old[device] ? { ...old, [device]: { ...old[device], format } } : old));
    } catch (e) {
      const problem = spatialError(format, String((e as Error)?.message ?? e));
      setSpatialProblem(problem);
      throw new Error(problem);
    } finally {
      readSpatial();
    }
  };
  /** The same from a menu, where the page shows what went wrong. */
  const pickSpatial = (device: string, format: string) => switchSpatial(device, format).catch(() => {});
  const spatialOf = (key: string) => spatial[channels.find((c) => c.key === key)?.device.id ?? ""];
  // Heard twice: made spatial on a channel, and again on the output it plays on.
  const spatialTwice = channels.some((c) => (spatialOf(c.key)?.format ?? OFF) !== OFF) ? outputs.map((o) => o.id).filter((id) => (spatial[id]?.format ?? OFF) !== OFF && !(alone && !notDirect && id === activeNow) /* skipped there */) : [];

  // The headset's own dial is the balance, for as long as there is a second channel to balance against.
  const hasBalance = channels.length > 1;
  useEffect(() => void p.headset.setDial(dialOn && hasBalance).catch(() => {}), [p.headset, dialOn, hasBalance]);
  useEffect(() => {
    p.headset.state().then(setHeadset, () => {});
    const stop = p.headset.subscribe(setHeadset);
    return () => void stop.then((unsubscribe) => unsubscribe());
  }, [p.headset]);
  const told = useRef<number | null>(null);
  useEffect(() => {
    const low = batteryLow(headset?.online ? headset.battery : null, told.current);
    told.current = low.told;
    if (low.warn && batteryWarning) p.info.notify(`${headset!.model ?? "Your headset"}: ${Math.round(headset!.battery! * 100)} % battery left.`).catch(() => {});
  }, [headset?.online, headset?.battery]); // eslint-disable-line react-hooks/exhaustive-deps
  // A headset appeared (or another one): learn what it can do, and send it the user's choices again, since it doesn't report them.
  const model = headset?.model ?? null;
  const chosen = useRef(headsetSettings);
  chosen.current = headsetSettings;
  useEffect(() => {
    if (!model) return setFeatures(null);
    p.headset.features().then((found) => {
      setFeatures(found);
      for (const s of found?.settings ?? []) {
        const value = chosen.current[`${found!.model}:${s.key}`];
        if (value !== undefined) p.headset.set(s.key, value).catch(() => {});
      }
    }, () => {});
  }, [p.headset, model]);

  const [dialGame, dialChat] = headset?.dial ?? [null, null];
  useEffect(() => {
    if (dialGame === null || dialChat === null || !dialOn) return;
    const turned = dialChat - dialGame; // both sides full in the middle; turning it takes one side down
    setBalance(Math.abs(turned) < 0.03 ? 0 : turned);
  }, [dialGame, dialChat, dialOn]);

  useScreen({
    headset: p.headset,
    idle: p.info.idleSeconds,
    features,
    state: headset,
    settings: screen,
    balance: dialOn && displayOn && other ? { value: balance, left: "Game", right: other.label } : null,
    sound: (mixer.main ?? DEFAULT_CHANNEL).presetName,
  });

  // Stable identities, here and for `spectrum` below: the graph restarts its analyser loop when these change. Null:
  // nothing is playing, so the graph clears itself and rests.
  const setAnalysing = useCallback((on: boolean) => void engine.setAnalysing(on), [engine]);
  const micLive = mic.on && micStatus.running; // the status is not asked for while the mic is off, so it goes stale
  const micSpectrum = useMemo(() => (micLive ? () => p.mic.spectrum(96) : null), [p.mic, micLive]);
  const setMicAnalysing = useCallback((on: boolean) => void p.mic.setAnalysing(on).catch(() => {}), [p.mic]);

  // The output whose correction is shown and changed: the one that is playing, or the preferred one while stopped.
  const activeId = status.state === "running" ? status.output : undefined;
  const editing = outputs.find((o) => o.id === activeId) ?? outputs[0];
  /** For whatever waited (a download, a file being read): the page has moved on since the render it started in. */
  const now = useRef({ settings: current, activeId });
  now.current = { settings: current, activeId };
  // The channel whose page is open.
  const editingChannel = channels.find((c) => c.key === editingKey) ?? channels[0];
  // This channel's own sound, after its EQ: the whole mix would show Media's music on the Game page.
  const heard = audioOn ? editingChannel?.key : undefined;
  const spectrum = useMemo(() => (heard ? () => engine.channelSpectrum(heard, true, 96) : null), [engine, heard]);
  const sound = (editingChannel && mixer[editingChannel.key]) ?? DEFAULT_CHANNEL;
  // The hotkeys and the tray work without a window, so they always mean the game's preset, whatever page was open last.
  const mainSound = (channels[0] && mixer[channels[0].key]) ?? DEFAULT_CHANNEL;

  const setChannel = (key: string, change: Partial<SavedChannel>) => setMixer((old) => ({ ...old, [key]: { ...(old[key] ?? DEFAULT_CHANNEL), ...change } }));
  /** An edit to the curve on the page. */
  const applyPreset = (next: Preset) => {
    if (!editingChannel) return;
    remember(editingChannel.key, sound);
    setMixer({ ...mixer, [editingChannel.key]: { ...sound, preset: next, presetName: editedName(sound.presetName, next) } });
  };
  /** Takes the last change to a channel's sound, or to the mic's EQ, back, or the last Undo. Null: there is none. */
  const undo = (key: string) => step(key, undoSteps, setUndoSteps, setRedoSteps);
  const redo = (key: string) => step(key, redoSteps, setRedoSteps, setUndoSteps);
  const step = (key: string, from: typeof undoSteps, setFrom: typeof setUndoSteps, setTo: typeof setUndoSteps) => {
    const steps = from[key] ?? [];
    const last = steps[steps.length - 1];
    if (!last) return null;
    return () => {
      setFrom({ ...from, [key]: steps.slice(0, -1) });
      setTo((old) => ({ ...old, [key]: pushUndo(old[key] ?? [], key === "mic" ? { presetName: "", preset: mic.eq } : (mixer[key] ?? DEFAULT_CHANNEL), Date.now(), true) }));
      if (key === "mic") setMicSettings((m) => ({ ...m, eq: last.sound.preset }));
      else setMixer((old) => ({ ...old, [key]: { ...(old[key] ?? DEFAULT_CHANNEL), ...last.sound } }));
    };
  };
  /** The preset a channel's edited sound started from, loaded again. Null: nothing was edited, or that preset is gone. */
  const revert = (key: string) => {
    const now = mixer[key] ?? DEFAULT_CHANNEL;
    const base = now.presetName.endsWith(" (edited)") && !now.agent && loadable.find((n) => n.name === now.presetName.replace(/ \(edited\)$/, ""));
    return base ? () => (remember(key, now, true), setChannel(key, { presetName: base.name, preset: base.preset })) : null;
  };

  /** Loads a whole preset over a channel's sound, from anywhere. A curve tuned by hand and never saved goes into the presets first. */
  const loadPreset = (key: string, { name, preset }: NamedPreset, why = "unsaved", agent?: true) => {
    const before = now.current.settings.channels[key] ?? DEFAULT_CHANNEL;
    setLibrary((old) => keepUnsaved(old, before, why));
    remember(key, before, true);
    setMixer((old) => ({ ...old, [key]: { ...(old[key] ?? DEFAULT_CHANNEL), presetName: name, preset, agent } }));
  };
  /** Puts a curve into the library, in place of one with that name. Whoever plays that one plays the new curve from now on. */
  const putPreset = (name: string, preset: Preset) => {
    setLibrary((old) => (old.some((n) => n.name === name) ? old.map((n) => (n.name === name ? { name, preset } : n)) : [...old, { name, preset }]));
    const { settings } = now.current;
    if (!settings.library.some((n) => n.name === name)) return;
    setMixer((channels) => renewPreset({ ...settings, channels }, name, preset).channels);
    setHeld((held) => renewPreset({ ...settings, held }, name, preset).held);
    setOutputHeld((outputHeld) => renewPreset({ ...settings, outputHeld }, name, preset).outputHeld);
  };
  const viewRef = useRef(view);
  viewRef.current = view;
  const analyserOff = useRef(0);
  const micAnalyserOff = useRef(0);

  const startComparison = (channel: string, a: NamedPreset, b: NamedPreset) => {
    const presets: [NamedPreset, NamedPreset] = Math.random() < 0.5 ? [a, b] : [b, a];
    setPickerOpen(null);
    setEditingKey(channel);
    setView("channel");
    setComparison({ channel, presets, playing: 0, revealed: false });
  };
  /** Ends the test. `keep`: load that one (1 or 2, as the person heard it) into the channel. */
  const endComparison = (keep: 0 | 1 | null) => {
    if (!comparison) return null;
    const result = { one: comparison.presets[0].name, two: comparison.presets[1].name, kept: keep === null ? null : comparison.presets[keep].name };
    if (keep !== null) {
      loadPreset(comparison.channel, comparison.presets[keep]);
      setBypass(false); // the sound they chose is the sound they get, even if the EQ was off before the test
    }
    setComparison(null);
    return result;
  };

  /** The preset a channel loads whenever this output starts playing. Null removes the rule. */
  const setRule = (outputId: string, key: string, name: string | null) =>
    setOutputs((old) =>
      old.map((o) => {
        if (o.id !== outputId) return o;
        const { [key]: _, ...rest } = o.presets ?? {};
        return { ...o, presets: name === null ? rest : { ...rest, [key]: name } };
      }),
    );

  const findPreset = (name: string) => sounds.find((n) => n.name === name)?.preset ?? null;
  /** Takes over the channels a rule changed. Undo takes that back like any other load. */
  const follow = (next: { channels: typeof mixer; library: NamedPreset[]; held: typeof held }) => {
    for (const key of Object.keys(next.channels)) if (next.channels[key] !== mixer[key]) remember(key, mixer[key] ?? DEFAULT_CHANNEL, true);
    setMixer(next.channels);
    setLibrary(next.library);
    setHeld(next.held);
  };

  // Presets that follow the output: when another output starts playing, its rules load their presets, and where it has
  // none the sound from before the last output's comes back.
  // Only on a real change of output, so a reconnect to the same one doesn't undo an edit.
  const followed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!activeId || activeId === followed.current) return;
    followed.current = activeId;
    const result = followOutput(mixer, outputs.find((o) => o.id === activeId)?.presets, findPreset, library, held, outputHeld);
    if (!result) return;
    follow(result);
    setOutputHeld(result.outputHeld);
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Everything plays into the first channel unless it was put on another one that exists. */
  const channelOfApp = (app: string) => channels.slice(1).find((c) => c.key === assignments[app])?.key ?? "main";
  /** What an app loads into its channel while it is open. Null removes that part of the rule, undefined leaves it. */
  const setAppRule = (app: string, rule: { preset?: string | null; spatial?: string | null }) => {
    const put = (value: string | null | undefined) => (old: Record<string, string>) => {
      if (value === undefined) return old;
      const { [app]: _, ...rest } = old;
      return value === null ? rest : { ...rest, [app]: value };
    };
    setAppPresets(put(rule.preset));
    setAppSpatial(put(rule.spatial));
  };
  // Presets that follow an app. Not during a blind test: they load when it ends.
  const layout = channels.map((c) => c.key).join();
  useEffect(() => {
    if (!openApps || testing || !layout) return;
    const result = followApps(mixer, held, openApps, appPresets, channelOfApp, findPreset, library);
    if (result) follow(result);
  }, [openApps, appPresets, assignments, testing, layout]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!openApps || testing || !layout) return;
    const formats = Object.fromEntries(channels.flatMap((c) => (spatialOf(c.key) ? [[c.key, spatialOf(c.key)!.format]] : [])));
    const result = followSpatial(formats, heldSpatial, openApps, appSpatial, channelOfApp);
    if (!result) return;
    setHeldSpatial(result.held);
    for (const [key, format] of Object.entries(result.formats)) pickSpatial(channels.find((c) => c.key === key)!.device.id, format);
  }, [openApps, appSpatial, assignments, testing, layout, spatial]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Counts the choices per output, so a download that comes in after another one is dropped. */
  const corrections = useRef<Record<string, number>>({});
  const chooseCorrection = (outputId: string) => (corrections.current[outputId] = (corrections.current[outputId] ?? 0) + 1);
  const applyCorrection = (outputId: string, correction: SavedOutput["correction"]) => {
    chooseCorrection(outputId);
    setOutputs((old) => old.map((o) => (o.id === outputId ? { ...o, correction } : o)));
    if (outputId !== now.current.activeId) return;
    plan.flush(); // a plan held back still has the old one in it
    engine.setPreset(correction?.preset ?? FLAT);
  };
  // Started over with a settings file: what was still downloading belongs to the settings from before.
  useEffect(() => () => Object.keys(corrections.current).forEach(chooseCorrection), []); // eslint-disable-line react-hooks/exhaustive-deps
  /** False: another one was chosen for that output meanwhile, or the output was removed. */
  const downloadCorrection = async (outputId: string, entry: AutoEqEntry) => {
    const choice = chooseCorrection(outputId);
    const { preset } = await engine.parsePreset(await p.autoEq.fetchPreset(entry));
    if (choice !== corrections.current[outputId] || !now.current.settings.outputs.some((o) => o.id === outputId)) return false;
    applyCorrection(outputId, { name: entry.name, source: entry.source, path: entry.path, preset });
    return true;
  };

  // Shortcuts arrive while a game has the screen, so they act on the latest state without the
  // subscription being torn down and rebuilt on every render.
  const onHotkey = useRef<(action: string) => void>(() => {});
  /** The shortcut switched the mic on. Its sound comes when the voice really goes out, not when the key is pressed. */
  const cueWhenLive = useRef(false);
  useEffect(() => {
    if (!micLive || micStatus.error || !cueWhenLive.current) return;
    cueWhenLive.current = false;
    micCue(true);
  }, [micLive, micStatus.error]);
  onHotkey.current = (action) => {
    if (action === "bypass") toggleBypass();
    else if (action === "mic") {
      if (!cableId || !micInUse) return; // nothing to switch, as in the tray
      cueWhenLive.current = !mic.on;
      if (mic.on) micCue(false);
      setMicSettings((m) => ({ ...m, on: !m.on }));
    } else if (channels[0]) {
      setComparison(null);
      const choices = offered(library, hideBuiltin, mainSound.presetName);
      const at = choices.findIndex((n) => n.name === mainSound.presetName.replace(/ \(edited\)$/, "")); // -1: an agent's curve, "next" starts at Flat
      loadPreset(channels[0].key, choices[action === "next-sound" ? (at + 1) % choices.length : (Math.max(at, 0) + choices.length - 1) % choices.length]);
    }
  };
  useEffect(() => {
    const stop = p.hotkeys.subscribe((action) => onHotkey.current(action));
    return () => void stop.then((unsubscribe) => unsubscribe());
  }, [p.hotkeys]);

  // The tray's right-click menu shows the same state as the pages and acts through the same setters.
  const trayItems = trayMenu({
    channels: channels.length > 1,
    outputs: outputs.map((o) => ({ id: o.id, name: shortName(o.name) })),
    listening,
    sounds: offered(library, hideBuiltin, mainSound.presetName).map((n) => n.name),
    sound: mainSound.presetName,
    spatial: spatialOf("main") ? { format: spatialOf("main")!.format, choices: [OFF, ...spatialOf("main")!.available].map((id) => ({ id, name: spatialName(id) })) } : null,
    bypass,
    running,
    mics: mic.list.map((m) => ({ id: m.id, name: shortName(m.name) })),
    micInUse,
    micOn: cableId && micInUse ? mic.on : null,
    update: newer,
  });
  const trayKey = JSON.stringify(trayItems);
  useEffect(() => void p.tray.setMenu(JSON.parse(trayKey)).catch(() => {}), [p.tray, trayKey]);
  const onTray = useRef<(id: string) => void>(() => {});
  onTray.current = (id) => {
    const [kind, value] = trayPick(id);
    if (kind === "output") setChosenOutput(value);
    else if (kind === "sound") {
      const named = loadable.find((n) => n.name === value);
      setComparison(null);
      if (named && channels[0]) loadPreset(channels[0].key, named);
    } else if (kind === "spatial") channels[0] && pickSpatial(channels[0].device.id, value);
    else if (kind === "bypass") toggleBypass();
    else if (kind === "usemic") setMicSettings((m) => ({ ...m, chosen: value }));
    else if (kind === "mic") setMicSettings((m) => ({ ...m, on: !m.on }));
    else if (kind === "running") setRunning(!running);
    else if (kind === "update") {
      setView("settings");
      p.win.show();
    } else if (kind === "mute") setMixer((old) => ({ ...old, [value]: { ...(old[value] ?? DEFAULT_CHANNEL), muted: !old[value]?.muted } }));
    else if (kind === "volume") {
      const picked = pickedVolume(value);
      if (picked) setChannel(picked.channel, { volume: picked.volume });
    }
  };
  // A left click on the icon opens a panel with what one changes in the middle of a game. Same ids, same setters.
  const micFails = mic.on && micStatus.why ? micProblem(micStatus.why, shortName(micName ?? "") || "your microphone") : null;
  const flyout: FlyoutState | null = !virtual || !outputs.length ? null : {
    running,
    outputs: outputs.map((o) => ({ id: o.id, name: nameOf(o.id), active: o.id === activeNow, problem: o.id in outputsRefused ? "Won't open" : null, battery: batteryOf(o.id), away: (outputList.known && !devices.some((d) => d.id === o.id)) || (!!headsetAway && nameOf(o.id).includes(headsetAway)) })),
    channels: channels.map((c) => ({ key: c.key, label: c.label, color: channelColor(c.key), volume: mixer[c.key]?.volume ?? 1, muted: mixer[c.key]?.muted ?? false })),
    eqOn: !bypass,
    mics: mic.list.map((m) => ({ id: m.id, name: shortName(m.name), active: m.id === micInUse, problem: m.id === micInUse ? (micFails?.short ?? null) : micsRefused.includes(m.id) ? "No sound from it" : null })),
    micOn: cableId && micInUse ? mic.on : null,
  };
  const flyoutKey = JSON.stringify(flyout);
  useEffect(() => void p.tray.setFlyout(JSON.parse(flyoutKey)).catch(() => {}), [p.tray, flyoutKey]);
  useEffect(() => {
    const stop = p.tray.subscribe((id) => onTray.current(id));
    return () => void stop.then((unsubscribe) => unsubscribe());
  }, [p.tray]);

  // An agent's tools act on whatever the state is when they are called, through the same setters as the UI.
  const agentHost = useRef<AgentHost>(null!);
  agentHost.current = {
    state: () => ({
      running: activeId !== undefined,
      bypass,
      channels: channels.map((c) => ({ key: c.key, label: c.label, ...(mixer[c.key] ?? DEFAULT_CHANNEL), spatial: spatialOf(c.key) ?? null })),
      output: editing ? { name: nameOf(editing.id), correction: editing.correction ?? null, spatial: spatial[editing.id]?.format ?? null, presets: editing.presets ?? {}, earTest: editing.earTest ?? null, lowestDelay: alone ? (notDirect ? `on, but not possible now: ${notDirect}` : "on") : "off" } : null,
      headset:
        features && headset?.online
          ? {
              model: features.model,
              settings: Object.fromEntries(
                features.settings.flatMap((s) => {
                  const value = headsetSettings[`${features.model}:${s.key}`];
                  return value === undefined ? [] : [[s.label, s.names[value - s.min] ?? String(value)]];
                }),
              ),
            }
          : null,
      presets: sounds.map((n) => n.name),
      apps: [...new Set([...(openApps ?? []), ...Object.keys(appPresets), ...Object.keys(appSpatial)])].map((app) => ({ name: app, open: openApps?.includes(app) ?? false, channel: channels.find((c) => c.key === channelOfApp(app))?.label ?? "", preset: appPresets[app] ?? null, spatial: appSpatial[app] ?? null })),
      comparison: comparison && { channel: comparison.channel, playing: comparison.playing ? 2 : 1, revealed: comparison.revealed },
    }),
    preset: findPreset,
    startComparison,
    openEarTest: () => setView("ear"),
    endComparison: (keep) => endComparison(keep === null ? null : keep === 1 ? 0 : 1),
    setDevicePreset: (key, name) => activeId && setRule(activeId, key, name),
    setAppRule,
    setSpatial: (key, format) => switchSpatial(channels.find((c) => c.key === key)!.device.id, format),
    saveCurve: putPreset,
    setSound: (key, name, preset) => loadPreset(key, { name, preset }, "before agent", true),
    setCleanup: setChannel,
    usePreset: (key, name) => {
      const named = loadable.find((n) => n.name === name);
      if (named) loadPreset(key, named, "before agent");
      return !!named;
    },
    savePreset: (key, name) => {
      const channel = mixer[key] ?? DEFAULT_CHANNEL;
      putPreset(name, channel.preset);
      setChannel(key, { presetName: name, preset: channel.preset, agent: undefined });
    },
    // The analyser only runs while someone looks at it; a channel page keeps it on for itself.
    spectrum: async (bands, channel) => {
      engine.setAnalysing(true);
      clearTimeout(analyserOff.current);
      analyserOff.current = window.setTimeout(() => (viewRef.current !== "channel" || document.hidden) && engine.setAnalysing(false), 1500);
      return channel ? engine.channelSpectrum(channel.key, channel.afterEq, bands) : engine.spectrum(bands);
    },
    searchHeadphones: async (query) => {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      return (await p.autoEq.index()).filter((e) => words.every((w) => e.name.toLowerCase().includes(w))).slice(0, 20).map((e) => e.name);
    },
    useCorrection: async (name) => {
      if (!editing) return false;
      if (name === null) return applyCorrection(editing.id, null), true;
      const entry = (await p.autoEq.index()).find((e) => e.name === name);
      if (entry && !(await downloadCorrection(editing.id, entry))) throw new Error("not applied: another correction was chosen for that output meanwhile, or the output was removed");
      return !!entry;
    },
    mic: async () => {
      const list = (await p.mic.listMics().catch(() => [])).filter((d) => !isCable(d));
      return { cable: !!cableId, cableName, on: mic.on, running: micStatus.running, error: micStatus.error, device: list.find((d) => d.id === micInUse)?.name ?? null, devices: list.map((d) => d.name), strength, evenOut: mic.evenOut, eq: mic.eq };
    },
    setMic: (change) => {
      if (change.eq) remember("mic", { presetName: "", preset: now.current.settings.mic.eq }, true);
      setMicSettings((m) => ({ ...m, ...change }));
    },
    micSpectrum: async (bands) => {
      p.mic.setAnalysing(true);
      clearTimeout(micAnalyserOff.current);
      micAnalyserOff.current = window.setTimeout(() => (viewRef.current !== "mic" || document.hidden) && p.mic.setAnalysing(false), 1500);
      return p.mic.spectrum(bands);
    },
  };
  useEffect(() => {
    const version = p.info.about().then((a) => a.version, () => "unknown");
    const answer = async (message: string) => {
      const known = await version; // before the state is looked at, not after
      return createAgent(agentHost.current, known)(message);
    };
    const stop = p.agent.subscribe(answer);
    return () => void stop.then((unsubscribe) => unsubscribe());
  }, [p.agent, p.info]);
  useEffect(() => {
    setAgentError(undefined);
    p.agent.setEnabled(agentOn && !!agentToken, agentToken).then(setAgentUrl, (e) => (setAgentUrl(null), setAgentError(String(e))));
  }, [p.agent, agentOn, agentToken]);

  const statusHead = status.state === "running" ? (past ? "Playing, EQ not heard" : eqOff ? "Playing, EQ off" : "Playing on") : status.state === "reconnecting" ? "Reconnecting" : "Playback stopped";
  const wontOpen = Object.keys(outputsRefused).map(nameOf)[0];
  const outputProblem = status.state !== "reconnecting" ? null : wontOpen ? `${OS} won't open ${wontOpen}` : status.error;
  const statusLine = status.state === "running" ? nameOf(status.output) : outputProblem ? outputProblem : !virtual ? (outputList.known ? "Finish setup" : `Waiting for ${OS}`) : outputs.length ? "Press Start in Devices" : "Pick your outputs to start";
  // Playing, but on second best: the better output is there and Windows won't open it.
  const notOpening = status.state === "running" ? wontOpen : undefined;
  const charge = status.state === "running" ? batteryOf(status.output) : null;
  const battery = charge === null ? null : `Battery ${Math.round(charge * 100)} %`;
  // Its own button: the voice still goes out, as silence.
  const micMuted = !!headset?.online && !!headset.micMuted && !!headset.model && !!micName?.includes(headset.model.replace(/ Wireless$/, ""));
  const micState = !mic.on ? "off" : micStatus.why === "off" ? "waiting" : micStatus.error ? "error" : "on";
  const openChannel = (key: string) => {
    setEditingKey(key);
    setView("channel");
  };
  const toDevices = () => {
    setOpenCorrection(editing?.id);
    setView("devices");
  };
  /** The presets, and the way back from the last change to them. */
  const shelf = (key: string) => ({
    builtin: BUILTIN,
    hideBuiltin,
    library,
    current: (mixer[key] ?? DEFAULT_CHANNEL).presetName,
    lost,
    onLost: (back: boolean) => {
      if (back) lost?.restore();
      setLost(null);
    },
  });
  /** The preset menu of a channel: on its page, and as `strip` the short one in the Mixer. */
  const presetPicker = (channel: { key: string; label: string }, strip = false) => {
    const { key } = channel;
    const sound = mixer[key] ?? DEFAULT_CHANNEL;
    return (
      <PresetPicker
        {...shelf(key)}
        label={channel.label}
        onEdit={
          strip
            ? () => {
                setPickerOpen(null);
                openChannel(key);
              }
            : undefined
        }
        open={pickerOpen === key}
        onOpen={(open) => setPickerOpen(open ? key : null)}
        onHideBuiltin={setHideBuiltin}
        onLoad={(named) => loadPreset(key, named)}
        onFlat={() => loadPreset(key, { name: "Flat", preset: FLAT })}
        onSave={(name) => {
          const old = library.find((n) => n.name === name);
          // Saving an edit under its own name is what was asked for; only another sound's name takes something away.
          if (old && sound.presetName.replace(/ \(edited\)$/, "") !== name)
            setLost({
              text: `Replaced “${name}”.`,
              restore: () => {
                putPreset(name, old.preset);
                setMixer((now) => ({ ...now, [key]: { ...now[key], presetName: sound.presetName, preset: sound.preset } }));
              },
            });
          else setLost(null);
          putPreset(name, sound.preset);
          setChannel(key, { presetName: name, preset: sound.preset, agent: undefined });
        }}
        onRename={(from, to) => {
          const next = renamePreset(current, from, to);
          setLibrary(next.library);
          setOutputs(next.outputs);
          setRemoved(next.removed);
          setAppPresets(next.appPresets);
          setMixer(next.channels);
          setHeld(next.held);
          setOutputHeld(next.outputHeld);
          const steps = (all: typeof undoSteps) => Object.fromEntries(Object.entries(all).map(([key, list]) => [key, list.map((s) => ({ ...s, sound: renameSound(s.sound, from, to) }))]));
          setUndoSteps(steps);
          setRedoSteps(steps);
          setLost(null); // its way back knows the old name
        }}
        onDelete={(name) => {
          const old = library.find((n) => n.name === name);
          if (!old) return;
          const at = library.indexOf(old);
          const rules = outputs;
          const appRules = appPresets;
          setLibrary(library.filter((n) => n !== old));
          setOutputs(dropRules(outputs, name));
          setRemoved(dropRules(removed, name));
          setAppPresets(Object.fromEntries(Object.entries(appPresets).filter(([, n]) => n !== name)));
          setLost({
            text: `Deleted “${name}”.`,
            restore: () => {
              setLibrary((now) => [...now.slice(0, at), old, ...now.slice(at)]);
              setOutputs((now) => now.map((o) => ({ ...o, presets: rules.find((r) => r.id === o.id)?.presets ?? o.presets })));
              setAppPresets((now) => ({ ...appRules, ...now }));
              setHeld(held); // a game open now still goes back to the sound from before it
            },
          });
        }}
      />
    );
  };
  /** What there is to do with presets besides picking one: at the foot of the channel's page. */
  const presetTools = (channel: { key: string; label: string }) => {
    const { key } = channel;
    return (
      <PresetTools
        key={key}
        {...shelf(key)}
        label={channel.label}
        sound={(mixer[key] ?? DEFAULT_CHANNEL).preset}
        path={{
          spatial: SYSTEM.spatial ? (spatialOf(key)?.format ?? OFF) : null,
          noise: key === "chat" ? (mixer.chat?.noiseRemoval ?? 0) : null,
          evenOut: mixer[key]?.evenOut ?? 0,
          gain: gainOf(key),
          correction: editing?.correction ?? null,
          output: editing ? nameOf(editing.id) : null,
          bypass,
          loud,
        }}
        onImport={async (name, text) => {
          const { preset, skipped } = await engine.parsePreset(text);
          if (!preset.bands.length && !preset.preampDb) throw new Error(skipped.length ? `FreeSeries has none of the filters in that text (${[...new Set(skipped)].join(", ")}).` : "There is no EQ in that text.");
          const named = { name: freeName(now.current.settings.library, name), preset };
          loadPreset(key, named);
          setLibrary((old) => [...old, named]); // a file someone went to get is theirs to keep
          return skipped;
        }}
        sonar={p.sonar}
        onAdd={(found) => {
          let next = library;
          for (const { name, preset } of found) next = [...next, { name: freeName(next, name), preset }];
          const added = next.slice(library.length);
          setLibrary(next);
          setLost({ text: `Added ${added.length === 1 ? `“${added[0].name}”` : `${added.length} presets`} from Sonar.`, restore: () => setLibrary((now) => now.filter((n) => !added.includes(n))) });
        }}
        onDevices={toDevices}
        device={activeId ? { name: nameOf(activeId), rule: outputs.find((o) => o.id === activeId)?.presets?.[key] ?? null } : null}
        onRule={(name) => activeId && setRule(activeId, key, name)}
        apps={{
          open: openApps && openApps.filter((app) => channelOfApp(app) === key),
          rules: [...new Set([...Object.keys(appPresets), ...Object.keys(appSpatial)])].filter((app) => channelOfApp(app) === key).map((app) => ({ app, preset: appPresets[app] ?? null, spatial: appSpatial[app] ?? null })),
          formats: spatialOf(key)?.available ?? [],
        }}
        onAppRule={setAppRule}
        onCompare={(a, b) => startComparison(key, a, b)}
      />
    );
  };

  const navButton = (to: View, label: React.ReactNode, extra?: { current?: boolean; detail?: string; color?: string; icon?: keyof typeof NAV_ICONS; /** The detail is something to act on. */ news?: boolean; onClick?(): void }) => (
    <button
      key={typeof label === "string" ? label : to}
      className="nav"
      aria-current={(extra?.current ?? view === to) ? "page" : undefined}
      onClick={extra?.onClick ?? (() => setView(to))}
    >
      {extra?.icon && (
        <svg className="nav-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d={NAV_ICONS[extra.icon]} />
        </svg>
      )}
      {extra?.color && <i className="swatch" style={{ background: extra.color }} aria-hidden="true" />}
      <span className="nav-label">{label}</span>
      {extra?.detail && <small className={extra.news ? "is-news" : undefined}>{extra.detail}</small>}
    </button>
  );

  return (
    <div className={`window${SYSTEM.windowButtons ? "" : " is-mac"}`}>
      <aside className="sidebar">
        <h1 className="brand" data-tauri-drag-region>
          FreeSeries
          {import.meta.env.DEV && <small>dev</small>}
        </h1>
        <div className="codes" aria-hidden="true" data-tauri-drag-region>
          {(channels.length ? channels : [{ key: "main" }]).map((c) => (
            <i key={c.key} style={{ background: channelColor(c.key) }} />
          ))}
        </div>
        <nav className="nav-primary" aria-label="Pages">
          {navButton("mixer", "Mixer", { icon: "mixer" })}
          {channels.map((c) =>
            navButton("channel", c.label, {
              current: view === "channel" && c === editingChannel,
              detail: mixer[c.key]?.muted ? "Muted" : eqOff ? "EQ off" : (mixer[c.key] ?? DEFAULT_CHANNEL).presetName.replace(/ \(edited\)$/, "*"),
              color: channelColor(c.key),
              onClick: () => openChannel(c.key),
            }),
          )}
          {navButton("mic", "Mic", { detail: !cableId ? undefined : micState !== "on" ? micState : micStatus.running ? shortName(micName ?? "on") : "starting", color: channelColor("mic") })}
          <span className="nav-rule" aria-hidden="true" />
          {navButton("devices", "Devices", { icon: "devices", current: view === "devices" || view === "ear" })}
          {features && navButton("plugins", "Plugins", { icon: "plugins" })}
        </nav>
        <nav className="nav-secondary" aria-label="App">
          {navButton("settings", "Settings", { icon: "settings", detail: newer ? "Update" : undefined, news: true, current: view === "settings" || UNDER_SETTINGS.has(view) })}
        </nav>
        <button className={`status${notOpening ? " status-alert" : ""}`} onClick={() => (setPastSeen(false), setView(!virtual && outputList.known ? "setup" : past ? "mixer" : "devices"))} title={past ? "Windows plays past FreeSeries. The Mixer has the button that changes it." : notOpening ? `${statusLine}. ${notOpening} won't open` : statusLine}>
          <span className="cap">
            <span className={`status-dot is-${status.state === "running" && (eqOff || past) ? "bypassed" : status.state}`} />
            {statusHead}
          </span>
          <b>{statusLine}</b>
          {notOpening ? <small>Won't open: {notOpening}</small> : battery && <small>{battery}</small>}
        </button>
        {/* The voice has a state of its own: it goes out whether or not anything is playing. Off, it says so in the same place. */}
        {!mic.on && cableId && micInUse && (
          <button className="status" onClick={() => setView("mic")} title={`Apps that use ${cableName} hear silence`}>
            <span className="cap">
              <span className="status-dot is-offline" />
              Mic off
            </span>
            <b>{cableName} is silent</b>
          </button>
        )}
        {mic.on && cableId && (
          <button className={`status${micStatus.error ? " status-alert" : ""}`} onClick={() => setView("mic")} title={micFails?.long ?? `Going out as ${cableName}: ${micName}`}>
            <span className="cap">
              <span className={`status-dot is-${micLive && !micStatus.error ? (micMuted ? "bypassed" : "running") : "reconnecting"}`} />
              {micState === "waiting" ? "Mic waiting" : micStatus.error ? "Mic failed" : micLive ? (micMuted ? "Muted on the headset" : "Mic live") : "Mic starting"}
            </span>
            {micFails ? <small>{micFails.short}</small> : <b>{shortName(micName ?? "")}</b>}
          </button>
        )}
      </aside>

      <main className="main">
        <header className="toolbar" data-tauri-drag-region>
          <h2 className="toolbar-title" data-tauri-drag-region>
            {view === "channel" && editingChannel ? (
              <>
                <i className="swatch" style={{ background: channelColor(editingChannel.key) }} aria-hidden="true" />
                {editingChannel.label}
              </>
            ) : (
              TITLES[view]
            )}
          </h2>
          {/* Nothing here during a blind test: a preset, bypass or level change would spoil it. */}
          {view === "channel" && editingChannel && !comparison && (
            <>
              {presetPicker(editingChannel)}
              <span className="toolbar-scope">All channels</span>
              <div className="segmented" role="radiogroup" aria-label="EQ, every channel" title="Every channel: the EQ and the headphone correction">
                {[false, true].map((off) => (
                  <button
                    key={String(off)}
                    role="radio"
                    aria-checked={bypass === off}
                    onClick={() => setBypass(off)}
                  >
                    {off ? "EQ off" : "EQ on"}
                  </button>
                ))}
              </div>
              <div className="segmented" role="radiogroup" aria-label="Level, every channel">
                {[false, true].map((on) => (
                  <button
                    key={String(on)}
                    role="radio"
                    aria-checked={loud === on}
                    title={on ? "Every channel: full level, a limiter turns the loudest moments down" : "Every channel: turned down by its preamp to make room for the boosts"}
                    onClick={() => {
                      setLoud(on);
                      engine.setLoud(on);
                    }}
                  >
                    {on ? "Loud" : "Headroom"}
                  </button>
                ))}
              </div>
            </>
          )}
          {view === "mic" && cableId && (
            <label className="toolbar-switch">
              <span className={`cap${micState === "on" && micStatus.running ? " is-live" : ""}`}>
                {micState === "on" && micStatus.running && <i className="swatch" style={{ background: channelColor("mic") }} aria-hidden="true" />}
                {micState === "on" && micStatus.running ? (micMuted ? "Muted on the headset" : `Live in ${cableName}`) : micState === "waiting" ? "Waiting for the headset" : micState === "error" ? "Mic failed" : micState === "on" ? "Starting" : "Mic off"}
              </span>
              <input type="checkbox" role="switch" className="switch" aria-label="Mic on" checked={mic.on} disabled={!micInUse} onChange={(e) => setMicSettings((m) => ({ ...m, on: e.target.checked }))} />
            </label>
          )}
          {/* A Mac window has its own, over the brand. */}
          {SYSTEM.windowButtons && (
            <div className="window-controls">
              <button onClick={p.win.minimize} aria-label="Minimize">
                <svg viewBox="0 0 10 10"><path d="M1 5h8" /></svg>
              </button>
              <button onClick={p.win.toggleMaximize} aria-label="Maximize">
                <svg viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" /></svg>
              </button>
              <button className="is-close" onClick={p.win.close} aria-label="Close to tray" title="Close to tray. Audio keeps running.">
                <svg viewBox="0 0 10 10"><path d="M1.5 1.5l7 7m0-7l-7 7" /></svg>
              </button>
            </div>
          )}
        </header>

        {unreadable !== null && (
          <p className="notice main-notice" role="status">
            <span>{unreadableFile.error ?? (unreadableFile.path ? `Saved as ${unreadableFile.path}` : "Your settings couldn't be read, so FreeSeries started fresh. The old ones are still here.")}</span>
            {!unreadableFile.path && (
              <button className="link" onClick={() => p.files.save("FreeSeries settings, unreadable.txt", unreadable).then((path) => setUnreadableFile({ path }), (e) => setUnreadableFile({ error: String(e) }))}>
                Save them to Downloads
              </button>
            )}
            <button className="link" onClick={() => (settings.dismissUnreadable(), setUnreadable(null))}>
              Dismiss
            </button>
          </p>
        )}

        {view === "channel" &&
          (editing && editingChannel && comparison?.channel === editingChannel.key && matchDb ? (
            <BlindTest
              names={[comparison.presets[0].name, comparison.presets[1].name]}
              matchDb={matchDb}
              playing={comparison.playing}
              revealed={comparison.revealed}
              playingAudio={audioOn}
              silent={gainOf(editingChannel.key) === 0 ? editingChannel.label : null}
              onUnmute={sound.muted ? () => setMixer({ ...mixer, [editingChannel.key]: { ...sound, muted: false } }) : undefined}
              accent={channelColor(editingChannel.key)}
              onPlay={(playing) => setComparison({ ...comparison, playing })}
              onReveal={() => setComparison({ ...comparison, revealed: true })}
              onEnd={(keep) => {
                endComparison(keep);
                setTimeout(() => document.querySelector<HTMLElement>(".preset-trigger")?.focus()); // the button pressed is gone
              }}
            />
          ) : editing && editingChannel ? (
            <Equalizer
              preset={sound.preset}
              correction={editing.correction?.preset}
              bypass={bypass}
              accent={channelColor(editingChannel.key)}
              morphKey={`${editingChannel.key}|${sound.presetName.replace(/ \(edited\)$/, "")}`}
              onPreset={applyPreset}
              onUndo={undo(editingChannel.key)}
              onRedo={redo(editingChannel.key)}
              onRevert={revert(editingChannel.key)}
              muted={sound.muted ? { label: editingChannel.label, unmute: () => setMixer({ ...mixer, [editingChannel.key]: { ...sound, muted: false } }) } : undefined}
              spectrum={spectrum}
              onAnalysing={setAnalysing}
              onBrowsePresets={() => setPickerOpen(editingChannel.key)}
              loud={loud}
              onLoud={() => {
                setLoud(true);
                engine.setLoud(true);
              }}
              onEqOn={() => setBypass(false)}
              evenOut={{ value: sound.evenOut ?? 0, onChange: (evenOut) => setChannel(editingChannel.key, { evenOut }) }}
              noise={editingChannel.key === "chat" ? { value: sound.noiseRemoval ?? 0, onChange: (noiseRemoval) => setChannel("chat", { noiseRemoval }), rate: editingChannel.device.sampleRate } : undefined}
              tools={presetTools(editingChannel)}
            />
          ) : (
            <div className="page">
              <p className="hint">Add the headphones or speakers you listen on, then come back to tune them.</p>
              <div className="actions">
                <button className="button button-primary" onClick={() => setView("devices")}>
                  Open Devices
                </button>
              </div>
            </div>
          ))}
        {view === "mixer" && (
          <Mixer
            apps={p.apps}
            list={outputList}
            levels={engine.levels}
            output={editing && { id: activeId ?? editing.id, name: nameOf(activeId ?? editing.id), correction: editing.correction ?? null, playing: activeId !== undefined }}
            headset={headset?.online && headset.model && nameOf(activeId ?? editing?.id ?? "").includes(headset.model.replace(/ Wireless$/, "")) ? headset : undefined}
            channels={channels.map((c) => ({ key: c.key, label: c.label, deviceId: c.device.id, device: !SYSTEM.ownDevice ? "\u00a0" : c.device.name.replace(/ \(.*\)$/, ""), ...(mixer[c.key] ?? DEFAULT_CHANNEL) }))} // the name to look for in an app's device list, where a system without devices of ours has none
            balance={balance}
            balanceWith={other?.key}
            onBalanceWith={setBalanceWith}
            bypass={bypass}
            onEqOn={() => setBypass(false)}
            setup={p.setup}
            onBalance={setBalance}
            onChannel={(key, next) => setMixer({ ...mixer, [key]: next })}
            running={running}
            assignments={assignments}
            refused={Object.keys(misplaced).filter((name) => misplaced[name] >= REFUSED_AFTER)}
            past={past && !pastSeen ? { fix: () => (setSetupError(null), void makeDefault()), close: () => setPastSeen(true) } : null}
            onAssign={(name, key) => {
              setAssignments(({ [name]: _, ...rest }) => (key === "main" ? rest : { ...rest, [name]: key }));
              setMisplaced(({ [name]: _, ...rest }) => rest); // another channel, another try
            }}
            onEdit={openChannel}
            presetPicker={(channel) => presetPicker(channel, true)}
            appPresets={appPresets}
            appSpatial={appSpatial}
            spatial={spatial}
            onSpatial={pickSpatial}
            spatialProblem={spatialProblem}
            onSpatialSeen={() => setSpatialProblem(null)}
            adding={adding}
            onAdd={add}
            setupError={setupError?.what === "cable" ? undefined : setupError?.text}
            onSetupSeen={() => setSetupError(null)}
            spatialTwice={editing && spatialTwice.includes(activeId ?? editing.id)}
            onOutput={toDevices}
          />
        )}
        {view === "plugins" && (
          <Plugins
            headset={features}
            state={headset}
            channels={channels}
            balanceWith={other?.key}
            onBalanceWith={setBalanceWith}
            dial={dialOn}
            onDial={setDialOn}
            display={displayOn}
            onDisplay={setDisplayOn}
            batteryWarning={batteryWarning}
            onBatteryWarning={setBatteryWarning}
            screen={screen}
            onScreen={setScreen}
            headsetSettings={headsetSettings}
            onHeadsetSetting={(key, value) => {
              if (!features) return;
              setHeadsetSettings({ ...headsetSettings, [`${features.model}:${key}`]: value });
              p.headset.set(key, value).catch(() => {});
            }}
          />
        )}
        {view === "settings" && (
          <Settings
            startup={p.startup}
            info={p.info}
            updates={p.updates && { ...updates, look: lookForUpdates, onLook: setLookForUpdates, onNotes: p.updates.openNotes }}
            problems={problems}
            hotkeys={hotkeysOn}
            onHotkeys={setHotkeysOn}
            shortcuts={shortcuts}
            refusedShortcuts={refused}
            onShortcuts={setShortcuts}
            oneChannel={channels.length < 2}
            onRecording={setRecording}
            agent={{ on: agentOn, url: agentUrl, token: agentToken, error: agentError }}
            onAgent={(on) => {
              if (on && !agentToken) setAgentToken(crypto.randomUUID().replace(/-/g, ""));
              setAgentOn(on);
            }}
            backup={{
              replaced: p.replaced,
              onExport: () => p.files.save(`FreeSeries settings ${new Date().toLocaleDateString("sv")}.json`, exportSettings(current)),
              onShow: p.files.show,
              onImport: (text) => p.onReplace(importSettings(text, now.current.settings), now.current.settings),
            }}
            onSetup={() => setView("setup")}
            onLog={() => setView("log")}
            onOpenLogFolder={p.log.openFolder}
          />
        )}
        {view === "setup" && (
          <Setup
            setup={p.setup}
            detected={findVirtualDevice(devices, channelDevices)}
            devices={devices}
            fxSound={devices.some((d) => isFxSounds(d, channelDevices))}
            listening={running && listening ? nameOf(listening) : null}
            playing={status.state === "running"}
            startup={p.startup}
            again={outputs.length > 0}
            onRefresh={readOutputs}
            list={outputList}
            problem={!running || !outputProblem ? null : wontOpen ? `${outputProblem}. Replug it, or pick another one.` : `${outputProblem}. Switch one on, or pick another one.`}
            installing={adding !== null}
            onInstall={(cable) => add("device", cable)}
            cableThere={!!cable}
            cableNeeds={cableNeeds}
            cableError={setupError?.what === "cable" ? setupError.text : null}
            error={setupError?.what === "device" ? setupError.text : undefined}
            onError={(text) => setSetupError(text === null ? null : { what: "device", text })}
            windowsDefault={windowsDefault}
            onWindowsDefault={setWindowsDefault}
            onMakeDefault={() => {
              setSetupError(null);
              void makeDefault();
            }}
            starting={starting}
            onStart={(output) => {
              setStarting(true);
              setStatus({ state: "stopped" }); // what is known is about the output before this one
              // One picked here goes first; the ones that were there stay behind it.
              const change = changeOutputs(outputs, [{ id: output.id, name: output.name }, ...outputs.filter((o) => o.id !== output.id)], removed);
              setOutputs(change.outputs);
              setRemoved(change.removed);
              setChosenOutput(null);
              setRunning(true);
            }}
            onDone={() => setView("mixer")}
          />
        )}
        {view === "log" && <Log entries={entries} problems={problems} onOpenFolder={p.log.openFolder} onBack={() => setView("settings")} />}
        {view === "mic" && (
          <Mic
            mics={mics}
            cable={!!cableId}
            cableName={cableName}
            cableList={outputList}
            list={micList}
            mic={mic}
            inUse={micInUse}
            headsetAway={headsetAway}
            refused={micsRefused}
            status={micStatus}
            level={p.mic.level}
            onMic={(next) => {
              if (next.eq !== mic.eq) remember("mic", { presetName: "", preset: mic.eq });
              setMicSettings(next);
            }}
            onUndoEq={undo("mic")}
            onRedoEq={redo("mic")}
            listenOn={listening ? nameOf(listening) : null}
            alone={alone}
            onRefresh={() => (readOutputs(), readMics())}
            onCableSite={p.mic.openCableSite}
            onInstallCable={() => add("cable")}
            cableNeeds={cable ? "hidden" : cableNeeds}
            onRestart={() => void p.setup.restart().catch((e) => setSetupError({ what: "cable", text: String(e) }))}
            installing={adding !== null}
            cableError={setupError?.what === "cable" ? setupError.text : null}
            spectrum={micSpectrum}
            onAnalysing={setMicAnalysing}
            thirds={p.mic.thirds}
            onTry={setMicTrial}
            muted={micMuted}
          />
        )}
        {view === "devices" && (
          <Devices
            extras={channels.slice(1).flatMap((c) => (c.key === "media" || c.key === "chat" ? [{ key: c.key as ExtraChannel, label: c.label, device: c.device.name }] : []))}
            removing={removing}
            busy={adding !== null || removing !== null}
            onRemoveChannel={removeChannel}
            removeError={setupError && (setupError.what === "media" || setupError.what === "chat") ? setupError.text : null}
            devices={devices}
            detected={findVirtualDevice(devices, channelDevices)}
            source={source}
            outputs={outputs}
            activeId={activeId}
            running={running}
            autoSwitch={autoSwitch}
            onAutoSwitch={setAutoSwitch}
            direct={direct}
            onDirect={setDirect}
            notDirect={notDirect}
            chosen={chosenOutput}
            onChoose={setChosenOutput}
            headsetAway={headsetAway}
            refused={Object.keys(outputsRefused)}
            status={status}
            problem={outputProblem && !wontOpen ? `${outputProblem}. Switch one on, or add another below.` : null}
            channels={channels}
            windowsDefault={windowsDefault}
            onWindowsDefault={setWindowsDefault}
            onMakeDefault={() => (setSetupError(null), void makeDefault())}
            defaultError={setupError?.what === "device" ? setupError.text : null}
            spatialTwice={spatialTwice}
            spatialProblem={spatialProblem}
            onSpatialOff={async () => {
              for (const id of spatialTwice) await switchSpatial(id, OFF);
            }}
            onSource={setSource}
            onOutputs={(next) => {
              const change = changeOutputs(outputs, next, removed);
              setOutputs(change.outputs);
              setRemoved(change.removed);
              if (!next.some((o) => o.id === chosenOutput)) setChosenOutput(null); // added again, it goes where the list says
              if (next.length === 0) setRunning(false); // nothing left to play on
            }}
            onRunning={(next) => {
              setRunning(next);
              if (next) setView("mixer"); // just started: see it play
            }}
            onRefresh={readOutputs}
            list={outputList}
            onSetup={() => setView("setup")}
            setup={p.setup}
            autoEq={p.autoEq}
            onCorrection={applyCorrection}
            onLoadAutoEq={async (id, entry) => void (await downloadCorrection(id, entry))}
            openCorrection={openCorrection}
            onRule={(id, key) => setRule(id, key, null)}
            onEarTest={() => setView("ear")}
          />
        )}
        {view === "ear" && editing && (
          <EarTest
            key={editing.id} // another output took over: its test starts from scratch
            device={nameOf(editing.id)}
            playing={activeId === editing.id}
            correction={bypass ? null : (editing.correction?.name ?? null)}
            last={editing.earTest ?? null}
            onTone={(tone) => void engine.setProbe(tone).catch(() => {})}
            onDone={(points) => {
              const date = new Date().toISOString().slice(0, 10);
              const correction = bypass ? null : (editing.correction?.name ?? null);
              setOutputs((old) => old.map((o) => (o.id === editing.id ? { ...o, earTest: { date, correction, points } } : o)));
            }}
            onSave={putPreset}
            onBack={() => setView("devices")}
            channel={editingChannel ? { label: editingChannel.label, preset: sound.presetName } : null}
            onPresets={() => {
              setView("channel");
              setPickerOpen(editingChannel?.key ?? null);
            }}
          />
        )}
      </main>
    </div>
  );
}
