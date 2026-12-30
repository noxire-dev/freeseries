// Magnitude response of the EQ, for drawing. Mirrors the RBJ biquads in the engine's src/eq.rs;
// the engine stays the source of truth for audio, this only has to draw the same curve.

import type { Band, Preset } from "./api";

export const F_MIN = 20;
export const F_MAX = 20000;
export const DB_RANGE = 18;
const SAMPLE_RATE = 48000;

/** Gain in dB of one band at `freq`. */
export function bandGainDb(band: Band, freq: number): number {
  const a = 10 ** (band.gainDb / 40);
  const w0 = (2 * Math.PI * band.fc) / SAMPLE_RATE;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * band.q);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (band.kind === "peak") {
    [b0, b1, b2, a0, a1, a2] = [1 + alpha * a, -2 * cos, 1 - alpha * a, 1 + alpha / a, -2 * cos, 1 - alpha / a];
  } else if (band.kind === "highPass") {
    [b0, b1, b2, a0, a1, a2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
  } else {
    const s = 2 * Math.sqrt(a) * alpha;
    const sign = band.kind === "lowShelf" ? 1 : -1; // high shelf is the low shelf with cos terms flipped
    b0 = a * (a + 1 - sign * (a - 1) * cos + s);
    b1 = sign * 2 * a * (a - 1 - sign * (a + 1) * cos);
    b2 = a * (a + 1 - sign * (a - 1) * cos - s);
    a0 = a + 1 + sign * (a - 1) * cos + s;
    a1 = sign * -2 * (a - 1 + sign * (a + 1) * cos);
    a2 = a + 1 + sign * (a - 1) * cos - s;
  }
  // |H(e^jw)|^2 for a biquad, evaluated directly.
  const w = (2 * Math.PI * freq) / SAMPLE_RATE;
  const [c1, c2] = [Math.cos(w), Math.cos(2 * w)];
  const num = b0 * b0 + b1 * b1 + b2 * b2 + 2 * (b0 * b1 + b1 * b2) * c1 + 2 * b0 * b2 * c2;
  const den = a0 * a0 + a1 * a1 + a2 * a2 + 2 * (a0 * a1 + a1 * a2) * c1 + 2 * a0 * a2 * c2;
  return 10 * Math.log10(num / den);
}

/** Where a band's point sits: on its own curve at its frequency. A high pass has no gain, there it is the width that moves it. */
export const pointDb = (band: Band): number => (band.kind === "highPass" ? 20 * Math.log10(band.q) : band.gainDb);

export function totalGainDb(preset: Preset, freq: number): number {
  return preset.bands.reduce((sum, b) => sum + bandGainDb(b, freq), preset.preampDb);
}

/** The loudest point of a curve, in dB. Looks at every band's own frequency too: a narrow one fits between two steps. */
export function peakDb(preset: Preset): number {
  return Math.max(...[...PEAK_FREQS, ...preset.bands.map((b) => clamp(b.fc, F_MIN, F_MAX))].map((hz) => totalGainDb(preset, hz)));
}

/** Log-spaced frequencies across the audible range. */
export function frequencies(count: number): number[] {
  return Array.from({ length: count }, (_, i) => F_MIN * (F_MAX / F_MIN) ** (i / (count - 1)));
}

const PEAK_FREQS = frequencies(120);

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A typed value, in the shapes the fields show: "1200", "1.2k", "2.5 kHz", "−4.0 dB". Null: not a number (yet). */
export function parseValue(text: string): number | null {
  const found = text.trim().replace("\u2212", "-").replace(",", ".").match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*(k)?\s*(?:hz|db)?$/i);
  return found ? Number((Number(found[1]) * (found[2] ? 1000 : 1)).toFixed(4)) : null;
}

export function formatHz(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2).replace(/\.?0+$/, "")} kHz` : `${Math.round(hz)} Hz`;
}

export function formatDb(db: number): string {
  return `${db > 0 ? "+" : db < 0 ? "−" : ""}${Math.abs(db).toFixed(1)} dB`;
}

/** A headphone correction with a sound preset on top: all bands in series, preamps added. */
export function combine(correction: Preset | undefined, sound: Preset): Preset {
  if (!correction) return sound;
  return { preampDb: Math.round((correction.preampDb + sound.preampDb) * 10) / 10, bands: [...correction.bands, ...sound.bands] };
}

const CODES = { peak: "PK", lowShelf: "LSC", highShelf: "HSC", highPass: "HPQ" } as const;

/** Equalizer APO / AutoEq `ParametricEQ.txt` text, so presets travel to and from Peace, Equalizer APO and AutoEq. */
export function formatPreset(preset: Preset): string {
  const lines = preset.bands.map((b, i) => `Filter ${i + 1}: ON ${CODES[b.kind]} Fc ${Math.round(b.fc)} Hz${b.kind === "highPass" ? "" : ` Gain ${b.gainDb.toFixed(1)} dB`} Q ${b.q.toFixed(2)}`);
  return [`Preamp: ${preset.preampDb.toFixed(1)} dB`, ...lines].join("\n") + "\n";
}

/**
 * How loud a curve makes pink noise, in dB against no EQ: roughly what music does, weighted the way
 * BS.1770 (LUFS) weights it: a gentle high-pass below 100 Hz and +4 dB above 2 kHz. `loud`: the
 * engine plays without a negative preamp (see eq::Eq::set_loud).
 */
export function loudnessDb(preset: Preset, loud = false): number {
  const played = loud ? { ...preset, preampDb: Math.max(0, preset.preampDb) } : preset;
  let weighted = 0;
  let total = 0;
  for (const hz of frequencies(200)) {
    // Equal power per log step is pink noise. The K-weighting: RLB high-pass (38 Hz, Q 0.5) and the +4 dB shelf.
    const f2 = hz * hz;
    const highPass = (f2 * f2) / ((38 * 38 - f2) ** 2 + (hz * 38 * 2) ** 2);
    const w = highPass * 10 ** (bandGainDb({ kind: "highShelf", fc: 1681, gainDb: 4, q: 0.71 }, hz) / 10);
    weighted += w * 10 ** (totalGainDb(played, hz) / 10);
    total += w;
  }
  return 10 * Math.log10(weighted / total);
}

/** dB to turn each of two presets by so they play equally loud: the louder one comes down, never up. */
export function levelMatch(a: Preset, b: Preset, loud: boolean): [number, number] {
  const [la, lb] = [loudnessDb(a, loud), loudnessDb(b, loud)];
  const quiet = Math.min(la, lb);
  return [quiet - la, quiet - lb];
}
