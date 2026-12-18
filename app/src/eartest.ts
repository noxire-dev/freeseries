// The ear test: a 1 kHz reference band, then a band under test, and the person says whether the
// second sounded louder, quieter or the same. A staircase moves the test band until it matches.
// What it took, against what a typical ear takes (ISO 226), is where the headset on these ears
// is weak or strong. Rough by nature: two runs differ by a few dB.

import type { Preset } from "./api";
import { frequencies, totalGainDb } from "./eqmath.ts";

export const EAR_BANDS = [63, 125, 250, 500, 2000, 4000, 6300, 10000];
/** The reference's level, RMS dBFS. Low, so the bass bands have room under the ceiling. */
export const REFERENCE_DB = -50;
/** Mirrors probe::MAX_DB in the engine, which clamps to it anyway. */
export const CEILING_DB = -15;
const FLOOR_DB = -70;
const FIRST_STEP = 6;
const MIN_STEP = 1.5;
const MAX_ANSWERS = 12;

// ISO 226:2003 parameters at its 29 third-octave frequencies.
const F = [20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500];
const AF = [0.532, 0.506, 0.48, 0.455, 0.432, 0.409, 0.387, 0.367, 0.349, 0.33, 0.315, 0.301, 0.288, 0.276, 0.267, 0.259, 0.253, 0.25, 0.246, 0.244, 0.243, 0.243, 0.243, 0.242, 0.242, 0.245, 0.254, 0.271, 0.301];
const LU = [-31.6, -27.2, -23.0, -19.1, -15.9, -13.0, -10.3, -8.1, -6.2, -4.5, -3.1, -2.0, -1.1, -0.4, 0.0, 0.3, 0.5, 0.0, -2.7, -4.1, -1.0, 1.7, 2.5, 1.2, -2.1, -7.1, -11.2, -10.7, -3.1];
const TF = [78.5, 68.7, 59.5, 51.1, 44.0, 37.5, 31.5, 26.5, 22.1, 17.9, 14.4, 11.4, 8.6, 6.2, 4.4, 3.0, 2.2, 2.4, 3.5, 1.7, -1.3, -4.2, -6.0, -5.4, -1.5, 6.0, 12.6, 13.9, 12.3];

/** dB SPL a typical ear needs at the i-th ISO frequency to hear `phon`. */
function iso(i: number, phon: number) {
  const af = 4.47e-3 * (10 ** (0.025 * phon) - 1.15) + (0.4 * 10 ** ((TF[i] + LU[i]) / 10 - 9)) ** AF[i];
  return (10 / AF[i]) * Math.log10(af) - LU[i] + 94;
}

/**
 * How much more level than 1 kHz a typical ear needs at `hz` to hear it as loud, at 60 phon: about
 * a quiet conversation, a guess, since FreeSeries can't know the headset's SPL. Log-interpolated.
 */
export function typicalDb(hz: number): number {
  const at = (i: number) => iso(i, 60) - iso(F.indexOf(1000), 60);
  if (hz <= F[0]) return at(0);
  if (hz >= F[F.length - 1]) return at(F.length - 1);
  const i = F.findIndex((f) => f >= hz);
  if (F[i] === hz) return at(i);
  const t = Math.log(hz / F[i - 1]) / Math.log(F[i] / F[i - 1]);
  return at(i - 1) + t * (at(i) - at(i - 1));
}

export type EarAnswer = "louder" | "quieter" | "same";
/** `deviationDb`: how much more than a typical ear the person needed. Positive: weak there. `limited`: it never matched inside the levels the test may play. */
export interface EarPoint { hz: number; deviationDb: number; limited: boolean }
export interface EarState {
  /** Index into EAR_BANDS; EAR_BANDS.length when done. */
  band: number;
  /** The test band's level now, RMS dBFS. */
  db: number;
  step: number;
  /** Last move: +1 up, -1 down, 0 none yet. */
  last: number;
  reversals: number[];
  answers: number;
  /** Times it wanted past the ceiling or the floor in a row. */
  pinned: number;
  points: EarPoint[];
}

const startBand = (band: number, points: EarPoint[]): EarState => ({
  band,
  db: band < EAR_BANDS.length ? Math.min(CEILING_DB, REFERENCE_DB + typicalDb(EAR_BANDS[band])) : 0,
  step: FIRST_STEP,
  last: 0,
  reversals: [],
  answers: 0,
  pinned: 0,
  points,
});

export const startEar = () => startBand(0, []);

const round = (v: number) => Math.round(v * 2) / 2;

/** The next state after an answer about the second burst. */
export function answer(s: EarState, heard: EarAnswer): EarState {
  const hz = EAR_BANDS[s.band];
  const done = (db: number, limited = false) => startBand(s.band + 1, [...s.points, { hz, deviationDb: round(db - REFERENCE_DB - typicalDb(hz)), limited }]);
  if (heard === "same") return done(s.db);
  const dir = heard === "louder" ? -1 : 1;
  const want = s.db + dir * s.step;
  const pinned = want > CEILING_DB || want < FLOOR_DB ? s.pinned + 1 : 0;
  if (pinned >= 2) return done(s.db, true);
  const reversed = s.last !== 0 && dir !== s.last;
  const reversals = reversed ? [...s.reversals, s.db] : s.reversals;
  const step = reversed ? Math.max(MIN_STEP, s.step / 2) : s.step;
  const answers = s.answers + 1;
  // Settled: it keeps flipping at the smallest step, or the person has had enough tries.
  if (reversals.length >= 4 || answers >= MAX_ANSWERS) {
    const tail = reversals.slice(-2);
    return done(tail.length ? tail.reduce((a, b) => a + b, 0) / tail.length : s.db);
  }
  return { ...s, db: Math.min(CEILING_DB, Math.max(FLOOR_DB, s.db + dir * step)), step, last: dir, reversals, answers, pinned };
}

/**
 * A preset that evens out what the test found: a broad bell at each band, at most 6 dB either way
 * (a rough test shouldn't make a deep correction), under 1 dB left alone, a preamp for the headroom.
 */
export function earPreset(points: EarPoint[]): Preset {
  const bands = points
    .filter((p) => Math.abs(p.deviationDb) >= 1)
    .map((p) => ({ kind: "peak" as const, fc: p.hz, gainDb: Math.max(-6, Math.min(6, p.deviationDb)), q: 1 }));
  const loudest = Math.max(0, ...frequencies(120).map((hz) => totalGainDb({ preampDb: 0, bands }, hz)));
  return { preampDb: -Math.round(loudest * 10) / 10, bands };
}
