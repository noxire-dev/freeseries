// What the interface says and offers on Windows. `macos.ts` has the same for a Mac; a new system is one more of these.

export const windows = {
  name: "Windows",
  pc: "PC",

  /** The system has spatial sound that can be switched per channel. */
  spatial: true,
  /** SteelSeries Sonar's presets can be read from here. */
  sonar: true,
  /** FreeSeries has a device of its own, which has to be the system's default output for the sound to arrive. */
  ownDevice: true,
  /** The page draws minimize, maximize and close. */
  windowButtons: true,
  /** Control, Option and Command, and their signs. */
  macKeys: false,
  undoKeys: "Ctrl+Z",
  /** Device names say in brackets which one they are: "Headphones (Arctis Nova Pro)". */
  bracketedNames: true,

  /** What apps call the virtual microphone, if it always has the same name. */
  micName: "FreeSeries Mic" as string | null,
  getCable: "Get VB-CABLE",
  cableAbout: "VB-CABLE, by VB-Audio Software, from www.vb-cable.com. VB-CABLE is donationware; all participations are welcome.",
  cableInstall: "Install it, restart Windows, then come back here.",
  cableMissing: "Not there yet. After installing it, Windows has to restart before it shows up.",
  cableFails: { short: "VB-CABLE doesn't open", long: "Mic failed: VB-CABLE doesn't open. Restart Windows, or install VB-CABLE again." },
  micBlocked: { short: "Blocked by Windows", long: "Mic failed: Windows blocks it. In Windows Settings, open Privacy & security, Microphone, and switch on \"Let desktop apps access your microphone\"." },
  micVolume: "Use this, not Windows' slider",
  micOtherEnd: " “FreeSeries Mic Feed” is the cable's other end, not a microphone.",

  start: "Start with Windows",
  tray: "tray",
  trayMenu: "tray menu",
  shortcutsHint: "",
  chatRate: (khz: number) => `FreeSeries Chat runs at ${khz} kHz. Set it to 48 kHz in Windows' Sound settings to use this.`,
  outputHeading: "Your Windows output",
  noMixer: "The mixer shows up once the FreeSeries audio device is installed.",

  setupHeading: "Audio device",
  setupRow: "The FreeSeries audio device",
  setupStep: "Install the FreeSeries audio device",
  setupWhy: "Your apps play into it, and FreeSeries passes the sound on with your EQ. The driver is signed by Microsoft. Windows asks for permission once.",
  setupButton: "Install",
  setupDone: (device: string) => `Installed as ${device}`,

  removing:
    "Quit from the tray first: Windows gets back the output it had before. Then uninstall FreeSeries under Installed apps in Windows Settings. The audio device stays until you remove it too: in Device Manager, under Sound, video and game controllers, uninstall each “FxSound Audio Enhancer”. That is the driver behind the FreeSeries device and its channels.",
  closing:
    "Closing FreeSeries hides it in the tray next to the clock and your audio keeps running. Click the tray icon for the output, the volumes and the mic. Double-click it to open the app. Right-click it for presets, and for Quit, which stops FreeSeries completely.",
  online: " and, if you let it, to ask GitHub for a new version",

  agent: {
    noCable: "VB-CABLE is not installed",
    cable: "VB-CABLE",
    virtualMic: '"FreeSeries Mic"',
  },
};

export type Platform = typeof windows;
