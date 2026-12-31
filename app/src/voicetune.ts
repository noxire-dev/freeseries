// "Set up my voice": what a few read sentences say about a voice on its microphone, and the settings that follow from it.
import type { Band, Preset } from "./api";
import { clamp, peakDb, totalGainDb } from "./eqmath.ts";

/** The middles of the engine's third-octave bands, 63 Hz to 16 kHz (`Tap::thirds`). */
export const THIRDS = Array.from({ length: 25 }, (_, i) => 1000 * 2 ** ((i - 12) / 3));

/** What reading people sound like, 200 Hz to 6.3 kHz, dB against each other: the median of the 40 readers of LibriSpeech's
 *  test-clean set, measured with `Tap::thirds` on 2026-12-31. Lower than that, a voice's pitch decides. */
const TYPICAL_FROM = 5;
const TYPICAL = [3, 4, 3, 5, 6, 5, 3, 0, -1, -1, -3, -4, -6, -6, -6, -8];

/** How often the voice is looked at, and how much speech is enough. */
export const LOOK_MS = 100;
export const ENOUGH = 80;
/** Speech has to stand out from the room by this much. */
const ABOVE_ROOM_DB = 12;
const QUIETEST_DB = -62;
/** Puts the loud words of the same readers at -15 to -5 dBFS, -11.5 for the middle one: "Good" on the Mic page is -18 to -6. */
const TARGET_DB = -28;

const power = (db: number) => 10 ** (db / 10);
const inDb = (p: number) => 10 * Math.log10(p + 1e-12);
const mean = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;
/** Level of a look, with an EQ on it: 200 Hz to 6.3 kHz counts, a rumbling desk doesn't. */
const levelOf = (look: number[], eq?: Preset) => inDb(look.reduce((sum, db, i) => (THIRDS[i] < 190 || THIRDS[i] > 6500 ? sum : sum + power(db + (eq ? totalGainDb(eq, THIRDS[i]) : 0))), 0));

/** The looks somebody spoke in: louder than the room, which is the quietest it has been so far. */
export function spoken(looks: number[][]): number[][] {
  const levels = looks.map((l) => levelOf(l));
  const room = Math.min(...levels);
  return looks.filter((_, i) => levels[i] > Math.max(QUIETEST_DB, room + ABOVE_ROOM_DB));
}

/** What it sets. */
export interface VoiceSettings {
  volumeDb: number;
  evenOut: number;
  eq: Preset;
}

export interface VoiceTune extends VoiceSettings {
  /** What it does, in words. Empty: the voice was fine. */
  does: string[];
  /** The part of it that the EQ does. */
  words: string[];
  /** Louder than the mic volume goes. */
  tooQuiet: boolean;
}

/** The settings for a voice, from looks taken with volume, evening out and EQ off. */
export function tuneVoice(looks: number[][]): VoiceTune {
  const voice = spoken(looks);
  const average = THIRDS.map((_, i) => inDb(mean(voice.map((l) => power(l[i])))));
  const beside = TYPICAL.map((typical, i) => average[TYPICAL_FROM + i] - typical);
  const range = (from: number, to: number) => mean(beside.filter((_, i) => THIRDS[TYPICAL_FROM + i] > from && THIRDS[TYPICAL_FROM + i] < to));
  const middle = range(380, 4100);
  /** How far a range stands out from the typical voice, dB. */
  const over = (from: number, to: number) => range(from, to) - middle;

  const does: string[] = [];
  const bands: Band[] = [{ kind: "highPass", fc: 80, gainDb: 0, q: 0.71 }]; // below any voice: bumps and hum
  // `least` is about what nine in ten readers stay under: usual differences between people are left alone. And part of the
  // way only: it is meant to stay that person's voice.
  const change = (what: string, dev: number, least: number, most: number, band: Omit<Band, "gainDb">) => {
    if (Math.abs(dev) < least) return;
    bands.push({ ...band, gainDb: Math.round(clamp(-0.6 * dev, -most, most) * 2) / 2 });
    does.push(what);
  };
  const [low, box, nose, clear, sharp] = [over(190, 330), over(390, 640), over(780, 1300), over(2400, 4100), over(4900, 6500)];
  if (low > 0) change("Less boom", low, 5, 6, { kind: "peak", fc: 200, q: 0.7 });
  else change("A fuller voice", low, 7, 3, { kind: "lowShelf", fc: 250, q: 0.71 });
  if (box > 0) change("Less boxy", box, 3.5, 4, { kind: "peak", fc: 500, q: 1 });
  if (nose > 0) change("Less nasal", nose, 3, 4, { kind: "peak", fc: 1000, q: 1.2 });
  change(clear > 0 ? "Less harsh" : "Clearer words", clear, 3.5, 4, { kind: "peak", fc: 3200, q: 1 });
  if (sharp > 0) change("Softer S", sharp, 5, 5, { kind: "peak", fc: 6000, q: 1.4 });
  // Far below, the microphone doesn't pick it up at all, and only its hiss would come up.
  else if (sharp > -16) change("Less muffled", sharp, 5, 3, { kind: "highShelf", fc: 5000, q: 0.71 });

  const words = [...does];
  const shape: Preset = { preampDb: 0, bands };
  const eq: Preset = { preampDb: Math.min(0, -Math.round(peakDb(shape) * 10) / 10) || 0, bands };

  // The same readers move by 13 to 21 dB. What is beyond the middle of that is brought together.
  const levels = voice.map((l) => levelOf(l)).sort((a, b) => a - b);
  const at = (share: number) => levels[Math.floor(share * (levels.length - 1))];
  const evenOut = Math.round(clamp((at(0.95) - at(0.2) - 17) / 10, 0, 0.6) * 10) / 10;
  if (evenOut) does.push("Quiet and loud words closer together");

  // Evening out moves everything towards -18 dBFS as well (`level.rs`), and it comes before the volume.
  const level = inDb(mean(voice.map((l) => power(levelOf(l, eq)))));
  const lift = Math.min((-18 - (inDb(mean(voice.map((l) => power(levelOf(l))))) + 5)) * 0.7 * evenOut, 10 * evenOut);
  const wanted = TARGET_DB - level - lift;
  const volumeDb = Math.round(clamp(wanted, -12, 12) * 2) / 2 || 0;
  if (Math.abs(volumeDb) >= 1) does.unshift(volumeDb > 0 ? "Louder" : "Quieter");
  return { volumeDb, evenOut, eq, does, words, tooQuiet: wanted > 16 };
}
