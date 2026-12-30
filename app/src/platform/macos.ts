// What the interface says and offers on a Mac. What each entry means is in `windows.ts`.
import type { Platform } from "./windows.ts";

export const macos: Platform = {
  name: "macOS",
  pc: "Mac",

  spatial: false,
  sonar: false,
  ownDevice: false,
  directOutput: false,
  windowButtons: false,
  macKeys: true,
  undoKeys: "⌘Z",
  redoKeys: "⇧⌘Z",
  bracketedNames: false, // brackets are part of the name someone gave it

  micName: null, // apps show the cable's own name
  bringsCable: false,
  getCable: "Get BlackHole",
  cableAbout: "BlackHole, by Existential Audio, from existential.audio/blackhole. The 2ch version is all it takes, and it is free. VB-Cable works too.",
  cableInstall: "Install it, restart the Mac if it asks for that, then come back here.",
  cableMissing: "Not there yet. Restart the Mac if you have installed it already.",
  cableFails: { short: "The cable doesn't open", long: "Mic failed: the virtual cable doesn't open. Restart the Mac, or install the cable again." },
  micBlocked: { short: "Blocked by macOS", long: "Mic failed: macOS blocks it. In System Settings, open Privacy & Security, Microphone, and switch on FreeSeries." },
  micVolume: "How loud apps hear you",
  micOtherEnd: "",

  start: "Start at login",
  tray: "menu bar",
  trayMenu: "menu bar",
  shortcutsHint: " A MacBook keyboard needs Fn for the F keys.",
  chatRate: (khz) => `Chat runs at ${khz} kHz. Set your output to 48 kHz in Audio MIDI Setup to use this.`,
  outputHeading: "Your apps",
  noMixer: "The mixer shows up once macOS lets FreeSeries hear your apps. Settings, Open setup asks for that.",

  setupHeading: "Setup",
  setupRow: "Permission to hear your apps, and your output",
  setupStep: "Let FreeSeries hear your apps",
  setupWhy: "FreeSeries picks up what your apps play and passes it on with your EQ. macOS calls that System Audio Recording and asks you once. FreeSeries doesn't keep any of the sound.",
  setupButton: "Allow",
  setupDone: () => "Allowed",

  removing:
    "Switch off “Start at login” above and quit from the menu bar: macOS plays your apps by itself again. Then move FreeSeries from Applications to the Trash. A virtual cable you installed for the mic stays until you remove it too.",
  closing:
    "Closing the window leaves FreeSeries in the menu bar and your audio keeps running. Click its icon there for the output, the volumes and the mic. Right-click it to open the app, for presets, and for Quit, which stops FreeSeries completely.",
  online: "",

  agent: {
    noCable: "no virtual cable (BlackHole or VB-Cable) is installed",
    cable: "a virtual cable like BlackHole",
    virtualMic: "a virtual cable the person installed, like BlackHole 2ch",
  },
};
