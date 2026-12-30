// New versions of the app: looked for once a day, installed when the user says so.
import { useEffect, useRef, useState } from "react";

export interface UpdateApi {
  /** The version number of a newer release, or null. */
  check(): Promise<string | null>;
  /** Downloads and installs what `check` found. The app closes and comes back as the new version, so this only ends by failing. */
  install(onProgress: (part: number) => void): Promise<void>;
  /** The release page of what `check` found. */
  openNotes(): Promise<void>;
}

export type UpdateState =
  | { state: "idle" | "checking" | "failed" }
  /** `at`: when that was found out. */
  | { state: "newest"; at: string }
  /** `error`: the last try to install it, in a sentence. */
  | { state: "found"; version: string; error?: string }
  | { state: "installing"; version: string; /** 0 to 1. */ part: number };

const FIRST_LOOK = 20_000; // the start belongs to the audio
const DAY = 86_400_000;
/** Set while an update installs: the version that comes up shows its window, even if this one had started in the tray. */
const UPDATING = "freeseries.updating";

const didntWork = (version: string) => `The update to ${version} didn't work. Your version is still here. Try again, or download it from GitHub.`;
const newest = (): UpdateState => ({ state: "newest", at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });

/**
 * `api` null: a development build, which has no newer version. `look`: check by itself. `running`: this version.
 * `onBack`: the app started over for an update, which worked or didn't.
 */
export function useUpdates(api: UpdateApi | null, look: boolean, running: () => Promise<string>, onBack: (worked: boolean) => void) {
  const [update, setUpdate] = useState<UpdateState>({ state: "idle" });
  const busy = useRef(false);
  const asked = useRef(false); // the shell installs what the last check found, and forgets it when the app starts over

  const check = async (byHand: boolean) => {
    if (!api || busy.current) return;
    busy.current = true;
    if (byHand) setUpdate({ state: "checking" });
    try {
      const version = await api.check();
      asked.current = true;
      // The daily look finding the same one again is no reason to forget that it didn't work.
      setUpdate((old) => (old.state === "found" && old.version === version ? old : version ? { state: "found", version } : newest()));
    } catch {
      if (byHand) setUpdate({ state: "failed" }); // offline at the daily look is nobody's problem
    }
    busy.current = false;
  };

  const install = async () => {
    if (!api || busy.current || update.state !== "found") return;
    busy.current = true;
    let { version } = update;
    let here = 0;
    setUpdate({ state: "installing", version, part: 0 });
    try {
      if (!asked.current) {
        const found = await api.check();
        asked.current = true;
        if (!found) {
          busy.current = false;
          return setUpdate(newest());
        }
        version = found;
      }
      localStorage.setItem(UPDATING, version);
      await api.install((part) => {
        here = part;
        setUpdate({ state: "installing", version, part });
      });
    } catch {
      localStorage.removeItem(UPDATING);
      setUpdate({ state: "found", version, error: here < 1 ? "The download broke off. Check your connection, then press Update again." : didntWork(version) });
      busy.current = false;
    }
  };

  useEffect(() => {
    const wanted = localStorage.getItem(UPDATING);
    if (!api || !wanted) return;
    localStorage.removeItem(UPDATING);
    running().catch(() => wanted).then((version) => {
      if (version !== wanted) setUpdate({ state: "found", version: wanted, error: didntWork(wanted) });
      onBack(version === wanted);
    });
  }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!api || !look) return;
    const first = setTimeout(() => void check(false), FIRST_LOOK);
    const daily = setInterval(() => void check(false), DAY);
    return () => (clearTimeout(first), clearInterval(daily));
  }, [api, look]); // eslint-disable-line react-hooks/exhaustive-deps

  return { update, check: () => check(true), install };
}
