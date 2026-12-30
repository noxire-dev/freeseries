// Presets from SteelSeries Sonar as ours. Its bands use the same formulas as src/eq.rs, Q included, so they come over as they are.

import type { Band, Kind, Preset } from "./api";
import { DB_RANGE, F_MAX, F_MIN, clamp, formatHz } from "./eqmath.ts";

/** A preset as Sonar stores it: `data` is its JSON, `channel` its number for the device. `active`: that channel plays with it. */
export interface SonarRow { name: string; channel: number; data: string; active: boolean }

/** `without`: what it did in Sonar that it won't do here, in words. */
export interface SonarPreset { name: string; from: string; active: boolean; preset: Preset; without: string[] }

const CHANNELS: Record<number, string> = { 1: "Game", 2: "Chat", 4: "Media", 5: "Aux" };
const KINDS: Record<string, Kind> = { peakingEQ: "peak", lowShelving: "lowShelf", highShelving: "highShelf", highPass: "highPass" };
const OTHERS: Record<string, string> = { lowPass: "low pass", notchFilter: "notch" };
/** The three sliders: peaks, a good deal narrower than Sonar draws them (measured on its own filters at 48 kHz). */
const BOOSTS = [["bassBoostState", 80, 2.02], ["voiceClarityState", 2000, 2.84], ["trebleBoostState", 8000, 1.66]] as const;
const FILTERS = 10;

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const round = (v: number) => Math.round(v * 100) / 100;

/** Throws when that is no preset. */
export function readSonar(json: string): { preset: Preset; without: string[] } {
  const data = JSON.parse(json);
  const eq = data?.parametricEQ;
  if (typeof eq !== "object" || eq === null) throw new Error("no EQ in it");
  const bands: Band[] = [];
  const without: string[] = [];
  for (let i = 1; i <= FILTERS && eq.enabled !== false; i++) {
    const f = eq[`filter${i}`];
    if (!f?.enabled || f.type === "byPass") continue;
    const kind = KINDS[f.type];
    const fc = num(f.frequency);
    if (!kind || fc === null) {
      without.push(`a ${OTHERS[f.type] ?? "filter FreeSeries doesn't have"}${fc === null ? "" : ` at ${formatHz(fc)}`}`);
      continue;
    }
    const gainDb = kind === "highPass" ? 0 : clamp(num(f.gain) ?? 0, -DB_RANGE, DB_RANGE);
    if (!gainDb && kind !== "highPass") continue; // does nothing
    bands.push({ kind, fc: Math.round(clamp(fc, F_MIN, F_MAX)), gainDb: round(gainDb), q: round(clamp(num(f.qFactor) ?? 0.71, 0.1, 10)) });
  }
  for (const [key, fc, q] of BOOSTS) {
    const gainDb = data[key]?.enabled ? clamp(num(data[key].value) ?? 0, -DB_RANGE, DB_RANGE) : 0;
    if (gainDb) bands.push({ kind: "peak", fc, gainDb: round(gainDb), q });
  }
  if (data.smartVolume?.enabled) without.push("Smart Volume (Even out loudness does that here)");
  if (data.virtualSurroundState === true) without.push("Sonar's surround");
  return { preset: { preampDb: round(clamp(num(data.generalGain) ?? 0, -DB_RANGE, DB_RANGE)), bands }, without };
}

/** The presets worth offering, and why the others aren't: `flat` change nothing, `mic` are for the microphone, `unreadable` are damaged. */
export function sonarPresets(rows: SonarRow[]): { presets: SonarPreset[]; flat: number; mic: number; unreadable: number } {
  const found = { presets: [] as SonarPreset[], flat: 0, mic: 0, unreadable: 0 };
  for (const { name, channel, data, active } of rows) {
    if (channel === 3) {
      found.mic++;
      continue;
    }
    try {
      const { preset, without } = readSonar(data);
      if (!preset.bands.length && !preset.preampDb) found.flat++;
      else found.presets.push({ name: name.trim().slice(0, 60) || "From Sonar", from: CHANNELS[channel] ?? "Sonar", active, preset, without });
    } catch {
      found.unreadable++;
    }
  }
  return found;
}
