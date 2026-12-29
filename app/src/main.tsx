import React from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";
import App from "./App";
import Flyout from "./Flyout";
import { githubAutoEq, mockAgent, mockFiles, mockFlyout, tauriFiles, tauriFlyout, mockHeadset, mockApps, mockEngine, mockHotkeys, mockInfo, mockLog, mockMic, mockSetup, mockSpatial, mockStartup, mockTray, mockUpdates, mockWindow, tauriAgent, tauriHeadset, tauriApps, tauriEngine, tauriHotkeys, tauriInfo, tauriLog, tauriMic, tauriSetup, tauriSpatial, tauriStartup, tauriTray, tauriUpdates, tauriWindow } from "./api";
import { MAC } from "./platform/index";
import { localSettings } from "./store";
import type { Saved } from "./store";

const inTauri = "__TAURI_INTERNALS__" in window;

/** The app, started over whenever a settings file replaces everything it holds. */
function Root(p: Omit<React.ComponentProps<typeof App>, "replaced" | "onReplace" | "onReplacedSeen">) {
  const [{ run, undo }, setSession] = React.useState<{ run: number; undo?: Saved | null }>({ run: 0 });
  const replace = (next: Saved, before: Saved | null) => {
    p.settings.save(next);
    setSession({ run: run + 1, undo: before });
  };
  return (
    <App
      key={run}
      {...p}
      replaced={undo === undefined ? null : { undo: undo && (() => replace(undo, null)) }}
      onReplace={replace}
      onReplacedSeen={() => setSession({ run })}
    />
  );
}

/** The backends only the app itself needs. There is no Mac release to update from yet. */
async function backends() {
  const [engine, win, log, startup, setup, info, hotkeys, apps, agent, headset, mic, tray, spatial, files, updates] = inTauri
    ? await Promise.all([tauriEngine(), tauriWindow(), tauriLog(), tauriStartup(), tauriSetup(), tauriInfo(), tauriHotkeys(), tauriApps(), tauriAgent(), tauriHeadset(), tauriMic(), tauriTray(), tauriSpatial(), tauriFiles(), import.meta.env.DEV || MAC ? null : tauriUpdates()])
    : [mockEngine(), mockWindow(), mockLog(), mockStartup(), mockSetup(), mockInfo(), mockHotkeys(), mockApps(), mockAgent(), mockHeadset(), mockMic(), mockTray(), mockSpatial(), mockFiles(), MAC ? null : mockUpdates()];
  return { engine, win, log, startup, setup, info, hotkeys, apps, agent, headset, mic, tray, spatial, files, updates };
}

// The panel over the tray icon is a window of its own with nothing but a view of the state in it.
const page = new URLSearchParams(location.search).has("flyout")
  ? <Flyout api={inTauri ? await tauriFlyout() : mockFlyout()} />
  : <Root {...await backends()} autoStart={!(inTauri && import.meta.env.DEV)} autoEq={githubAutoEq()} settings={localSettings()} />;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<React.StrictMode>{page}</React.StrictMode>);
