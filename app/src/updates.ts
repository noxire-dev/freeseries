// New versions of the app: looked for once a day, installed when the user says so.
import { useEffect, useRef, useState } from "react";

export interface UpdateApi {
  /** The version number of a newer release, or null. */
  check(): Promise<string | null>;
  /** Downloads and installs what `check` found. The app closes and comes back as the new version, so this only ends by failing. */
  install(onProgress: (part: number) => void): Promise<void>;
  openNotes(version: string): Promise<void>;
}

export type UpdateState =
  | { state: "idle" | "checking" }
  /** `at`: when that was found out. */
  | { state: "newest"; at: string }
  | { state: "found"; version: string; error?: string }
  | { state: "installing"; version: string; /** 0 to 1. */ part: number }
  | { state: "failed"; error: string };

const FIRST_LOOK = 20_000; // the start belongs to the audio
const DAY = 86_400_000;
/** Set while an update installs: the version that comes up shows its window, even if this one had started in the tray. */
const UPDATING = "freeseries.updating";

const said = (e: unknown) => String((e as Error)?.message ?? e);

/** `api` null: a development build, which has no newer version. `look`: check by itself. */
export function useUpdates(api: UpdateApi | null, look: boolean, onUpdated: () => void) {
  const [update, setUpdate] = useState<UpdateState>({ state: "idle" });
  const busy = useRef(false);

  const check = async (byHand: boolean) => {
    if (!api || busy.current) return;
    busy.current = true;
    if (byHand) setUpdate({ state: "checking" });
    try {
      const version = await api.check();
      setUpdate(version ? { state: "found", version } : { state: "newest", at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });
    } catch (e) {
      if (byHand) setUpdate({ state: "failed", error: said(e) }); // offline at the daily look is nobody's problem
    }
    busy.current = false;
  };

  const install = async () => {
    if (!api || busy.current || update.state !== "found") return;
    busy.current = true;
    const { version } = update;
    setUpdate({ state: "installing", version, part: 0 });
    localStorage.setItem(UPDATING, version);
    try {
      await api.install((part) => setUpdate({ state: "installing", version, part }));
    } catch (e) {
      localStorage.removeItem(UPDATING);
      setUpdate({ state: "found", version, error: said(e) });
      busy.current = false;
    }
  };

  useEffect(() => {
    if (!api || !localStorage.getItem(UPDATING)) return;
    localStorage.removeItem(UPDATING);
    onUpdated();
  }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!api || !look) return;
    const first = setTimeout(() => void check(false), FIRST_LOOK);
    const daily = setInterval(() => void check(false), DAY);
    return () => (clearTimeout(first), clearInterval(daily));
  }, [api, look]); // eslint-disable-line react-hooks/exhaustive-deps

  return { update, check: () => check(true), install };
}
