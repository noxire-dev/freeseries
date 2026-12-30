import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { About, HeadsetFeatures, HeadsetState, AppsApi, AudioApp, AutoEqApi, AutoEqEntry, Band, Device, SonarApi, InfoApi, Kind, LogEntry, MicSnapshot, Preset, SetupApi, StartupApi, Status } from "./api";
import { unchanged } from "./api";
import { sonarPresets } from "./sonar";
import EqGraph from "./EqGraph";
import { DB_RANGE, F_MAX, F_MIN, clamp, combine, formatDb, formatHz, formatPreset, frequencies, parseValue, peakDb, totalGainDb } from "./eqmath";
import { EXTRA_CHANNELS, channelOfApp, isBroadcast, isCable, isCableInput, isVirtualDevice, micProblem, shortName, straysInto } from "./devices";
import type { ExtraChannel, ListState } from "./devices";
import { EAR_BANDS, REFERENCE_DB, answer, earPreset, startEar } from "./eartest";
import type { EarAnswer, EarPoint } from "./eartest";
import { watch } from "./pace";
import { OS, PC, SYSTEM } from "./platform/index";
import { freeName, reservedName } from "./store";
import type { Correction, NamedPreset, SavedChannel, SavedMic, SavedOutput } from "./store";
import { OFF, spatialLabel, spatialMissing } from "./spatial";
import type { Spatial } from "./spatial";
import { ACTIONS, DEFAULT_SHORTCUTS, readPress, showKeys } from "./shortcuts";
import type { HotkeyAction, Shortcuts } from "./shortcuts";
import type { ScreenMode, ScreenSettings } from "./screen";
import type { UpdateState } from "./updates";

const undoKey = (e: { ctrlKey: boolean; metaKey: boolean }) => (SYSTEM.macKeys ? e.metaKey : e.ctrlKey);
const UNDO = SYSTEM.undoKeys;

const KINDS: { kind: Kind; label: string }[] = [
  { kind: "lowShelf", label: "Low shelf" },
  { kind: "peak", label: "Peak" },
  { kind: "highShelf", label: "High shelf" },
  { kind: "highPass", label: "High pass" },
];

/** A band-table cell: reads like the graph's readout ("+4.0 dB", "2.5 kHz"), edits as a plain number. */
function NumberCell(p: { label: string; value: number; min: number; max: number; step: number; format(v: number): string; onFocus?(): void; onChange(v: number): void; title?: string; /** Goes up when another preset took the place of the one the value is from. */ replaced: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const before = useRef(p.value); // what Escape goes back to
  useLayoutEffect(() => {
    before.current = p.value;
    setDraft(null);
  }, [p.replaced]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (v: number) => p.onChange(Number(clamp(v, p.min, p.max).toFixed(2)));
  return (
    <input
      className="cell"
      type="text"
      inputMode="decimal"
      aria-label={p.label}
      title={p.title}
      value={draft ?? p.format(p.value)}
      onFocus={(e) => {
        before.current = p.value;
        setDraft(String(p.value));
        p.onFocus?.();
        const el = e.target;
        requestAnimationFrame(() => el.select());
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = parseValue(e.target.value);
        if (v !== null) set(v);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        // Both stay in the field, so the keyboard keeps its place. Enter shows what was understood.
        if (e.key === "Enter" || e.key === "Escape") {
          const el = e.currentTarget;
          if (e.key === "Escape" && p.value !== before.current) p.onChange(before.current);
          if (e.key === "Enter") before.current = p.value;
          setDraft(null);
          requestAnimationFrame(() => el.select());
        }
        if (e.key.toLowerCase() === "z" && undoKey(e)) setDraft(null); // the undo below changes the value under it
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        const next = Math.round((p.value + (e.key === "ArrowUp" ? 1 : -1) * p.step * (e.shiftKey ? 10 : 1)) / p.step) * p.step;
        set(next);
        setDraft(String(Number(clamp(next, p.min, p.max).toFixed(2))));
      }}
    />
  );
}

/** "Off", or how much: the reading beside a slider from 0 to 1. */
const share = (value: number) => (value === 0 ? "Off" : `${Math.round(value * 100)} %`);

/** How much of something a channel gets, beside its preamp. */
function Amount(p: { label: string; title: string; value: number; onChange(value: number): void; /** Why it can't be used. */ unavailable?: string }) {
  return (
    <label className={`amount${p.unavailable ? " is-disabled" : ""}`} title={p.unavailable ?? `${p.title} Double-click for off.`}>
      <span className="cap">{p.label}</span>
      <output>{p.unavailable ? "48 kHz only" : share(p.value)}</output>
      <input type="range" min={0} max={1} step={0.05} aria-label={p.label} disabled={!!p.unavailable} value={p.unavailable ? 0 : p.value} onChange={(e) => p.onChange(e.target.valueAsNumber)} onDoubleClick={() => p.onChange(0)} />
    </label>
  );
}

/** The button just used is about to disappear with its row: the keyboard goes on to the next one, or to `fallback`. */
function focusNext(list: Element | null, fallback: string) {
  requestAnimationFrame(() => ((list?.isConnected && list.querySelector<HTMLElement>("button")) || document.querySelector<HTMLElement>(fallback))?.focus());
}

const MORPH_MS = 360;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mixLog = (a: number, b: number, t: number) => Math.exp(mix(Math.log(a), Math.log(b), t));

/** The band doing nothing. A high pass has no gain to take away: it goes below what anyone hears. */
const gone = (band: Band): Band => (band.kind === "highPass" ? { ...band, fc: 5 } : { ...band, gainDb: 0 });

/** Blend between two presets. A band that exists on one side only grows from, or shrinks to, nothing. */
function blend(from: Preset, to: Preset, t: number): Preset {
  const count = Math.max(from.bands.length, to.bands.length);
  const bands = Array.from({ length: count }, (_, i): Band => {
    const a = from.bands[i] ?? gone(to.bands[i]);
    const b = to.bands[i] ?? gone(from.bands[i]);
    return { kind: b.kind, fc: mixLog(a.fc, b.fc, t), gainDb: mix(a.gainDb, b.gainDb, t), q: mixLog(a.q, b.q, t) };
  });
  return { preampDb: mix(from.preampDb, to.preampDb, t), bands };
}

/**
 * What the graph draws. Follows `preset` instantly while the user edits, but when `key` changes
 * (another preset or another output was loaded) the curve travels there, so the change is visible.
 */
function useMorph(preset: Preset, key: string): { shown: Preset; morphing: boolean } {
  const [shown, setShown] = useState(preset);
  const [morphing, setMorphing] = useState(false);
  // An edit doesn't go through `shown`, or it would render the editor twice. `at`: the curve drawn last.
  const state = useRef({ key, at: preset });
  if (morphing) state.current.at = shown;

  // Before the browser paints, or the new curve shows for a frame before it sets off from the old one.
  useLayoutEffect(() => {
    const still = key === state.current.key || matchMedia("(prefers-reduced-motion: reduce)").matches;
    state.current.key = key;
    const from = state.current.at;
    if (still) return void (state.current.at = preset);
    const began = performance.now();
    let frame = 0;
    setShown(from);
    setMorphing(true);
    const end = () => {
      state.current.at = preset;
      setMorphing(false);
    };
    const step = (now: number) => {
      const t = Math.min(1, (now - began) / MORPH_MS);
      if (t < 1) {
        setShown(blend(from, preset, 1 - 2 ** (-10 * t))); // exponential ease-out
        frame = requestAnimationFrame(step);
      } else end();
    };
    frame = requestAnimationFrame(step);
    // A hidden window (freeseries lives in the tray) gets no animation frames, and the engine can
    // switch outputs while it's hidden. The timer makes sure the morph always ends.
    const deadline = setTimeout(() => {
      cancelAnimationFrame(frame);
      end();
    }, MORPH_MS + 80);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(deadline);
      setMorphing(false);
    };
  }, [preset, key]);

  return { shown, morphing };
}

/** The middle (on a log scale) of the widest stretch of spectrum that has no band yet. */
function emptiestFrequency(bands: Band[]): number {
  const marks = [F_MIN, ...bands.map((b) => b.fc).sort((a, b) => a - b), F_MAX];
  let best = { ratio: 0, fc: 1000 };
  for (let i = 1; i < marks.length; i++) {
    const ratio = marks[i] / marks[i - 1];
    if (ratio > best.ratio) best = { ratio, fc: Math.round(Math.sqrt(marks[i] * marks[i - 1])) };
  }
  return bands.length ? best.fc : 1000;
}

const KEYS: Record<string, EarAnswer> = { "1": "quieter", "2": "same", "3": "louder" };

/** How a band came out, in words a person can act on. */
const earWords = (p: EarPoint) =>
  p.limited ? (p.deviationDb > 0 ? "very weak: never matched" : "very strong: never matched") : Math.abs(p.deviationDb) < 1 ? "as expected" : `${formatDb(Math.abs(p.deviationDb)).replace(/^\+/, "")} ${p.deviationDb > 0 ? "weak" : "strong"}`;

/**
 * The ear test: the headset plays a 1 kHz reference band, then a band under test, every two seconds;
 * the person answers until they sound the same. Everything else is silent while it runs.
 */
export function EarTest(p: {
  device: string;
  /** False: audio isn't playing on this output, so nothing can be heard. */
  playing: boolean;
  correction: string | null;
  last: { date: string; correction: string | null; points: EarPoint[] } | null;
  onTone(tone: { hz: number; db: number; referenceDb: number } | null): void;
  onDone(points: EarPoint[]): void;
  onSave(name: string, preset: Preset): void;
  onBack(): void;
  /** The channel a saved result would go on, and what it has now. */
  channel: { label: string; preset: string } | null;
  /** Open that channel's preset menu. */
  onPresets(): void;
}) {
  const [test, setTest] = useState<ReturnType<typeof startEar> | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const running = test !== null && test.band < EAR_BANDS.length;
  const tone = running ? `${EAR_BANDS[test.band]}|${test.db}` : null;
  const onTone = useRef(p.onTone);
  onTone.current = p.onTone;
  useEffect(() => {
    if (!running) return;
    onTone.current({ hz: EAR_BANDS[test.band], db: test.db, referenceDb: REFERENCE_DB });
  }, [tone]); // eslint-disable-line react-hooks/exhaustive-deps
  // Whatever ends the test (an answer, Stop, leaving the page) gives the audio back.
  useEffect(() => void (!running && onTone.current(null)), [running]);
  useEffect(() => () => onTone.current(null), []);
  // The output stopped halfway: the rest would be answered in silence.
  useEffect(() => void (!p.playing && setTest((t) => (t && t.band < EAR_BANDS.length ? null : t))), [p.playing]);
  // In the tray nobody answers, and the PC would stay silent but for the test.
  useEffect(() => {
    const end = () => document.hidden && setTest((t) => (t && t.band < EAR_BANDS.length ? null : t));
    document.addEventListener("visibilitychange", end);
    return () => document.removeEventListener("visibilitychange", end);
  }, []);
  const reply = useRef((_: EarAnswer) => {});
  reply.current = (heard) => {
    if (!test || !running) return;
    const next = answer(test, heard);
    setTest(next);
    if (next.band >= EAR_BANDS.length) p.onDone(next.points);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => KEYS[e.key] && !(e.target as HTMLElement).closest("input, select, textarea") && reply.current(KEYS[e.key]);
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);

  const points = test && !running ? test.points : p.last?.points;
  const name = `Ear test, ${p.device}`;
  const fix = earPreset(points ?? []);
  const start = () => {
    setSaved(null);
    setTest(startEar());
  };
  return (
    <div className="page ear">
      {running ? (
        <section className="ear-run" aria-live="polite">
          <p className="cap">
            Band {test.band + 1} of {EAR_BANDS.length} · {formatHz(EAR_BANDS[test.band])}
          </p>
          <div className="ear-progress" aria-hidden="true">
            {EAR_BANDS.map((hz, i) => (
              <i key={hz} className={i < test.band ? "is-done" : i === test.band ? "is-now" : ""} />
            ))}
          </div>
          <p className="ear-question">Was the second sound quieter, the same, or louder than the first?</p>
          <div className="ear-answers">
            {(["quieter", "same", "louder"] as const).map((heard, i) => (
              <button key={heard} className="button" onClick={() => reply.current(heard)}>
                {heard === "same" ? "About the same" : `Second was ${heard}`}
                <kbd>{i + 1}</kbd>
              </button>
            ))}
          </div>
          <p className="hint">The pair repeats every two seconds, so take your time. It plays again from the first sound after each answer.</p>
          <div className="actions">
            <button className="button" onClick={() => setTest(null)}>
              Stop
            </button>
          </div>
        </section>
      ) : (
        <>
          {points && (
            <>
              <h2>{test ? "What it found" : `Last run, ${p.last?.date}`}</h2>
              <p className="hint">
                {!fix.bands.length
                  ? "Nothing stands out: the headset sounds even on your ears, so there is nothing to fix."
                  : saved
                    ? `Saved as "${saved}". It plays once you pick it on a channel${p.channel ? `, where it replaces ${p.channel.label}'s ${p.channel.preset}` : ""}.`
                    : "Weak means you needed more of that band than a typical ear does. A preset made from this fills the dips and tames the peaks, at most 6 dB each."}
              </p>
              <div className="actions actions-tight">
                {fix.bands.length > 0 &&
                  (saved && p.channel ? (
                    <button className="button button-primary" onClick={p.onPresets}>
                      Open {p.channel.label} presets
                    </button>
                  ) : (
                    <button className="button button-primary" disabled={!!saved} onClick={() => (p.onSave(name, fix), setSaved(name))}>
                      Save as a preset
                    </button>
                  ))}
                <button className="button" disabled={!p.playing} onClick={start}>
                  Run again
                </button>
                <button className="button button-quiet" onClick={p.onBack}>
                  Back to Devices
                </button>
              </div>
              <ul className="group group-below">
                {points.map((point) => (
                  <li key={point.hz} className="row row-short">
                    <span className="row-title">{formatHz(point.hz)}</span>
                    <span className={`row-detail${Math.abs(point.deviationDb) >= 3 || point.limited ? " is-strong" : ""}`}>{earWords(point)}</span>
                  </li>
                ))}
              </ul>
              <h2>About the test</h2>
            </>
          )}
          <p className="hint">
            The headset plays two bursts of noise: a reference, then a higher or lower band. You say whether the second was quieter, the same or
            louder, until they match. Eight bands, two or three minutes. It measures your headset on your ears, pads and all, against how a typical
            ear hears. Rough by nature: two runs differ by a few dB.
          </p>
          {!p.playing ? (
            <p className="notice">Audio isn't playing on {p.device}. Start it in Devices, then come back.</p>
          ) : (
            <p className="hint">
              Everything else goes quiet while it runs. Set the volume where you usually listen; the reference is soft, so turn it up if you can
              barely hear it. {p.correction ? `${p.correction} stays on, so this measures what is left after it.` : "No headphone correction is on."}
            </p>
          )}
          {!points && (
            <div className="actions">
              <button className="button button-primary" disabled={!p.playing} onClick={start}>
                Start the test
              </button>
              <button className="button button-quiet" onClick={p.onBack}>
                Back to Devices
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** A blind A/B in place of the editor: the curve would give away which is which. */
export function BlindTest(p: {
  names: [string, string];
  /** dB each one is turned by to match the other. */
  matchDb: [number, number];
  playing: 0 | 1;
  revealed: boolean;
  /** False: audio is stopped, so nothing can be heard. */
  playingAudio: boolean;
  /** The channel's name when it is muted or all the way down, so neither can be heard. */
  silent: string | null;
  /** Missing: it isn't muted. */
  onUnmute?(): void;
  accent: string;
  onPlay(i: 0 | 1): void;
  onReveal(): void;
  onEnd(keep: 0 | 1 | null): void;
}) {
  const swap = useRef(() => {});
  swap.current = () => p.onPlay(p.playing ? 0 : 1);
  useEffect(() => {
    // Space swaps from anywhere on the page, the two cards included. On any other button it clicks that button.
    const key = (e: KeyboardEvent) => {
      const at = (e.target as HTMLElement).closest("button, input, select, textarea");
      if (e.key !== " " || (at && !at.matches(".blind-choice"))) return;
      e.preventDefault();
      swap.current();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  const turned = (db: number) => (db < -0.05 ? `turned down ${formatDb(-db).replace(/^\+/, "")} to match` : "at its own level");
  return (
    <div className="page blind" style={{ "--accent": p.accent } as React.CSSProperties}>
      <section className="blind-panel" aria-label="Blind comparison">
        <div className="blind-choices" role="radiogroup" aria-label="Playing">
          {([0, 1] as const).map((i) => (
            <button key={i} role="radio" aria-checked={p.playing === i} className="blind-choice" onClick={() => p.onPlay(i)}>
              <span className="blind-number">{i + 1}</span>
              <span className="blind-name">{p.revealed ? p.names[i] : p.playing !== i ? "\u00a0" : p.silent || !p.playingAudio ? "No sound" : "Playing"}</span>
              {p.revealed && <span className="blind-detail">{turned(p.matchDb[i])}</span>}
            </button>
          ))}
        </div>
        <button className="button button-primary blind-swap" autoFocus onClick={() => swap.current()}>
          Swap to {p.playing ? 1 : 2}
          <kbd>Space</kbd>
        </button>
        <p className="hint">
          {p.playingAudio && p.silent ? (
            p.onUnmute ? (
              <>
                {p.silent} is muted, so neither one can be heard.{" "}
                <button className="link" onClick={p.onUnmute}>
                  Unmute it
                </button>
              </>
            ) : (
              `${p.silent} is turned all the way down in the Mixer, so neither one can be heard.`
            )
          ) : p.playingAudio
            ? "Both play at the same loudness. Listen to the same passage on each and pick the one you'd keep."
            : "Audio is stopped, so neither one can be heard. Start it in Devices."}
        </p>
        <div className="actions">
          <button className="button" onClick={() => p.onEnd(0)}>
            Keep 1
          </button>
          <button className="button" onClick={() => p.onEnd(1)}>
            Keep 2
          </button>
          <button className="button" onClick={() => p.onEnd(null)}>
            Keep neither
          </button>
          {!p.revealed && (
            <button className="button button-quiet" onClick={p.onReveal}>
              Show names
            </button>
          )}
        </div>
        <p className="hint">Keeping one loads it at its own level and shows you which it was. Keeping neither puts your sound back.</p>
      </section>
    </div>
  );
}

export function Equalizer(p: {
  preset: Preset;
  /** The headphone correction under this sound preset, drawn for reference. Not editable here. */
  correction: Preset | undefined;
  bypass: boolean;
  /** The channel's colour. */
  accent: string;
  morphKey: string;
  /** Null while nothing plays. */
  spectrum: (() => Promise<number[] | null>) | null;
  onAnalysing(on: boolean): void;
  onPreset(preset: Preset): void;
  /** Takes the last change back. Null: there is nothing to take back. */
  onUndo: (() => void) | null;
  /** The channel is muted in the Mixer, which this page would otherwise not show. */
  muted?: { label: string; unmute(): void };
  /** Without it (the mic EQ) there is nothing to browse. */
  onBrowsePresets?(): void;
  /** Loud plays presets without their negative preamp. Left out for the mic, which has no such switch. */
  loud?: boolean;
  onLoud?(): void;
  onEqOn?(): void;
  /** Quiet and loud moments brought together. The mic has this on its own page. */
  evenOut?: { value: number; onChange(value: number): void };
  /** Chat's noise removal, and its device's sample rate: it only works at 48 kHz. */
  noise?: { value: number; onChange(value: number): void; rate: number };
}) {
  const { preset } = p;
  // A preset that isn't the last edit's came from elsewhere (the tray, a shortcut, an app's rule, Undo): what was begun
  // on the one before it, a drag or a typed number, ends there.
  const last = useRef({ preset, replaced: 0 });
  if (last.current.preset !== preset) last.current = { preset, replaced: last.current.replaced + 1 };
  const { replaced } = last.current;
  const onPreset = (next: Preset) => {
    last.current = { preset: next, replaced };
    p.onPreset(next);
  };
  // The engine only taps the audio for the analyser while this page is up and somebody can see it.
  useEffect(() => {
    const follow = () => p.onAnalysing(!document.hidden);
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => {
      document.removeEventListener("visibilitychange", follow);
      p.onAnalysing(false);
    };
  }, [p.onAnalysing]);
  const onUndo = useRef(p.onUndo);
  onUndo.current = p.onUndo;
  useEffect(() => {
    // Ctrl+Z anywhere on the page, except where text is typed that has an undo of its own.
    const key = (e: KeyboardEvent) => {
      if (!undoKey(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z" || (e.target as HTMLElement).closest(".text")) return;
      e.preventDefault();
      onUndo.current?.();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  const [selected, setSelected] = useState<number | null>(null);
  const { shown, morphing } = useMorph(preset, p.morphKey);
  useEffect(() => setSelected(null), [p.morphKey]);

  const setBand = (i: number, b: Band) => onPreset({ ...preset, bands: preset.bands.map((old, j) => (j === i ? b : old)) });
  const add = (b: Band) => {
    onPreset({ ...preset, bands: [...preset.bands, b] });
    setSelected(preset.bands.length);
  };
  const remove = (i: number) => {
    onPreset({ ...preset, bands: preset.bands.filter((_, j) => j !== i) });
    setSelected(null);
  };
  // Boosts eat headroom. AutoEq presets ship a negative preamp for exactly this reason.
  // Headroom is about everything that plays: the correction and the sound on top of it.
  const peak = useMemo(() => peakDb(combine(p.correction, preset)), [preset, p.correction]);

  // With more bands than fit, the one picked on the graph comes into view. Sideways only: the page stays put.
  const columns = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = columns.current;
    const th = at?.querySelector<HTMLElement>("th.is-selected");
    if (!at || !th) return;
    const [left, right] = [th.offsetLeft - 14, th.offsetLeft + th.offsetWidth + 14];
    if (left < at.scrollLeft) at.scrollLeft = left;
    else if (right > at.scrollLeft + at.clientWidth) at.scrollLeft = right - at.clientWidth;
  }, [selected]);

  const col = (i: number) => (selected === i ? "is-selected" : undefined);
  const cell = (i: number, what: string, value: number, min: number, max: number, step: number, format: (v: number) => string, set: (v: number) => void) => (
    <td key={i} className={col(i)}>
      <NumberCell label={`Band ${i + 1} ${what}`} value={value} min={min} max={max} step={step} format={format} replaced={replaced} onFocus={() => setSelected(i)} onChange={set} />
    </td>
  );
  const empty = preset.bands.length === 0;

  return (
    <div className="eq" style={{ "--accent-channel": p.accent } as React.CSSProperties}>
      <div className="eq-stage">
        <EqGraph
          preset={morphing ? shown : preset}
          replaced={replaced}
          base={p.correction}
          selected={selected}
          bypass={p.bypass}
          accent={p.accent}
          interactive={!morphing}
          spectrum={p.spectrum}
          onSelect={setSelected}
          onChange={setBand}
          onRemove={remove}
          onAdd={add}
        />
        {preset.bands.length === 0 && !morphing && (
          <p className="graph-empty">
            <span className="cap">Flat · double-click the graph to add a band</span>
            {p.onBrowsePresets && (
              <button className="link" onClick={p.onBrowsePresets}>
                Choose a preset
              </button>
            )}
          </p>
        )}
      </div>

      {/* Always takes its row, so the graph doesn't resize under the pointer mid-drag. */}
      <div className="eq-notice">
        {p.muted ? (
          <p className="notice">
            {p.muted.label} is muted, so nothing here can be heard.
            <button className="link" onClick={p.muted.unmute}>
              Unmute it
            </button>
          </p>
        ) : p.bypass ? (
          <p className="notice">
            The EQ is off for every channel, headphone correction included.
            <button className="link" onClick={p.onEqOn}>
              Turn it on
            </button>
          </p>
        ) : p.onLoud && !p.loud && preset.preampDb <= -1 && peak <= 0.05 ? (
          <p className="hint eq-level">
            Plays {formatDb(-preset.preampDb).replace(/^\+/, "")} quieter so the boosts don't distort. Turn your volume up, or{" "}
            <button className="link" onClick={p.onLoud}>
              switch every channel to Loud
            </button>
            .
          </p>
        ) : peak > 0.05 && !(p.loud && preset.preampDb <= 0) && ( // Loud skips a negative preamp, so there a lower one changes nothing
          <p className="notice">
            Loudest point is {formatDb(peak)} above full scale. The limiter catches it, but loud passages will sound squashed.
            <button className="link" onClick={() => onPreset({ ...preset, preampDb: Math.round((preset.preampDb - peak) * 10) / 10 })}>
              Lower preamp to {formatDb(preset.preampDb - peak)}
            </button>
          </p>
        )}
      </div>

      <div className="bands">
        <div className="bands-scroll" hidden={empty} ref={columns}>
        <table>
          <thead>
            <tr>
              <th scope="row" className="cap">Band</th>
              {preset.bands.map((_, i) => (
                <th key={i} scope="col" className={col(i)}>
                  <span className="band-head">
                    <button className="band-pick" onClick={() => setSelected(i)} aria-pressed={selected === i} aria-label={`Select band ${i + 1}`}>
                      {i + 1}
                    </button>
                    <button className="icon-button is-danger" onClick={() => remove(i)} aria-label={`Remove band ${i + 1}`} title="Remove band">
                      <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
                    </button>
                  </span>
                </th>
              ))}
              <th className="bands-spacer" aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" className="cap">Type</th>
              {preset.bands.map((b, i) => (
                <td key={i} className={col(i)}>
                  <select className="cell" value={b.kind} aria-label={`Band ${i + 1} type`} onFocus={() => setSelected(i)} onChange={(e) => setBand(i, { ...b, kind: e.target.value as Kind, ...(e.target.value === "highPass" && { gainDb: 0, q: 0.71 }) })}>
                    {KINDS.map((k) => (
                      <option key={k.kind} value={k.kind}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                </td>
              ))}
              <td className="bands-spacer" />
            </tr>
            <tr>
              <th scope="row" className="cap">Freq</th>
              {preset.bands.map((b, i) => cell(i, "frequency", b.fc, F_MIN, F_MAX, 1, formatHz, (fc) => setBand(i, { ...b, fc })))}
              <td className="bands-spacer" />
            </tr>
            <tr>
              <th scope="row" className="cap">Gain</th>
              {preset.bands.map((b, i) => b.kind === "highPass" ? <td key={i} className={col(i)}><span className="cell cell-none" title="A high pass has no gain: it takes away what is below its frequency">None</span></td> : cell(i, "gain", b.gainDb, -DB_RANGE, DB_RANGE, 0.1, formatDb, (gainDb) => setBand(i, { ...b, gainDb })))}
              <td className="bands-spacer" />
            </tr>
            <tr>
              <th scope="row" className="cap" title="How narrow the band is: higher touches less around it">Q</th>
              {preset.bands.map((b, i) => cell(i, "width (Q)", b.q, 0.1, 10, 0.01, (q) => q.toFixed(2), (q) => setBand(i, { ...b, q })))}
              <td className="bands-spacer" />
            </tr>
          </tbody>
        </table>
        </div>
        {/* Outside the scrolling columns: these are about the whole curve and stay in reach with ten bands. */}
        <div className="bands-side">
          <div className="bands-actions">
          <button className="button" onClick={() => add({ kind: "peak", fc: emptiestFrequency(preset.bands), gainDb: 0, q: 1.41 })}>
            Add band
          </button>
          <button className="button" disabled={!p.onUndo} onClick={() => p.onUndo?.()} title={`Undo the last change (${UNDO})`}>
            Undo
          </button>
          </div>
          <div className="bands-preamp">
            <span className="cap" title="Turns everything down (or up) before the bands">Preamp</span>
            <NumberCell label="Preamp" title="Turns everything down (or up) before the bands" value={preset.preampDb} min={-DB_RANGE} max={DB_RANGE} step={0.1} format={formatDb} replaced={replaced} onChange={(preampDb) => onPreset({ ...preset, preampDb })} />
          </div>
          {p.evenOut && <Amount label="Even out loudness" title="Lifts what is quiet and turns down what is loud. Stays when you load another preset." {...p.evenOut} />}
          {p.noise && (
            <Amount
              label="Remove noise"
              title="Takes fans, keys and room noise out of the other people's voices."
              {...p.noise}
              unavailable={p.noise.rate === 48000 ? undefined : SYSTEM.chatRate(p.noise.rate / 1000)}
            />
          )}
        </div>
      </div>
      {!empty && <p className="hint eq-help">Drag a point to move a band, scroll over it to change its width, double-click it to remove it. Double-click empty space to add one there. Arrow keys move the point you picked, Delete removes it, {UNDO} undoes.</p>}
    </div>
  );
}

/** A part of the preset menu that is out of the way until it is wanted. Opening one closes the others. `detail`: what is set in it. */
function Fold(p: { title: string; detail?: string; children: React.ReactNode }) {
  return (
    <details className="fold" name="preset-menu">
      <summary>
        <span>{p.title}</span>
        {p.detail && <small>{p.detail}</small>}
        <svg className="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
      </summary>
      <div className="fold-body">{p.children}</div>
    </details>
  );
}

/**
 * The channel's presets, opened from its toolbar: pick one, save the current sound, import, copy.
 * A popover rather than a page, so choosing a sound never takes you away from the curve it changes.
 */
export function PresetPicker(p: {
  /** The channel it belongs to. */
  label: string;
  /** In a Mixer strip: a plain button there, and a menu that floats over the strips. */
  strip: boolean;
  open: boolean;
  onOpen(open: boolean): void;
  builtin: NamedPreset[];
  hideBuiltin: boolean;
  onHideBuiltin(hide: boolean): void;
  library: NamedPreset[];
  current: string;
  sound: Preset;
  onLoad(named: NamedPreset): void;
  onFlat(): void;
  /** Resolves to the codes of the filters it had to leave out. */
  onImport(name: string, text: string): Promise<string[]>;
  sonar: SonarApi;
  /** Adds presets to the library, without loading one. */
  onAdd(presets: NamedPreset[]): void;
  onSave(name: string): void;
  onDelete(name: string): void;
  /** The preset just deleted or replaced. `onLost(true)` brings it back, `onLost(false)` lets it go. */
  lost: { text: string } | null;
  onLost(back: boolean): void;
  onDevices(): void;
  /** The output that is playing and the preset this channel loads whenever it plays. Null: audio is stopped. */
  device: { name: string; rule: string | null } | null;
  onRule(name: string | null): void;
  /** The apps on this channel: the open ones (null: audio is stopped), what each one with a rule loads, and the spatial formats there are to load. */
  apps: { open: string[] | null; rules: { app: string; preset: string | null; spatial: string | null }[]; formats: string[] };
  onAppRule(app: string, rule: { preset?: string | null; spatial?: string | null }): void;
  onCompare(a: NamedPreset, b: NamedPreset): void;
}) {
  const [name, setName] = useState("");
  const all: NamedPreset[] = [{ name: "Flat", preset: { preampDb: 0, bands: [] } }, ...p.builtin, ...p.library];
  // Hidden built-in presets are out of the lists too, but never one that a list has selected.
  const listed = (...selected: string[]) => all.filter((n) => !p.hideBuiltin || !p.builtin.includes(n) || selected.includes(n.name));
  const firstPick = all.find((n) => n.name === p.current.replace(/ \(edited\)$/, ""))?.name ?? "Flat";
  const secondPick = (listed().find((n) => n.name !== firstPick) ?? all.find((n) => n.name !== firstPick)!).name;
  const [pair, setPair] = useState<[string, string]>([firstPick, secondPick]);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [app, setApp] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // In the Mixer it hangs from a narrow strip that scrolls and clips, so it is placed on the window instead.
  useLayoutEffect(() => {
    if (!p.open || !p.strip) return;
    const place = () => {
      const from = trigger.current!.getBoundingClientRect();
      const style = box.current!.style;
      style.left = `${Math.max(12, Math.min(from.left, window.innerWidth - box.current!.offsetWidth - 12))}px`;
      style.top = `${from.bottom + 6}px`;
      style.maxHeight = `${window.innerHeight - from.bottom - 18}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [p.open, p.strip]);
  const close = (refocus = true) => {
    p.onOpen(false);
    p.onLost(false);
    if (refocus) trigger.current?.focus();
  };

  useEffect(() => {
    if (!p.open) return;
    setError(undefined);
    setPair([firstPick, secondPick]);
    (box.current?.querySelector<HTMLElement>(".preset-row.is-current") ?? box.current?.querySelector<HTMLElement>(".preset-row"))?.focus();
    const outside = (e: PointerEvent) => box.current?.contains(e.target as Node) || trigger.current?.contains(e.target as Node) || close(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [p.open]); // eslint-disable-line react-hooks/exhaustive-deps

  const taken = reservedName(name.trim());
  // "hd600 WARM" is the one they already have, not a second preset beside it.
  const existing = p.library.find((n) => n.name.toLowerCase() === name.trim().toLowerCase());
  const base = p.current.replace(/ \(edited\)$/, "");
  const editedOwn = p.current !== base && p.library.some((n) => n.name === base);
  const flat = p.current === "Flat";
  const builtin = p.hideBuiltin ? p.builtin.filter((n) => n.name === base) : p.builtin; // the one in use stays to be seen
  /** What is loaded is a preset as it was saved, so a rule can name it. */
  const saved = p.current === base && (flat || [...p.builtin, ...p.library].some((n) => n.name === base));
  const addable = (p.apps.open ?? []).filter((name) => !p.apps.rules.some((rule) => rule.app === name));
  const onFlat = p.current.replace(/ \(edited\)$/, "") === "Flat";
  const row = (named: NamedPreset, removable: boolean) => {
    const current = p.current.replace(/ \(edited\)$/, "") === named.name;
    return (
      <li key={named.name} className="preset-item">
        <button
          className={`preset-row${current ? " is-current" : ""}`}
          aria-current={current || undefined}
          onClick={() => {
            p.onLoad(named);
            close();
          }}
        >
          <span className="row-title">{named.name}</span>
          <span className="row-detail">
            {current && p.current.endsWith(" (edited)") ? "edited" : named.about ?? `${named.preset.bands.length} ${named.preset.bands.length === 1 ? "band" : "bands"}`}
          </span>
        </button>
        {removable && (
          <button className="icon-button is-danger" onClick={() => p.onDelete(named.name)} aria-label={`Delete ${named.name}`} title="Delete">
            <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
          </button>
        )}
      </li>
    );
  };

  return (
    <div className={`picker-anchor${p.strip ? " is-strip" : ""}`}>
      <button ref={trigger} className="button preset-trigger" aria-label={p.strip ? `Preset for ${p.label}: ${p.current}` : undefined} aria-haspopup="dialog" aria-expanded={p.open} onClick={() => p.onOpen(!p.open)}>
        {!p.strip && <span className="preset-trigger-label">Preset</span>}
        <span className="preset-trigger-name">{p.current}</span>
        <svg className="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
      </button>
      {p.open && (
        // Tabbing out closes it: left open it would cover the page the keyboard is now on.
        <div ref={box} className="popover" role="dialog" aria-label={`Presets for ${p.label}`} onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== trigger.current && close(false)}>
          <ul className="preset-list">
            <li className="preset-item">
              <button
                className={`preset-row${onFlat ? " is-current" : ""}`}
                aria-current={onFlat || undefined}
                onClick={() => {
                  p.onFlat();
                  close();
                }}
              >
                <span className="row-title">Flat</span>
                <span className="row-detail">{onFlat && !flat ? "edited" : "no change"}</span>
              </button>
            </li>
          </ul>
          <h3 className="cap">Yours</h3>
          {p.library.length > 0 ? <ul className="preset-list">{p.library.map((named) => row(named, true))}</ul> : <p className="hint">Nothing saved yet. Tune a curve, then name it below.</p>}
          {p.lost && (
            <p className="notice" role="status">
              {p.lost.text}
              <button key={p.lost.text} className="link" autoFocus onClick={() => (p.onLost(true), trigger.current?.focus())}>
                Undo
              </button>
            </p>
          )}
          {editedOwn && (
            <button className="button" onClick={() => p.onSave(base)}>
              Save changes to “{base}”
            </button>
          )}
          <form
            className="row-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim() || taken) return;
              p.onSave(existing?.name ?? name.trim());
              setName("");
            }}
          >
            <input className="text" placeholder={editedOwn ? "Or save it under a new name" : "Name the current sound"} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} aria-label="Preset name" />
            <button className="button" disabled={!name.trim() || taken}>
              {existing ? "Replace" : "Save"}
            </button>
          </form>
          {existing && (
            <p className="hint" role="status">
              You already have “{existing.name}”. This puts the current sound in its place.
            </p>
          )}
          {taken && (
            <p className="hint" role="status">
              That name belongs to a built-in preset. Add a word, like “{freeName(p.library, `My ${name.trim().replace(/ \(edited\)$/, "")}`)}”.
            </p>
          )}
          <div className="popover-head">
            <h3 className="cap">Built in</h3>
            <button className="link" aria-label={p.hideBuiltin ? "Show built-in presets" : "Hide built-in presets"} title={`Here, in the ${SYSTEM.trayMenu} and for the preset shortcuts`} onClick={() => p.onHideBuiltin(!p.hideBuiltin)}>
              {p.hideBuiltin ? "Show" : "Hide"}
            </button>
          </div>
          {builtin.length > 0 && <ul className="preset-list">{builtin.map((named) => row(named, false))}</ul>}
          <div className="folds">
            <Fold title="When an app opens" detail={p.apps.rules.length ? `${p.apps.rules.length} ${p.apps.rules.length === 1 ? "app" : "apps"}` : undefined}>
              {p.apps.rules.length > 0 && (
                <ul className="app-rules">
                  {p.apps.rules.map(({ app, preset, spatial }) => (
                    <li key={app}>
                      <span className="row-title" title={app}>{app}</span>
                      <button type="button" className="icon-button is-danger" onClick={() => p.onAppRule(app, { preset: null, spatial: null })} aria-label={`Load nothing for ${app}`} title="Load nothing for it">
                        <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
                      </button>
                      {/* One of the two always says something: a rule that loads nothing is no rule. */}
                      <select aria-label={`Preset for ${app}`} value={preset ?? ""} onChange={(e) => p.onAppRule(app, { preset: e.target.value || null })}>
                        <option value="" disabled={!spatial}>Same preset</option>
                        {listed(preset ?? "").map((n) => (
                          <option key={n.name}>{n.name}</option>
                        ))}
                      </select>
                      {SYSTEM.spatial && (
                        <select aria-label={`Spatial sound for ${app}`} value={spatial ?? ""} onChange={(e) => p.onAppRule(app, { spatial: e.target.value || null })}>
                          <option value="" disabled={!preset}>Same spatial</option>
                          {[...new Set([OFF, ...p.apps.formats, ...(spatial ? [spatial] : [])])].map((format) => (
                            <option key={format} value={format}>{spatialLabel(format)}</option>
                          ))}
                        </select>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {addable.length > 0 && saved && (
                <form
                  className="app-rule-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (addable.includes(app)) p.onAppRule(app, { preset: base });
                    setApp("");
                  }}
                >
                  <select aria-label={`App that loads ${base}`} value={addable.includes(app) ? app : ""} onChange={(e) => setApp(e.target.value)}>
                    <option value="" disabled>
                      Choose an app
                    </option>
                    {addable.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                  <button className="button" disabled={!addable.includes(app)}>
                    Load {base}
                  </button>
                </form>
              )}
              <p className="hint">
                {!saved
                  ? "Save this sound as a preset first: an app loads a saved preset."
                  : !p.apps.open
                    ? "Start audio to pick an app."
                    : addable.length > 0 || p.apps.rules.length > 0
                      ? `Closing the app brings back the sound ${p.label} had before.`
                      : `Open the game first. Apps on ${p.label} show up here once they make sound.`}
              </p>
            </Fold>
            <Fold title="On this device" detail={p.device?.rule ? `Loads ${p.device.rule}` : undefined}>
              {!p.device ? (
                <p className="hint">Start audio to give the device it plays on a preset of its own.</p>
              ) : (
                (() => {
                  const on = p.device.rule === base;
                  return (
                    <>
                      <label className={`device-rule${!saved && !on ? " is-disabled" : ""}`}>
                        <span className="row-title">
                          Load {base} whenever {p.device.name} plays
                        </span>
                        <input type="checkbox" role="switch" className="switch" checked={on} disabled={!saved && !on} onChange={(e) => p.onRule(e.target.checked ? base : null)} />
                      </label>
                      <p className="hint">
                        {p.device.rule && !on ? (
                          <>
                            {p.device.name} loads {p.device.rule} now. Switching this on replaces it, or{" "}
                            <button className="link" onClick={() => p.onRule(null)}>
                              stop loading it
                            </button>
                            .
                          </>
                        ) : on && !saved ? (
                          "Your edit stays until another preset loads."
                        ) : saved ? (
                          "To give another device its own preset, press Play here on it in Devices, then come back."
                        ) : (
                          "Save this sound as a preset first: a device loads a saved preset."
                        )}
                      </p>
                    </>
                  );
                })()
              )}
            </Fold>
            <Fold title="Compare two presets blind">
              <form
                className="compare-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const [a, b] = pair.map((n) => all.find((x) => x.name === n));
                  if (a && b && a !== b) p.onCompare(a, b);
                }}
              >
                {[0, 1].map((i) => (
                  <select key={i} aria-label={i ? "Second preset" : "First preset"} value={pair[i]} onChange={(e) => setPair(i ? [pair[0], e.target.value] : [e.target.value, pair[1]])}>
                    {listed(...pair).map((n) => (
                      <option key={n.name}>{n.name}</option>
                    ))}
                  </select>
                ))}
                <button className="button" disabled={pair[0] === pair[1]}>
                  Start
                </button>
              </form>
              {p.current.endsWith(" (edited)") && <p className="hint">Your unsaved edit isn't in these lists. Save it above to compare it.</p>}
              <p className="hint">Plays the two as 1 and 2 in a random order, at the same loudness, so the louder one can't win by being louder.</p>
            </Fold>
            <Fold title="Import or copy">
              <div className="popover-actions">
                <label className="button">
                  Import file
                  <input
                    type="file"
                    accept=".txt,text/plain"
                    className="visually-hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = ""; // so picking the same file again still fires
                      if (!file) return;
                      setError(undefined);
                      file.text().then((text) => p.onImport(file.name.replace(/(\s*ParametricEQ)?\.txt$/i, ""), text)).then(
                        (skipped) => (skipped.length ? setError(`Loaded, without ${skipped.length === 1 ? "one filter" : `${skipped.length} filters`} FreeSeries doesn't have (${[...new Set(skipped)].join(", ")}). It will sound different.`) : close()),
                        (err) => setError(String(err.message ?? err)),
                      );
                    }}
                  />
                </label>
                <button
                  className="button"
                  onClick={() => navigator.clipboard.writeText(formatPreset(p.sound)).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)), (err) => setError(String(err.message ?? err)))}
                >
                  {copied ? "Copied" : "Copy as text"}
                </button>
              </div>
              <p className="hint">
                Files and text in Equalizer APO format, the one Peace and AutoEq use. Your headphones' own correction lives in{" "}
                <button
                  className="link"
                  onClick={() => {
                    close(false);
                    p.onDevices();
                  }}
                >
                  Devices
                </button>
                .
              </p>
            </Fold>
            {SYSTEM.sonar && (
              <Fold title="Import from SteelSeries Sonar">
                <SonarImport api={p.sonar} library={p.library} onAdd={p.onAdd} />
              </Fold>
            )}
          </div>
          {error && <p className="notice" role="status" ref={(el) => el?.scrollIntoView({ block: "nearest" })}>{error}</p>}
        </div>
      )}
    </div>
  );
}

/** The presets someone made in Sonar, to tick and take over. Asks when its fold is opened, not before. */
function SonarImport(p: { api: SonarApi; library: NamedPreset[]; onAdd(presets: NamedPreset[]): void }) {
  const box = useRef<HTMLDivElement>(null);
  /** Null: Sonar isn't on this PC. */
  const [found, setFound] = useState<ReturnType<typeof sonarPresets> | null>();
  const [failed, setFailed] = useState(false);
  const [left, setLeft] = useState<number[]>([]);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const fold = box.current!.closest("details")!;
    const look = () => fold.open && setAsked((n) => n + 1);
    fold.addEventListener("toggle", look);
    return () => fold.removeEventListener("toggle", look);
  }, []);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    setFailed(false);
    p.api.presets().then(
      (rows) => {
        if (!live) return;
        setFound(rows && sonarPresets(rows));
        setLeft([]);
      },
      () => live && setFailed(true),
    );
    return () => void (live = false);
  }, [asked, p.api]);
  // The answer makes the menu longer than what is in sight.
  useEffect(() => void ((failed || found !== undefined) && box.current!.scrollIntoView({ block: "nearest" })), [failed, found]);

  const presets = found?.presets ?? [];
  const owned = presets.map((s) => p.library.some((n) => JSON.stringify(n.preset) === JSON.stringify(s.preset) && (n.name === s.name || n.name.startsWith(`${s.name} `))));
  const picked = presets.filter((_, i) => !owned[i] && !left.includes(i));
  const others = found ? [found.flat && `${found.flat} that change nothing`, found.mic && `${found.mic} for the microphone`, found.unreadable && `${found.unreadable} that can't be read`].filter(Boolean) : [];
  return (
    <div ref={box} className="fold-body sonar">
      {failed ? (
        <p className="notice" role="status">
          Sonar's presets can't be read right now.
          <button type="button" className="link" onClick={() => setAsked(asked + 1)}>
            Try again
          </button>
        </p>
      ) : found === undefined ? (
        <p className="hint" role="status">Looking for your Sonar presets…</p>
      ) : found === null ? (
        <p className="hint" role="status">SteelSeries Sonar isn't on this PC.</p>
      ) : presets.length === 0 ? (
        <p className="hint" role="status">There are no presets of your own in Sonar.</p>
      ) : (
        <>
          <ul className="sonar-list">
            {presets.map((s, i) => (
              <li key={i}>
                <label className={owned[i] ? "is-owned" : undefined}>
                  <input type="checkbox" checked={!owned[i] && !left.includes(i)} disabled={owned[i]} onChange={(e) => setLeft(e.target.checked ? left.filter((n) => n !== i) : [...left, i])} />
                  <span className="row-title" title={s.name}>{s.name}</span>
                  <span className="row-detail">{owned[i] ? "Already here" : `${s.from}${s.active ? ", in use" : ""}`}</span>
                  {s.without.length > 0 && !owned[i] && <small>Comes without {s.without.join(" and ")}</small>}
                </label>
              </li>
            ))}
          </ul>
          {!owned.every(Boolean) && (
            <div className="popover-actions">
              <button type="button" className="button" disabled={!picked.length} onClick={() => p.onAdd(picked.map(({ name, preset }) => ({ name, preset })))}>
                {picked.length ? `Add ${picked.length} to Yours` : "Add to Yours"}
              </button>
              <button type="button" className="button button-quiet" onClick={() => setLeft(picked.length ? presets.map((_, i) => i) : [])}>
                {picked.length ? "Pick none" : "Pick all"}
              </button>
            </div>
          )}
        </>
      )}
      {others.length > 0 && <p className="hint">Not listed: {others.join(", ")}.</p>}
      {presets.length > 0 && <p className="hint">Your own presets and the built-in ones you changed. Sonar keeps its copies.</p>}
    </div>
  );
}

/** The AutoEq search: measured corrections for a headphone model, one of which the output can carry. */
function CorrectionPicker(p: { autoEq: AutoEqApi; current: Correction | null; /** The headset's own name, to start from. */ model: string; onPick(entry: AutoEqEntry): Promise<void> }) {
  const [query, setQuery] = useState(p.model);
  const [index, setIndex] = useState<AutoEqEntry[]>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState<string>();
  useEffect(() => {
    if (query.trim().length < 2 || index) return;
    p.autoEq.index().then(
      (found) => {
        setIndex(found);
        setError(undefined);
      },
      () => setError("Couldn't load the headphone list from GitHub. Check your connection, then type again."),
    );
  }, [query, index, p.autoEq]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = useMemo(
    () => (index && query.trim().length >= 2 ? index.filter((e) => words.every((w) => e.name.toLowerCase().includes(w))).slice(0, 40) : []),
    [index, query],
  );
  return (
    <div className="picker">
      <input className="text text-search" type="search" autoFocus placeholder="Search by model, e.g. AirPods Pro" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search headphones" />
      <p className="hint">Pick the model you wear, not one you like the sound of. If the headset has its own EQ, switch it off or the two stack.</p>
      {error && <p className="notice">{error}</p>}
      {query.trim().length >= 2 && !index && !error && <p className="hint">Loading the headphone list…</p>}
      {index && query.trim().length >= 2 && results.length === 0 && <p className="hint">No model matches “{query}”. Try fewer words.</p>}
      {results.length > 0 && (
        <ul className="group">
          {results.map((entry) => (
            <li key={entry.path} className={`row${p.current?.path === entry.path ? " is-current" : ""}`}>
              <svg className="check" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5 5 9l4.5-5.5" /></svg>
              <span className="row-title">{entry.name}</span>
              <span className="row-detail">{entry.source}</span>
              {p.current?.path === entry.path && loading !== entry.path ? (
                <span className="row-state">In use</span>
              ) : (
                <button
                  className="link"
                  disabled={loading === entry.path}
                  onClick={() => {
                    setLoading(entry.path);
                    setError(undefined);
                    p.onPick(entry)
                      .catch(() => setError("Couldn't download that correction. Check your connection and try again."))
                      .finally(() => setLoading(undefined));
                  }}
                >
                  {loading === entry.path ? "Loading…" : "Use"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Devices in order of preference, for what you listen on and what you talk into: drag a row or use its
 * arrows, pin one to use it whatever the order says, remove it.
 */
function DeviceOrder<T extends { id: string; name: string }>(p: {
  items: T[];
  nameOf(item: T): string;
  stateOf(item: T): "active" | "online" | "offline";
  onItems(items: T[]): void;
  chosen: string | null;
  /** Greyed: it won't be used, because switching is off. */
  unused(item: T): boolean;
  /** The badge on the one in use, and the button that pins another. */
  active: string;
  use: string;
  useTitle: string;
  canUse: boolean;
  onUse(item: T): void;
  onUnpin(): void;
  detail?(item: T): React.ReactNode;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const move = (from: number, to: number) => {
    const next = [...p.items];
    next.splice(to, 0, ...next.splice(from, 1));
    p.onItems(next);
  };
  return (
    <ol className="group" onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node) || setOver(null)}>
      {p.items.map((o, i) => {
        const state = p.stateOf(o);
        const name = p.nameOf(o);
        return (
          <li
            key={o.id}
            className={`row row-draggable${drag === i ? " is-dragging" : ""}${over === i && drag !== null && drag !== i ? (drag < i ? " is-over-below" : " is-over-above") : ""}${p.unused(o) ? " is-unused" : ""}`}
            draggable
            onDragStart={(e) => {
              setDrag(i);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", o.id);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setOver(i);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (drag !== null && drag !== i) move(drag, i);
            }}
            onDragEnd={() => {
              setDrag(null);
              setOver(null);
            }}
          >
            <svg className="grip" viewBox="0 0 10 16" aria-hidden="true">
              <path d="M3 3h.01M7 3h.01M3 8h.01M7 8h.01M3 13h.01M7 13h.01" />
            </svg>
            <span className="row-order">{i + 1}</span>
            <span className={`status-dot is-${state === "active" ? "running" : state}`} role="img" aria-label={state === "active" ? p.active : state} title={state === "offline" ? "Offline" : "Online"} />
            <span className="row-title">
              {name}
              {p.detail?.(o)}
            </span>
            {state === "active" && <span className="badge">{p.active}</span>}
            {o.id === p.chosen ? (
              <button className="link" onClick={p.onUnpin} title="Stop using this one whatever the order says">
                Follow the order
              </button>
            ) : (
              state === "online" && p.canUse && (
                <button className="link" onClick={() => p.onUse(o)} title={p.useTitle}>
                  {p.use}
                </button>
              )
            )}
            <button className="icon-button" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move ${name} up`} title="Prefer this one more">
              <svg viewBox="0 0 12 12"><path d="M2.5 7.5 6 4l3.5 3.5" /></svg>
            </button>
            <button className="icon-button" onClick={() => move(i, i + 1)} disabled={i === p.items.length - 1} aria-label={`Move ${name} down`} title="Prefer this one less">
              <svg viewBox="0 0 12 12"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
            </button>
            <button className="icon-button is-danger" onClick={() => p.onItems(p.items.filter((x) => x.id !== o.id))} aria-label={`Remove ${name}`} title="Remove">
              <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Said in place of anything that a list would have to be there for. */
const NO_LIST = `${OS} doesn't list your sound devices right now. FreeSeries keeps asking. If this stays, restart the ${PC}.`;

const WontOpen = () => <small className="is-problem">{OS} won't open it. Replug it, or switch it off and on.</small>;

export function Devices(p: {
  devices: Device[];
  list: ListState;
  detected: Device | undefined;
  source: string | null;
  outputs: SavedOutput[];
  activeId: string | undefined;
  running: boolean;
  autoSwitch: boolean;
  /** The output picked by hand to play on now, ahead of the order. */
  chosen: string | null;
  onChoose(id: string | null): void;
  /** The headset's model name while it says it is switched off: its output stays listed by Windows, but nothing plays there. */
  headsetAway: string | null;
  /** Listed by Windows, which won't open them. */
  refused: string[];
  status: Status;
  /** Why nothing plays, and what to do about it. Not for an output that won't open: its row says so. */
  problem: string | null;
  /** Their names, for the presets an output loads. */
  channels: { key: string; label: string }[];
  /** Id of the output Windows plays to. Undefined: not known yet. */
  windowsDefault: string | null | undefined;
  onWindowsDefault(id: string | null): void;
  onMakeDefault(): void;
  /** Why Windows couldn't be pointed at us. */
  defaultError: string | null;
  onAutoSwitch(enabled: boolean): void;
  onSource(id: string): void;
  onOutputs(outputs: SavedOutput[]): void;
  onRunning(running: boolean): void;
  onRefresh(): void;
  onSetup(): void;
  setup: SetupApi;
  autoEq: AutoEqApi;
  onCorrection(outputId: string, correction: NamedPreset | null): void;
  onLoadAutoEq(outputId: string, entry: AutoEqEntry): Promise<void>;
  /** Open the correction picker for this output on arrival (the Mixer's output strip sends people here). */
  openCorrection?: string;
  /** Stop loading a preset into this channel when the output starts playing. */
  onRule(outputId: string, channel: string): void;
  onEarTest(): void;
  /** Outputs with spatial sound on top of a channel's. */
  spatialTwice: string[];
  spatialProblem: string | null;
  onSpatialOff(): Promise<void>;
}) {
  const [turningOff, setTurningOff] = useState(false);
  const virtual = p.detected?.id ?? p.source;
  // The output whose correction is open for picking, if any.
  const [picking, setPicking] = useState<string | null>(p.openCorrection ?? null);
  // Which device Windows plays to can change behind our back, so it is asked again every few seconds.
  const defaultId = p.windowsDefault;
  useEffect(() => watch(3000, p.setup.defaultOutput, p.onWindowsDefault), [p.setup]); // eslint-disable-line react-hooks/exhaustive-deps
  const extras = p.devices.filter((d) => isVirtualDevice(d) && d.id !== virtual && /^freeseries /i.test(d.name)).map((d) => d.name.replace(/ \(.*\)$/, ""));
  const chosen = new Set(p.outputs.map((o) => o.id));
  const nameOf = (o: SavedOutput) => p.devices.find((d) => d.id === o.id)?.name ?? o.name;
  const online = (o: SavedOutput) => (!p.list.known || p.devices.some((d) => d.id === o.id)) && !(p.headsetAway && nameOf(o).includes(p.headsetAway));
  const doubled = p.spatialTwice.map((id) => (p.devices.find((d) => d.id === id)?.name ?? "").replace(/ \(.*\)$/, ""));
  const available = p.devices.filter((d) => d.id !== virtual && !chosen.has(d.id) && !isVirtualDevice(d) && !isCableInput(d));
  // With switching off only the first output (or the one picked by hand) ever plays.
  const pinned = p.chosen && chosen.has(p.chosen) ? p.chosen : null;
  const first = pinned ?? p.outputs[0]?.id;
  // The correction belongs to what you listen on: the output playing, else the one that would.
  const corrected = p.outputs.find((o) => o.id === (picking ?? p.activeId ?? first));

  return (
    <div className="page">
      <h2>{SYSTEM.outputHeading}</h2>
      {!SYSTEM.ownDevice ? (
        p.detected || !p.list.known ? (
          <p className="hint">
            {!p.detected && p.list.late
              ? NO_LIST
              : "FreeSeries picks up what your apps play and passes it on to what you listen on. After Stop, or Quit in the menu bar, macOS plays them by itself again."}
          </p>
        ) : (
          <p className="notice">
            macOS doesn't let FreeSeries hear your apps yet, so there's nothing to play.
            <button className="link" onClick={p.onSetup}>
              Set it up
            </button>
          </p>
        )
      ) : p.detected || !p.list.known ? (
        <>
          <ul className="group">
            <li className="row">
              <span className="row-title">{p.detected?.name.replace(/ \(.*\)$/, "") ?? "FreeSeries"}</span>
              {!p.detected ? p.list.late && <span className="row-detail">{NO_LIST}</span> : defaultId === undefined ? null : defaultId === p.detected.id ? (
                <span className="badge">Default</span>
              ) : p.status.state === "stopped" ? (
                // Stopped, Windows plays straight to the user's own output. Start takes the default back only if
                // FreeSeries had it before, so this doesn't promise it: on a new PC it is setup's second step.
                <span className="row-detail">Not in use while audio is stopped</span>
              ) : (
                <>
                  <span className={`row-detail${p.defaultError ? " is-problem" : ""}`}>{p.defaultError ?? "Windows plays past it"}</span>
                  <button className="link" onClick={p.onMakeDefault}>
                    Send Windows' sound through it
                  </button>
                </>
              )}
            </li>
          </ul>
          <p className="hint hint-below">
            Everything plays into this device and FreeSeries passes it on to what you listen on. Atmos, DTS and Windows Sonic are switched on in the Mixer, per channel.
            Stop, or Quit in the tray, gives Windows back the output it had before, as loud as you had it here.
            {extras.length > 0 && ` ${extras.join(" and ")} ${extras.length === 1 ? "is a channel" : "are channels"} for the Mixer, not a default to pick.`}
          </p>
        </>
      ) : (
        <>
          <p className="notice">
            The FreeSeries audio device isn't installed, so there's nothing for your apps to play into yet.
            <button className="link" onClick={p.onSetup}>
              Set it up
            </button>
          </p>
          <p className="hint hint-below">Already use another virtual cable? Pick it here.</p>
          <ul className="group" role="radiogroup" aria-label="Virtual device">
            {p.devices.map((d) => (
              <li key={d.id}>
                <label className="row row-choice">
                  <input type="radio" name="source" checked={p.source === d.id} disabled={chosen.has(d.id)} onChange={() => p.onSource(d.id)} />
                  <span className="row-title">{d.name}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>You listen on</h2>
      {p.outputs.length > 0 && (
        <DeviceOrder
          items={p.outputs}
          nameOf={nameOf}
          stateOf={(o) => (o.id === p.activeId ? "active" : online(o) && !p.refused.includes(o.id) ? "online" : "offline")}
          onItems={p.onOutputs}
          chosen={p.chosen}
          unused={(o) => !p.autoSwitch && o.id !== first}
          active="Playing"
          use="Play here"
          useTitle="Play on this one now, whatever the order says"
          canUse={p.running || !!virtual}
          onUse={(o) => {
            if (p.outputs.length > 1) p.onChoose(o.id); // with one output there is no order to overrule
            if (!p.running) p.onRunning(true);
          }}
          onUnpin={() => p.onChoose(null)}
          detail={(o) => (
            <>
              {p.refused.includes(o.id) && <WontOpen />}
              {Object.entries(o.presets ?? {}).map(([key, name]) => (
                <small key={key}>
                  Loads {name} on {p.channels.find((c) => c.key === key)?.label ?? (key === "main" ? "Game" : key[0].toUpperCase() + key.slice(1))}{" "}
                  <button className="link" onClick={() => p.onRule(o.id, key)}>
                    Remove
                  </button>
                </small>
              ))}
            </>
          )}
        />
      )}
      <p className="hint hint-below">
        {p.outputs.length === 0
          ? "Add the headphones and speakers you use."
          : p.autoSwitch
            ? pinned
              ? `You picked ${nameOf(p.outputs.find((o) => o.id === pinned)!)}, so it plays whenever it is online, whatever the order.`
              : "In your order of preference: audio plays on the highest one that is online and moves when that changes."
            : `Only ${nameOf(p.outputs.find((o) => o.id === first)!)} plays. It never switches by itself.`}
      </p>
      <div className="actions actions-tight">
        {p.running ? (
          <button className="button" onClick={() => p.onRunning(false)}>
            Stop
          </button>
        ) : (
          <button className="button button-primary" disabled={!virtual || p.outputs.length === 0} onClick={() => p.onRunning(true)}>
            Start
          </button>
        )}
        <button className="button button-quiet" onClick={p.onRefresh}>
          Refresh devices
        </button>
        {(p.problem || (p.list.known && p.list.late)) && <span className="hint">{p.problem ?? NO_LIST}</span>}
      </div>
      {doubled.length > 0 && (
        <p className="notice">
          Spatial sound is also switched on for {doubled.join(" and ")}. Sound that a channel already made spatial goes through it a second
          time there, and comes out hollow.
          <button className="link" disabled={turningOff} onClick={() => (setTurningOff(true), p.onSpatialOff().catch(() => {}).finally(() => setTurningOff(false)))}>
            Turn it off for {doubled.join(" and ")}
          </button>
        </p>
      )}
      {p.spatialProblem && (
        <p className="notice">
          {p.spatialProblem}
          <button className="link" onClick={p.setup.openSoundSettings}>
            Open Sound settings
          </button>
        </p>
      )}
      {p.outputs.length > 1 && (
        <ul className="group group-below">
          <li>
            <label className="row">
              <span className="row-title">Switch outputs automatically</span>
              <input type="checkbox" role="switch" className="switch" checked={p.autoSwitch} onChange={(e) => p.onAutoSwitch(e.target.checked)} />
            </label>
          </li>
        </ul>
      )}
      {available.length > 0 && (
        <ul className="group group-below">
          {available.map((d) => (
            <li key={d.id} className="row">
              <span className="row-title">{d.name}</span>
              <button className="link" onClick={(e) => (focusNext(e.currentTarget.closest("ul"), ".page .button-primary"), p.onOutputs([...p.outputs, { id: d.id, name: d.name }]))}>
                Add
              </button>
            </li>
          ))}
        </ul>
      )}

      {corrected && (
        <>
          <h2>Headphone correction</h2>
          <ul className="group">
            <li className="row">
              <span className="row-title">{shortName(nameOf(corrected))}</span>
              <span className="row-detail">{corrected.correction ? [corrected.correction.name, corrected.correction.source].filter(Boolean).join(", measured by ") : "None"}</span>
              {corrected.correction && (
                <button className="link link-danger" onClick={() => p.onCorrection(corrected.id, null)}>
                  Remove
                </button>
              )}
              <button className="link" onClick={() => setPicking(picking ? null : corrected.id)}>
                {picking ? "Done" : corrected.correction ? "Change" : "Find yours"}
              </button>
            </li>
            <li className="row">
              <span className="row-title">Ear test</span>
              <span className="row-detail">{corrected.earTest ? `Last run ${corrected.earTest.date}` : "Not run yet"}</span>
              {corrected.id === p.activeId ? (
                <button className="link" onClick={p.onEarTest}>
                  {corrected.earTest ? "Open" : "Start"}
                </button>
              ) : (
                <span className="row-detail">Runs while audio plays on this one</span>
              )}
            </li>
          </ul>
          {picking ? (
            <CorrectionPicker key={corrected.id} autoEq={p.autoEq} model={/^head(phones|set)/i.test(nameOf(corrected)) ? shortName(nameOf(corrected)) : ""} current={corrected.correction ?? null} onPick={(entry) => p.onLoadAutoEq(corrected.id, entry)} />
          ) : (
            <p className="hint hint-below">
              Every headphone model has its own bumps. A correction, measured by the AutoEq project, cancels them so games sound the way they
              were mixed. Your sound presets sit on top. The ear test makes a preset instead: loading it replaces the one a channel has.
            </p>
          )}
        </>
      )}

    </div>
  );
}

export function Log(p: { entries: (LogEntry & { time: string })[]; /** Since the start, the ones no longer listed too. */ problems: number; onOpenFolder(): void; onBack(): void }) {
  const { problems } = p;
  return (
    <div className="page page-wide">
      <div className="actions actions-top">
        <p className="hint">
          {p.entries.length === 0
            ? "Nothing logged yet. Engine events show up here as they happen."
            : problems === 0
              ? "No glitches or errors since the app started."
              : `${problems} ${problems === 1 ? "problem" : "problems"} since the app started. The full history is in the log files.`}
        </p>
        <span className="actions-end">
          <button className="button button-quiet" onClick={p.onBack}>
            Back to Settings
          </button>
          <button className="button" onClick={p.onOpenFolder}>
            Open log folder
          </button>
        </span>
      </div>
      {p.entries.length > 0 && (
        <ol className="group log">
          {p.entries.map((e, i) => (
            <li key={i} className={`log-line is-${e.level}`}>
              <time>{e.time}</time>
              <span>{e.message}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** One global shortcut. Its keys are a button: click it, press the new ones. Esc or a click elsewhere keeps the old. */
function ShortcutRow(p: { label: string; keys: string | null; off: boolean; refused: boolean; usedBy(keys: string): string | undefined; onRecording(on: boolean): void; onKeys(keys: string | null): void }) {
  /** Null: not recording. Else the modifiers held so far, and what was wrong with the last try. */
  const [press, setPress] = useState<{ held: string; problem?: string } | null>(null);
  const recording = press !== null;
  useEffect(() => {
    if (!recording) return;
    p.onRecording(true);
    return () => p.onRecording(false);
  }, [recording]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = (e: React.KeyboardEvent) => {
    if (!press || (e.key === "Tab" && !e.ctrlKey && !e.altKey)) return; // Tab leaves, which cancels
    e.preventDefault();
    if (e.repeat) return;
    if (e.key === "Escape") return setPress(null);
    const read = readPress(e);
    if ("held" in read) return setPress({ held: read.held });
    if ("problem" in read) return setPress({ held: "", problem: read.problem });
    const other = p.usedBy(read.keys);
    if (other) return setPress({ held: "", problem: `Already ${other}` });
    p.onKeys(read.keys);
    setPress(null);
  };
  return (
    <li className={`row${p.off && !recording ? " is-unused" : ""}`}>
      <span className="row-title">{p.label}</span>
      <span className="row-detail" role="status">
        {press ? press.problem : p.refused && "Taken by another app"}
      </span>
      <button
        className={`shortcut${recording ? " is-recording" : ""}`}
        aria-label={`Keys for ${p.label}: ${p.keys ? showKeys(p.keys) : "none"}. Change`}
        onClick={() => setPress(recording ? null : { held: "" })}
        onKeyDown={key}
        onKeyUp={(e) => {
          if (!press) return;
          e.preventDefault(); // or letting go of Space presses the button
          const read = readPress(e);
          if ("held" in read) setPress({ ...press, held: read.held });
        }}
        onBlur={() => setPress(null)}
      >
        {press ? (press.held ? `${showKeys(press.held)}${SYSTEM.macKeys ? "" : "+"}…` : "Press keys") : p.keys ? showKeys(p.keys) : "None"}
      </button>
      <button className="icon-button is-danger" disabled={!p.keys} onClick={() => p.onKeys(null)} aria-label={`No shortcut for ${p.label}`} title="No shortcut">
        <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
      </button>
    </li>
  );
}

/** What is known about newer versions, and the one button that goes with it. */
function UpdateRow(p: { version: string; update: UpdateState; check(): void; install(): void; onNotes(): void }) {
  const u = p.update;
  const says =
    u.state === "checking" ? "Looking…"
    : u.state === "newest" ? `This is the newest version. Checked at ${u.at}`
    : u.state === "found" ? (u.error ?? `${u.version} is out. Sound stops for a few seconds while it installs`)
    : u.state === "installing" ? (u.part < 1 ? `Downloading ${u.version}, ${Math.floor(u.part * 100)} %` : `Installing ${u.version}. FreeSeries comes back by itself`)
    : u.state === "failed" ? "No answer from GitHub. Check your connection, or try again later"
    : "Not checked yet";
  const version = "version" in u ? u.version : null;
  return (
    <li className="row">
      <span className="row-title" role="status">
        FreeSeries {p.version}
        <small className={u.state === "found" && u.error ? "is-problem" : undefined}>{says}</small>
      </span>
      {version && (
        <button className="link" onClick={() => p.onNotes()}>
          {u.state === "found" && u.error ? "Open GitHub" : "What's new"}
        </button>
      )}
      {version ? (
        <button className="button button-primary" onClick={p.install} disabled={u.state === "installing"}>
          {u.state === "installing" ? "Updating…" : "Update"}
        </button>
      ) : (
        <button className="button" onClick={p.check} disabled={u.state === "checking"}>
          Check now
        </button>
      )}
    </li>
  );
}

const START = SYSTEM.start;

export function Settings(p: {
  startup: StartupApi;
  info: InfoApi;
  /** Null: a development build, or a Mac. */
  updates: { update: UpdateState; check(): void; install(): void; onNotes(): void; look: boolean; onLook(on: boolean): void } | null;
  problems: number;
  hotkeys: boolean;
  onHotkeys(enabled: boolean): void;
  shortcuts: Shortcuts;
  /** The ones whose keys another program has. */
  refusedShortcuts: HotkeyAction[];
  onShortcuts(shortcuts: Shortcuts): void;
  /** There is no channel beside the one that is then called Everything. */
  oneChannel: boolean;
  /** New keys are being pressed, so the old ones have to be let go. */
  onRecording(on: boolean): void;
  agent: { on: boolean; url: string | null; token: string; error: string | undefined };
  onAgent(enabled: boolean): void;
  backup: {
    /** A file has just been loaded, or taken back (then there is no `undo`). */
    replaced: { undo: (() => void) | null } | null;
    /** Resolves to where the file went. */
    onExport(): Promise<string>;
    onShow(path: string): Promise<void>;
    /** Throws a sentence when the file can't be used. */
    onImport(text: string): void;
  };
  onSetup(): void;
  onLog(): void;
  onOpenLogFolder(): void;
}) {
  const [enabled, setEnabled] = useState(false);
  const [about, setAbout] = useState<About>();
  useEffect(() => void p.info.about().then(setAbout, () => {}), [p.info]);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const backupHead = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!p.backup.replaced) return;
    const page = backupHead.current!.parentElement!; // not scrollIntoView, which moves the whole window along
    page.scrollTop = backupHead.current!.offsetTop - page.offsetTop - 24;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [exported, setExported] = useState<string>();
  const [backupError, setBackupError] = useState<string>();
  const backupFailed = (e: unknown) => setBackupError(String((e as Error)?.message ?? e));
  const actions = ACTIONS.map((a) => ({ action: a.action, label: p.oneChannel ? a.alone : a.label }));
  const connect = p.agent.url && `claude mcp add --transport http freeseries ${p.agent.url} --header "Authorization: Bearer ${p.agent.token}"`;
  useEffect(() => {
    p.startup.startsWithWindows().then(setEnabled, (e) => setError(String(e)));
  }, [p.startup]);

  return (
    <div className="page">
      {p.updates && (
        <>
          <h2>Updates</h2>
          <ul className="group">
            <UpdateRow version={about?.version ?? ""} {...p.updates} />
            <li>
              <label className="row">
                <span className="row-title">Look for a new version once a day</span>
                <input type="checkbox" role="switch" className="switch" checked={p.updates.look} onChange={(e) => p.updates!.onLook(e.target.checked)} />
              </label>
            </li>
          </ul>
        </>
      )}

      <h2>Startup</h2>
      <ul className="group">
        <li>
          <label className="row">
            <span className="row-title">{START}</span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={enabled}
              onChange={(e) => {
                const next = e.target.checked;
                setError(undefined);
                p.startup.setStartsWithWindows(next).then(() => setEnabled(next), (err) => setError(String(err)));
              }}
            />
          </label>
        </li>
      </ul>
      <p className="hint hint-below">Starts in the {SYSTEM.tray} and picks up your devices and EQ from last time, so your audio works before you open anything.</p>
      {error && <p className="notice">{error}</p>}

      <h2>Keyboard shortcuts</h2>
      <ul className="group">
        <li>
          <label className="row">
            <span className="row-title">Work in any app, including games</span>
            <input type="checkbox" role="switch" className="switch" checked={p.hotkeys} onChange={(e) => p.onHotkeys(e.target.checked)} />
          </label>
        </li>
        {actions.map(({ action, label }) => (
          <ShortcutRow
            key={action}
            label={label}
            keys={p.shortcuts[action]}
            off={!p.hotkeys}
            refused={p.refusedShortcuts.includes(action)}
            usedBy={(keys) => actions.find((a) => a.action !== action && p.shortcuts[a.action] === keys)?.label}
            onRecording={p.onRecording}
            onKeys={(keys) => p.onShortcuts({ ...p.shortcuts, [action]: keys })}
          />
        ))}
      </ul>
      <p className="hint hint-below">
        Click the keys to change them.{SYSTEM.shortcutsHint}{" "}
        <button className="link" disabled={ACTIONS.every(({ action }) => p.shortcuts[action] === DEFAULT_SHORTCUTS[action])} onClick={() => p.onShortcuts(DEFAULT_SHORTCUTS)}>
          Reset to default
        </button>
      </p>

      <h2>AI agents</h2>
      <ul className="group">
        <li>
          <label className="row">
            <span className="row-title">Let an agent tune your sound</span>
            <input type="checkbox" role="switch" className="switch" checked={p.agent.on} onChange={(e) => p.onAgent(e.target.checked)} />
          </label>
        </li>
        {connect && (
          <li className="row">
            <span className="row-title">Connect Claude Code</span>
            <button className="button" onClick={() => navigator.clipboard.writeText(connect).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))}>
              {copied ? "Copied" : "Copy command"}
            </button>
          </li>
        )}
      </ul>
      {p.agent.url && (
        <p className="hint hint-below">
          Any other MCP client: <span className="row-selectable">{p.agent.url}</span> with the header <span className="row-selectable">Authorization: Bearer {p.agent.token}</span>
        </p>
      )}
      <p className="hint hint-below">
        Tell an agent what bothers you and it tunes the EQ with you: it reads your setup, measures what is playing and how your mic sounds, changes the EQ and mic settings and
        looks up your headphones' correction. It can't install anything or touch other apps, and only programs on this {PC} with the token can
        connect. A channel sound you hadn't saved is kept in your presets as “(before agent)”. Undo on the Mic page brings back the mic EQ. A headphone correction it replaces is not kept.
      </p>
      {p.agent.error && <p className="notice">{p.agent.error}</p>}

      {/* The app has just started over with a file's settings: come back to where the person was. */}
      <h2 ref={backupHead}>Backup</h2>
      <ul className="group">
        <li className="row">
          <span className="row-title">
            Save your settings to a file
            <small>{exported ? `In Downloads: ${exported.split(/[\\/]/).pop()}` : "Goes to your Downloads folder"}</small>
          </span>
          {exported && (
            <button className="link" onClick={() => p.backup.onShow(exported).catch(backupFailed)}>
              Show
            </button>
          )}
          <button className="button" onClick={() => (setBackupError(undefined), p.backup.onExport().then(setExported, backupFailed))}>
            Export
          </button>
        </li>
        <li className="row">
          <span className="row-title" role="status">
            Load settings from a file
            <small>{!p.backup.replaced ? "Replaces what you have now" : p.backup.replaced.undo ? "Loaded. The file's settings are in use." : "Your old settings are back"}</small>
          </span>
          {p.backup.replaced?.undo && (
            <button className="link" onClick={p.backup.replaced.undo}>
              Undo
            </button>
          )}
          <label className="button">
            Import
            <input
              type="file"
              accept=".json,application/json"
              className="visually-hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ""; // so picking the same file again still fires
                if (!file) return;
                setBackupError(undefined);
                file.text().then(p.backup.onImport).catch(backupFailed);
              }}
            />
          </label>
        </li>
      </ul>
      <p className="hint hint-below">Presets, outputs, mixer, app rules and mic. The agent's token is left out. Loading a file cuts the sound out for a moment.</p>
      {backupError && <p className="notice">{backupError}</p>}

      <h2>{SYSTEM.setupHeading}</h2>
      <ul className="group">
        <li className="row">
          <span className="row-title">{SYSTEM.setupRow}</span>
          <button className="button" onClick={p.onSetup}>
            Open setup
          </button>
        </li>
      </ul>

      <h2>Removing FreeSeries</h2>
      <p className="hint">{SYSTEM.removing}</p>

      <h2>Closing the window</h2>
      <p className="hint">{SYSTEM.closing}</p>

      <h2>Log</h2>
      <ul className="group">
        <li className="row">
          <span className="row-title">{p.problems === 0 ? "No glitches or errors since the app started" : `${p.problems} ${p.problems === 1 ? "problem" : "problems"} since the app started`}</span>
          <button className="link" onClick={p.onOpenLogFolder}>
            Open folder
          </button>
          <button className="button" onClick={p.onLog}>
            View log
          </button>
        </li>
      </ul>

      <h2>About</h2>
      <ul className="group">
        <li className="row">
          <span className="row-title">Version</span>
          <span className="row-detail row-selectable">
            {about ? `${about.version} (${about.commit})${about.dev ? ", development build" : ""}` : ""}
          </span>
        </li>
        <li className="row">
          <span className="row-title">License</span>
          <span className="row-detail">Free software, AGPL-3.0</span>
        </li>
      </ul>
      <p className="hint hint-below">
        No account and no telemetry. FreeSeries only goes online for a headphone correction you search for{SYSTEM.online}.
      </p>
    </div>
  );
}

export function Setup(p: {
  setup: SetupApi;
  startup: StartupApi;
  /** It has been through here before, so "Start with Windows" shows what it is set to. */
  again: boolean;
  detected: Device | undefined;
  devices: Device[];
  list: ListState;
  /** Why nothing plays although Start was pressed, and what to do. Null: nothing is wrong. */
  problem: string | null;
  /** FxSound itself is on this PC. */
  fxSound: boolean;
  /** What the engine plays on, or is about to. Null: not started. */
  listening: string | null;
  playing: boolean;
  onRefresh(): void;
  /** Start was pressed: Windows is pointed at us as soon as the engine is there to play what arrives. */
  starting: boolean;
  onStart(output: Device): void;
  onMakeDefault(): void;
  /** Windows is asking, or the driver is being installed. */
  installing: boolean;
  onInstall(): void;
  error: string | undefined;
  onError(error: string | null): void;
  /** Id of the output Windows plays to. */
  windowsDefault: string | null | undefined;
  onWindowsDefault(id: string | null): void;
  onDone(): void;
}) {
  const { starting, windowsDefault: defaultId } = p;
  const [picked, setPicked] = useState<string>();
  const [withWindows, setWithWindows] = useState(true);
  useEffect(() => void (p.again && p.startup.startsWithWindows().then(setWithWindows, () => {})), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Headphones get plugged in, and the default can change, while this page is open.
  useEffect(() => watch(1500, () => (p.onRefresh(), p.setup.defaultOutput()), p.onWindowsDefault), [p.setup]); // eslint-disable-line react-hooks/exhaustive-deps

  const installed = p.detected !== undefined;
  const isDefault = installed && defaultId === p.detected!.id;
  const past = SYSTEM.ownDevice && p.playing && p.list.known && !isDefault && !starting;
  const outputs = p.devices.filter((d) => !isVirtualDevice(d) && !isCable(d));
  // What Windows plays on now is what they are listening to. Kept from before we became the default.
  const wasDefault = useRef<string>(undefined);
  if (outputs.some((d) => d.id === defaultId)) wasDefault.current = defaultId!;
  const choice = outputs.find((d) => d.id === (picked ?? wasDefault.current)) ?? outputs[0];

  const start = () => {
    if (!choice) return;
    p.onError(null);
    p.onStart(choice);
    if (withWindows || p.again) p.startup.setStartsWithWindows(withWindows).catch((e) => p.onError(`Couldn't change “${START}”: ${e}`));
  };

  const step = (done: boolean, title: string, body: React.ReactNode) => (
    <li className={`step${done ? " is-done" : ""}`}>
      <span className="step-mark" aria-hidden="true">
        {done && <svg viewBox="0 0 12 12"><path d="M2.5 6.5 5 9l4.5-5.5" /></svg>}
      </span>
      <div>
        <h3>
          {title}
          {done && <span className="visually-hidden"> (done)</span>}
        </h3>
        {body}
      </div>
    </li>
  );

  return (
    <div className="page">
      <p className="hint">FreeSeries sits between your apps and your headphones. Two steps get it there.</p>
      {p.fxSound && <p className="notice">FxSound is on this PC too. Quit it while you use FreeSeries: both want to be the Windows output. Its device stays as it is.</p>}
      <ol className="steps">
        {step(
          installed,
          SYSTEM.setupStep,
          <>
            <p className="hint">{SYSTEM.setupWhy}</p>
            {installed ? (
              <p className="step-state">{SYSTEM.setupDone(p.detected!.name)}</p>
            ) : !p.list.known ? (
              <p className="step-state">{p.list.late && NO_LIST}</p>
            ) : (
              <button className="button button-primary" onClick={p.onInstall} disabled={p.installing}>
                {p.installing ? `Waiting for ${OS}…` : SYSTEM.setupButton}
              </button>
            )}
          </>,
        )}
        {step(
          p.playing && (!SYSTEM.ownDevice || isDefault),
          "Choose what you listen on",
          !p.listening || p.problem ? (
            <>
              {outputs.length === 0 ? (
                p.list.known && <p className="hint">{OS} doesn't see any headphones or speakers. Plug some in and they show up here.</p>
              ) : (
                <fieldset className="choices" disabled={!installed}>
                  <legend className="visually-hidden">Output</legend>
                  {outputs.map((d) => (
                    <label key={d.id} className="choice">
                      <input type="radio" name="output" checked={d === choice} onChange={() => setPicked(d.id)} />
                      <span>{shortName(d.name)}</span>
                      {d.id === wasDefault.current && <small>in use now</small>}
                    </label>
                  ))}
                </fieldset>
              )}
              <label className="choice">
                <input type="checkbox" checked={withWindows} disabled={!installed} onChange={(e) => setWithWindows(e.target.checked)} />
                <span>{START}, in the {SYSTEM.tray}</span>
              </label>
              <button className={`button${installed ? " button-primary" : ""}`} onClick={start} disabled={!installed || !choice}>
                Start
              </button>
            </>
          ) : (
            <>
              <p className="step-state">
                {!p.playing ? `Starting on ${p.listening}…` : past ? `Playing on ${p.listening}, but Windows plays past FreeSeries` : `Playing on ${p.listening}`}
              </p>
              {past ? (
                <button className="button button-primary" onClick={p.onMakeDefault}>
                  Send Windows' sound through FreeSeries
                </button>
              ) : (
                <button className="button button-primary" onClick={p.onDone} disabled={!p.playing || starting}>
                  Open the Mixer
                </button>
              )}
            </>
          ),
        )}
      </ol>
      {(p.error || p.problem) && <p className="notice" role="status">{p.error ?? p.problem}</p>}
    </div>
  );
}

const CHANNEL_COLORS: Record<string, string> = { main: "#ff6a3d", media: "#3dd6ff", chat: "#c3ff3d", mic: "#b48cff" };
export const channelColor = (key: string) => CHANNEL_COLORS[key] ?? "#f2f2f2";
const METER_FLOOR_DB = -60;
const METER_MS = 50;
const meterDb = (peak: number) => Math.max(METER_FLOOR_DB, 20 * Math.log10(Math.max(peak, 1e-6)));
/**
 * Fills a meter up to that level. The bar slides out of its meter and the colours in it slide back by as much, so they
 * stay on their place of the scale: two moves for the GPU, where cutting the bar off would paint it again each time.
 */
function fillMeter(bar: HTMLElement, db: number, wide = false) {
  const cut = db <= METER_FLOOR_DB ? 200 : (db / METER_FLOOR_DB) * 100; // an empty one goes further out: at 100 % a row of pixels can stay in sight
  const [axis, away] = wide ? ["X", -cut] : ["Y", cut];
  bar.style.transform = `translate${axis}(${away}%)`;
  (bar.firstElementChild as HTMLElement).style.transform = `translate${axis}(${-away}%)`;
}

const THUMB_FREQS = frequencies(56);

/** Fader position (0 to 1) as the gain it stands for. The engine squares the position. */
const faderDb = (position: number) => (position <= 0 ? "−∞ dB" : formatDb(40 * Math.log10(position)));

// Icons are fetched once per executable and turned into an image the browser can cache.
const iconCache = new Map<string, Promise<string | null>>();
function iconUrl(apps: AppsApi, path: string): Promise<string | null> {
  if (!iconCache.has(path)) {
    iconCache.set(
      path,
      apps.icon(path).then(
        (icon) => {
          if (!icon) return null;
          const canvas = Object.assign(document.createElement("canvas"), { width: icon.width, height: icon.height });
          canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(icon.rgba), icon.width, icon.height), 0, 0);
          return canvas.toDataURL();
        },
        () => null,
      ),
    );
  }
  return iconCache.get(path)!;
}

function AppIcon(p: { apps: AppsApi; name: string; path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    iconUrl(p.apps, p.path).then((u) => live && setUrl(u));
    return () => void (live = false);
  }, [p.apps, p.path]);
  return url ? <img className="app-icon" src={url} alt="" draggable={false} /> : <span className="app-icon app-icon-letter" aria-hidden="true">{p.name[0]?.toUpperCase()}</span>;
}

/** The channel's EQ as a small curve: enough to tell "flat" from "footsteps" at a glance. */
function EqThumb(p: { preset: Preset | undefined }) {
  const d = THUMB_FREQS.map((hz, i) => {
    const db = p.preset ? clamp(totalGainDb({ ...p.preset, preampDb: 0 }, hz), -12, 12) : 0;
    return `${i ? "L" : "M"}${((i / (THUMB_FREQS.length - 1)) * 100).toFixed(1)},${(18 - (db / 12) * 15).toFixed(1)}`;
  }).join("");
  return (
    <svg className="eq-thumb" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">
      <path className="eq-thumb-zero" d="M0,18H100" />
      <path className="eq-thumb-fill" d={`${d}L100,18L0,18Z`} />
      <path className="eq-thumb-line" d={d} />
    </svg>
  );
}

/** A channel's spatial sound: Windows' own setting for its device, switched from here. */
function SpatialSelect(p: { channel: string; spatial: Spatial | undefined; onPick(format: string): Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const { format, available } = p.spatial ?? { format: OFF, available: [] };
  return (
    <select
      className={`strip-spatial${format === OFF ? "" : " is-on"}`}
      aria-label={`Spatial sound for ${p.channel}`}
      title="Windows spatial sound for this channel. Switching it cuts the sound out for a moment."
      value={busy ?? format}
      disabled={!p.spatial || busy !== null}
      onChange={(e) => {
        const to = e.target.value;
        setBusy(to);
        p.onPick(to).finally(() => setBusy(null));
      }}
    >
      {[...new Set([OFF, ...available, format])].map((f) => (
        <option key={f} value={f}>
          {spatialLabel(f)}
        </option>
      ))}
      {p.spatial && spatialMissing(available).map((text) => (
        <option key={text} disabled>
          {text}
        </option>
      ))}
    </select>
  );
}

type Strip = { key: string; label: string; deviceId: string; device: string } & SavedChannel;

/** What the balance sets against Game: a choice while both Media and Chat exist, otherwise just the name of the one that does. */
function BalanceWith(p: { channels: { key: string; label: string }[]; value: string; onChange(channel: ExtraChannel): void }) {
  const options = EXTRA_CHANNELS.filter(({ key }) => p.channels.some((c) => c.key === key));
  if (options.length < 2) return <span style={{ color: channelColor(p.value) }}>{p.channels.find((c) => c.key === p.value)?.label}</span>;
  return (
    <div className="segmented" role="radiogroup" aria-label="Balance Game against">
      {options.map(({ key, label }) => (
        <button key={key} role="radio" aria-checked={p.value === key} style={p.value === key ? { color: channelColor(key) } : undefined} onClick={() => p.onChange(key)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** The mixing console: a strip per channel with its EQ, its apps, a fader and a live meter. */
export function Mixer(p: {
  apps: AppsApi;
  /** The list of outputs, with the channels in it. */
  list: ListState;
  levels(): Promise<Record<string, number>>;
  channels: Strip[];
  output: { id: string; name: string; correction: NamedPreset | null; playing: boolean } | undefined;
  /** The headset the output belongs to, while it is switched on. */
  headset: HeadsetState | undefined;
  balance: number;
  /** The channel on the other side of the balance from Game. */
  balanceWith: string | undefined;
  onBalanceWith(channel: ExtraChannel): void;
  /** The EQ is off everywhere. */
  bypass: boolean;
  onEqOn(): void;
  setup: SetupApi;
  onBalance(balance: number): void;
  onChannel(key: string, next: SavedChannel): void;
  /** Open that channel's page. */
  onEdit(key: string): void;
  /** That channel's preset menu, opening in place. */
  presetPicker(channel: { key: string; label: string }): React.ReactNode;
  /** The preset an app loads while it is open, by app name. */
  appPresets: Record<string, string>;
  /** The same for spatial sound. */
  appSpatial: Record<string, string>;
  /** Windows spatial sound by device id. */
  spatial: Record<string, Spatial>;
  onSpatial(deviceId: string, format: string): Promise<void>;
  /** Why the last switch failed, until it is closed or another one works. */
  spatialProblem: string | null;
  onSpatialSeen(): void;
  /** The output adds spatial sound to a channel that already has it. */
  spatialTwice: boolean | undefined;
  /** Open the output's headphone correction in Devices. */
  onOutput(): void;
  /** The channel each app is remembered on, by name. */
  assignments: Record<string, string>;
  /** Apps Windows has kept off the channel they are remembered on, by name. */
  refused: string[];
  /** Start was pressed. Stopped, nobody passes a channel's device on, so no app may be sent there. */
  running: boolean;
  /** Windows plays past FreeSeries. Null: it doesn't, or that has been read and closed. */
  past: { fix(): void; close(): void } | null;
  /** The user moved an app: remembered, so it can be put back after FreeSeries was closed. */
  onAssign(app: string, key: string): void;
  /** What is being installed, for the Mixer or in setup. One at a time. */
  adding: string | null;
  onAdd(channel: ExtraChannel): void;
  /** Why the last install, or the rest of setup, failed. Until it is closed. */
  setupError: string | undefined;
  onSetupSeen(): void;
}) {
  const [apps, setApps] = useState<AudioApp[]>([]);
  const [error, setError] = useState<string>();
  /** The apps couldn't be listed. Gone with the next look that works, and closed it stays closed until then. */
  const [listError, setListError] = useState<"shown" | "closed">();
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // An app moved with the arrow keys is drawn anew in its other column: the focus follows it there.
  const follow = useRef<string | null>(null);
  useEffect(() => {
    if (follow.current) document.querySelector<HTMLElement>(`.app[data-app="${CSS.escape(follow.current)}"]`)?.focus();
    follow.current = null;
  }, [apps, p.assignments]);

  // A move shows at once. Until Windows has done the last one, a list still has the app where it was.
  const moves = useRef({ asked: 0, done: 0, queue: Promise.resolve() });
  const refresh = async () => {
    const { asked, done } = moves.current;
    if (asked !== done) return;
    const found = await p.apps.list().catch(() => null);
    if (asked !== moves.current.asked) return;
    if (found) setApps(unchanged(found));
    setListError((was) => (found ? undefined : (was ?? "shown")));
  };
  useEffect(() => watch(3000, refresh), [p.apps]); // apps come and go

  // Meters move 20 times a second, so they are painted straight onto their elements, outside React.
  const meters = useRef(new Map<string, HTMLElement>());
  const playing = p.output?.playing ?? false;
  useEffect(() => {
    // Nothing is going through the engine, so there is nothing to meter: empty bars, rather than ask 20 times a
    // second for silence.
    if (!playing) return meters.current.forEach((bar) => fillMeter(bar, METER_FLOOR_DB));
    const shown = new Map<string, number>();
    return watch(METER_MS, p.levels, (levels) => {
      for (const [key, bar] of meters.current) {
        const held = Math.max(meterDb(levels[key] ?? 0), (shown.get(key) ?? METER_FLOOR_DB) - 2.2); // rises at once, falls ~44 dB/s
        shown.set(key, held);
        fillMeter(bar, held);
      }
    });
  }, [p.levels, playing]);
  // Until audio plays, and the apps have been put back where they belong just after, a strip has the apps remembered on it.
  const live = p.running && playing;
  const [placed, setPlaced] = useState(live);
  useEffect(() => {
    if (!live) return setPlaced(false);
    let on = true;
    const look = setTimeout(() => refresh().then(() => on && setPlaced(true)), 1500);
    return () => ((on = false), clearTimeout(look));
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const pinsCount = live && placed;
  const meter = (key: string) => (
    <>
      <span className="meter-scale" aria-hidden="true">
        {[0, -12, -24, -36, -48].map((db) => (
          <span key={db} style={{ top: `${(db / METER_FLOOR_DB) * 100}%` }}>
            {db === 0 ? "0" : `−${-db}`}
          </span>
        ))}
      </span>
      <span className="meter" aria-hidden="true">
        <span className="meter-bar" ref={(el) => void (el ? meters.current.set(key, el) : meters.current.delete(key))}>
          <i />
        </span>
      </span>
    </>
  );

  if (p.channels.length === 0) {
    return (
      <div className="page">
        <p className="hint">{p.list.known ? SYSTEM.noMixer : p.list.late && NO_LIST}</p>
      </div>
    );
  }

  // Discord, browsers and games are several processes each: the user thinks in apps, so they move together.
  const names = [...new Set(apps.map((a) => a.name))];
  const main = p.channels[0];
  const stripOf = (name: string) => channelOfApp(name, apps, p.channels, p.assignments[name], pinsCount);
  const move = (name: string, to: Strip) => {
    setError(undefined);
    p.onAssign(name, to.key);
    if (!p.running) return; // Start puts it there
    // The main channel is the Windows default device: moving an app there means un-pinning it.
    const device = to === main ? null : to.deviceId;
    const mine = apps.filter((a) => a.name === name);
    setApps(apps.map((a) => (mine.includes(a) ? { ...a, device, playing: [] } : a)));
    const move = ++moves.current.asked;
    moves.current.queue = moves.current.queue // one after the other: the last one has to win
      .then(() => Promise.all(mine.map((a) => p.apps.assign(a.pid, device))))
      .then(() => {}, (e) => setError(String(e)))
      .then(() => {
        moves.current.done = move;
        void refresh();
      });
  };
  // Two ways an app isn't where it should be: the row says it in a few words, the line under the strips what to do.
  const strayOf = (name: string) => (pinsCount && SYSTEM.ownDevice ? straysInto(name, apps, p.channels, stripOf(name)) : undefined);
  const refusedBy = (name: string) => (pinsCount && SYSTEM.ownDevice && p.refused.includes(name) ? p.channels.find((c) => c.key === p.assignments[name] && c !== stripOf(name)) : undefined);
  const held = names.find(refusedBy);
  const astray = names.find(strayOf);
  const problem = error
    ? { text: error, close: () => setError(undefined) }
    : p.setupError
      ? { text: p.setupError, close: p.onSetupSeen }
      : p.past
        ? { text: "Windows plays past FreeSeries, so your EQ and volumes aren't heard.", close: p.past.close, fix: p.past.fix }
      : listError === "shown"
        ? { text: `${OS} doesn't say which apps are playing, so this list may be old. FreeSeries keeps asking.`, close: () => setListError("closed") }
        : p.spatialProblem
          ? { text: p.spatialProblem, close: p.onSpatialSeen, spatial: true }
          : null;
  const other = p.channels.find((c) => c.key === p.balanceWith);
  // A column keeps its place whether its channel exists yet or not. The output comes last.
  const slot = (key: string) => ({ main: 0, media: 1, chat: 2 })[key] ?? 3;
  const missing = !SYSTEM.ownDevice ? [] : EXTRA_CHANNELS.filter(({ key }) => !p.channels.some((c) => c.key === key)); // without devices to install all three are there

  return (
    <div className={`console${p.bypass ? " is-bypassed" : ""}`}>
      {p.bypass && (
        <p className="notice">
          The EQ is off for every channel, headphone correction included.
          <button className="link" onClick={p.onEqOn}>
            Turn it on
          </button>
        </p>
      )}
      <div className="strips">
        {p.channels.map((strip) => {
          const { key, label, device, deviceId: _, ...c } = strip;
          const mine = names.filter((name) => stripOf(name) === strip);
          return (
            <section
              key={key}
              className={`strip-col${c.muted ? " is-muted" : ""}${over === key && dragging && stripOf(dragging) !== strip ? " is-over" : ""}`}
              style={{ "--channel": channelColor(key), order: slot(key) } as React.CSSProperties}
              aria-label={`${label} channel`}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setOver(key);
              }}
              onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node) || setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging && stripOf(dragging) !== strip) move(dragging, strip);
                setDragging(null);
                setOver(null);
              }}
            >
              <h2 className="strip-plate">
                <i className="swatch" aria-hidden="true" />
                {label}
                <small>{device}</small>
              </h2>
              <div className="strip-eq">
                <button className="eq-thumb-button" onClick={() => p.onEdit(key)} title={`Edit the ${label} EQ`} aria-label={`Edit the ${label} EQ`}>
                  <EqThumb preset={c.preset} />
                </button>
                {p.presetPicker(strip)}
                {SYSTEM.spatial && <SpatialSelect channel={label} spatial={p.spatial[strip.deviceId]} onPick={(format) => p.onSpatial(strip.deviceId, format)} />}
              </div>

              <ul className="strip-apps">
                {mine.map((name) => {
                  const stray = strayOf(name);
                  const refused = refusedBy(name);
                  const loads = [p.appPresets[name], p.appSpatial[name] && spatialLabel(p.appSpatial[name])].filter(Boolean).join(", ");
                  return (
                  <li
                    key={name}
                    data-app={name}
                    className={`app${stray || refused ? " is-stray" : ""}${loads ? " has-preset" : ""}${dragging === name ? " is-dragging" : ""}`}
                    draggable
                    // The same move without a mouse: focus the app, then left or right.
                    tabIndex={0}
                    aria-label={`${name}, in ${label}. ${refused ? `${OS} won't move it to ${refused.label}. ` : stray ? `but playing into ${stray.label}. ` : ""}Arrow keys move it to another channel.`}
                    onKeyDown={(e) => {
                      const to = p.channels[p.channels.indexOf(strip) + (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0)];
                      if (!to || to === strip) return;
                      follow.current = name;
                      move(name, to);
                    }}
                    onDragStart={(e) => {
                      setDragging(name);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", name);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  >
                    <AppIcon apps={p.apps} name={name} path={apps.find((a) => a.name === name)!.path} />
                    <span className="app-name" title={name}>{name}</span>
                    {p.channels.length > 1 && (
                      <svg className="grip" viewBox="0 0 10 16" aria-hidden="true">
                        <path d="M3 3h.01M7 3h.01M3 8h.01M7 8h.01M3 13h.01M7 13h.01" />
                      </svg>
                    )}
                    {loads && <small className="app-preset" title={`${label} loads ${loads} while ${name} is open`}>Loads {loads}</small>}
                    {refused && (
                      <small className="app-stray">Won't go to {refused.label}</small>
                    )}
                    {stray && (
                      <small className="app-stray">
                        Playing into {stray.label}
                      </small>
                    )}
                  </li>
                  );
                })}
                {mine.length === 0 && <li className="strip-apps-empty">{p.channels.length > 1 ? "Drop apps here" : "Apps playing sound show up here"}</li>}
              </ul>

              <div className="strip-fader">
                {meter(key)}
                <input
                  type="range"
                  className="fader"
                  min={0}
                  max={1}
                  step={0.01}
                  value={c.volume}
                  onChange={(e) => p.onChannel(key, { ...c, volume: e.target.valueAsNumber })}
                  onDoubleClick={() => p.onChannel(key, { ...c, volume: 1 })}
                  aria-label={`${label} volume`}
                  title="Double-click for full volume"
                />
              </div>

              <div className="strip-foot">
                <output>{c.muted ? "Muted" : faderDb(c.volume)}</output>
                <button className="mute" aria-pressed={c.muted} onClick={() => p.onChannel(key, { ...c, muted: !c.muted })} aria-label={`Mute ${label}`}>
                  Mute
                </button>
              </div>
            </section>
          );
        })}

        {missing.map(({ key, label }) => (
          <section key={key} className="strip-col strip-add" style={{ order: slot(key) }} aria-label={`Add a ${label} channel`}>
            <h2 className="strip-plate">
              <i className="swatch swatch-empty" style={{ "--channel": channelColor(key) } as React.CSSProperties} aria-hidden="true" />
              {label}
              <small>Not set up</small>
            </h2>
            <p className="hint">
              {key === "media" ? "Music and video get their own volume and EQ." : "Discord gets its own volume and EQ."} Windows asks for permission once. Then drag {key === "media" ? "your music app" : "Discord"} here.
            </p>
            <button className="button" onClick={() => p.onAdd(key)} disabled={p.adding !== null}>
              {p.adding === key ? "Waiting for Windows…" : `Add ${label} channel`}
            </button>
          </section>
        ))}

        {p.output && (
          <section className="strip-col strip-out" style={{ order: 4 }} aria-label="Output">
            <h2 className="strip-plate">
              {p.output.playing ? "Output" : "Stopped"}
              <small>{p.output.name}</small>
              {p.headset && (p.headset.battery !== null || p.headset.micMuted) && (
                <small>
                  {p.headset.battery !== null && `Battery ${Math.round(p.headset.battery * 100)} %`}
                  {p.headset.battery !== null && p.headset.micMuted && ", "}
                  {p.headset.micMuted && "mic muted"}
                </small>
              )}
            </h2>
            <div className="strip-eq">
              <button className="eq-thumb-button" onClick={p.onOutput} title="The headphone correction for this output. Change it in Devices." aria-label="Headphone correction">
                <EqThumb preset={p.output.correction?.preset} />
              </button>
              <span className="strip-correction">{p.output.correction ? p.output.correction.name : "No correction"}</span>
              {p.spatialTwice ? (
                <button className="link strip-twice" onClick={p.onOutput} title="A channel and this output both have spatial sound on. Devices can turn it off here.">
                  Spatial sound twice
                </button>
              ) : SYSTEM.spatial && (
                <span className="strip-correction strip-spatial-out">{p.spatial[p.output.id] && spatialLabel(p.spatial[p.output.id].format)}</span>
              )}
            </div>
            <div className="strip-fader">{meter("out")}</div>
            <div className="strip-foot">
              <span className="cap">Mix level</span>
            </div>
          </section>
        )}
      </div>

      {other && (
        <div className="console-foot">
        <div className="crossfade">
          <span style={{ color: channelColor("main") }}>Game</span>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.05} // coarse enough that the middle is easy to hit, so it needs no snapping the arrow keys would stick in
            value={p.balance}
            onChange={(e) => p.onBalance(e.target.valueAsNumber)}
            onDoubleClick={() => p.onBalance(0)}
            aria-label={`Game and ${other.label} balance`}
            title="Towards one side, the other gets quieter. Double-click to centre."
          />
          <BalanceWith channels={p.channels} value={other.key} onChange={p.onBalanceWith} />
        </div>
        {held ? (
          <p className="hint is-problem" role="status">
            {OS} won't move {held} to {refusedBy(held)!.label}. Close and reopen the app, or pick its output in {OS} Settings, under Volume mixer.
          </p>
        ) : astray ? (
          <p className="hint is-problem" role="status">
            {astray} plays into {strayOf(astray)!.label}. Set the output to Default in the app's own settings, then it follows the Mixer.
          </p>
        ) : (
          <p className="hint">Drag an app onto another channel, or move it with the arrow keys, to give it that volume and EQ.</p>
        )}
        </div>
      )}
      {/* Over the strips: a problem must not push the faders around. */}
      {problem && (
        <p className="notice notice-float" role="alert">
          <span>
            {problem.text}
            {"\u2002 " /* room before the button, and none in front of it on a line of its own */}
            {problem.fix && (
              <button className="link" onClick={problem.fix}>
                Send Windows' sound through FreeSeries
              </button>
            )}
            {problem.spatial && (
              <button className="link" onClick={p.setup.openSoundSettings}>
                Open Sound settings
              </button>
            )}
          </span>
          <button className="icon-button" aria-label="Close" title="Close" onClick={problem.close}>
            <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
          </button>
        </p>
      )}
    </div>
  );
}

const SCREEN_MODES: { mode: ScreenMode; label: string; detail: string }[] = [
  { mode: "stock", label: "The headset's own screen", detail: "FreeSeries only draws on it while you turn the dial." },
  { mode: "ours", label: "FreeSeries screen", detail: "The time, the battery and the sound you have on." },
  { mode: "off", label: "Dark", detail: "Nothing, until you turn a knob." },
];

/**
 * Plugins are what FreeSeries knows about particular hardware. One shows up here while its device
 * is plugged in, and its page is built from what that device's table says it can do.
 */
export function Plugins(p: {
  headset: HeadsetFeatures | null;
  state: HeadsetState | undefined;
  channels: { key: string; label: string }[];
  /** The channel the dial sets against Game. None: there is only one channel. */
  balanceWith: string | undefined;
  onBalanceWith(channel: ExtraChannel): void;
  dial: boolean;
  onDial(enabled: boolean): void;
  display: boolean;
  onDisplay(enabled: boolean): void;
  screen: ScreenSettings;
  onScreen(next: ScreenSettings): void;
  /** The user's choices, by "model:key". */
  headsetSettings: Record<string, number>;
  onHeadsetSetting(key: string, value: number): void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  if (!p.headset) {
    return (
      <div className="page">
        <p className="hint">Nothing FreeSeries has a plugin for is plugged in right now.</p>
      </div>
    );
  }
  const status = [
    p.state?.online === false ? "Headset switched off" : p.state?.online ? "Connected" : null,
    p.state?.online && p.state.battery !== null ? `battery ${Math.round(p.state.battery * 100)}%` : null,
    p.state?.online && p.state.micMuted ? "mic muted" : null,
  ].filter(Boolean).join(", ");

  if (open !== p.headset.model) {
    return (
      <div className="page">
        <p className="hint">Extras for the hardware you have plugged in. A plugin appears by itself when its device does.</p>
        <ul className="group">
          <li>
            <button className="row row-link" onClick={() => setOpen(p.headset!.model)}>
              <span className="row-title">{p.headset.model}</span>
              <span className="row-detail">{status}</span>
              <svg className="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" /></svg>
            </button>
          </li>
        </ul>
        <p className="hint hint-below">
          Each plugin is a small table describing a device, written by someone who owns it and shipped with FreeSeries. A headset you'd like to
          see here can be added on GitHub.
        </p>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="actions actions-tight">
        <button className="link" autoFocus onClick={() => setOpen(null)}>
          All plugins
        </button>
      </div>
      <h2>{p.headset.model}</h2>
      <p className="hint">{status}</p>
      <h2>Controls</h2>
          <ul className="group">
            {p.headset.dial && (
              <li>
                <label className="row">
                  <span className="row-title">The ChatMix dial sets the Mixer's balance</span>
                  <input type="checkbox" role="switch" className="switch" checked={p.dial} onChange={(e) => p.onDial(e.target.checked)} />
                </label>
              </li>
            )}
            {p.headset.dial && (
              <li className="row">
                <span className="row-title">Balance Game against</span>
                {p.balanceWith ? <BalanceWith channels={p.channels} value={p.balanceWith} onChange={p.onBalanceWith} /> : <span className="row-detail">No second channel yet</span>}
              </li>
            )}
            {p.headset.dial && p.headset.display && (
              <li>
                <label className={`row${p.dial ? "" : " is-unused"}`}>
                  <span className="row-title">Show the balance on its display while the dial turns</span>
                  <input type="checkbox" role="switch" className="switch" checked={p.display} disabled={!p.dial} onChange={(e) => p.onDisplay(e.target.checked)} />
                </label>
              </li>
            )}
            {p.headset.settings.map((s) => {
              const value = p.headsetSettings[`${p.headset!.model}:${s.key}`];
              return (
                <li key={s.key}>
                  <label className="row">
                    <span className="row-title">{s.label}</span>
                    <select value={value ?? ""} onChange={(e) => p.onHeadsetSetting(s.key, Number(e.target.value))}>
                      {/* The headset doesn't say what it is set to, so until the user picks, we don't pretend to know. */}
                      {value === undefined && <option value="">As it is</option>}
                      {Array.from({ length: s.max - s.min + 1 }, (_, i) => (
                        <option key={i} value={s.min + i}>
                          {s.names[i] ?? s.min + i}
                        </option>
                      ))}
                    </select>
                  </label>
                </li>
              );
            })}
          </ul>
          {p.headset.dial && (
            <p className="hint hint-below">
              {!p.balanceWith && "The dial needs a second channel: add Media or Chat in the Mixer. "}The slider in the Mixer makes the same balance. SteelSeries GG wants the dial for itself, so close it if the dial
              doesn't respond.
            </p>
          )}


      {p.headset.display && (
        <>
          <h2>Display</h2>
          <ul className="group" role="radiogroup" aria-label="What the display shows">
            {SCREEN_MODES.map((m) => (
              <li key={m.mode}>
                <label className="row row-choice">
                  <input type="radio" name="screen" checked={p.screen.mode === m.mode} onChange={() => p.onScreen({ ...p.screen, mode: m.mode })} />
                  <span className="row-title">{m.label}</span>
                  <span className="row-detail">{m.detail}</span>
                </label>
              </li>
            ))}
          </ul>
          <h2>Burn-in protection</h2>
          <ul className="group">
            <li>
              <label className={`row${p.screen.mode === "ours" ? "" : " is-unused"}`}>
                <span className="row-title">Move the FreeSeries screen by a pixel every minute</span>
                <input type="checkbox" role="switch" className="switch" checked={p.screen.shift} onChange={(e) => p.onScreen({ ...p.screen, shift: e.target.checked })} />
              </label>
            </li>
            <li>
              <label className={`row${p.screen.mode === "ours" ? "" : " is-unused"}`}>
                <span className="row-title">Go dark when you are away from the {PC}</span>
                <select value={p.screen.idleMinutes} onChange={(e) => p.onScreen({ ...p.screen, idleMinutes: Number(e.target.value) })}>
                  {[1, 2, 5, 10, 30].map((m) => (
                    <option key={m} value={m}>{`After ${m} min`}</option>
                  ))}
                  <option value={0}>Never</option>
                </select>
              </label>
            </li>
          </ul>
          <p className="hint hint-below">
            An OLED keeps a ghost of whatever sits still on it for months. FreeSeries can only protect the screen while it is the one drawing:
            with the headset's own screen selected, that is up to the headset. The dial and the volume knob show up on the FreeSeries screen;
            anything else you do on the headset gives it its own screen back for ten seconds, so its menu stays usable.
          </p>
        </>
      )}
    </div>
  );
}

/** How loud the voice goes out. On its own, so 20 levels a second don't render the page and its EQ. */
function MicMeter(p: { level(): Promise<number>; running: boolean; /** What it says while it isn't running. */ idle: string }) {
  const bar = useRef<HTMLSpanElement>(null);
  const [db, setDb] = useState(METER_FLOOR_DB);
  useEffect(() => {
    fillMeter(bar.current!, METER_FLOOR_DB, true);
    setDb(METER_FLOOR_DB);
    if (!p.running) return;
    let peak = 0;
    let round = 0;
    return watch(METER_MS, p.level, (level) => {
      peak = Math.max(level, peak * 0.8);
      fillMeter(bar.current!, meterDb(peak), true);
      if (round++ % 4 === 0) setDb(Math.round(meterDb(peak))); // five numbers a second is what one can read
    });
  }, [p.level, p.running]);
  return (
    <>
      <div className="mic-level-head">
        <span className="cap">Level</span>
        <b>{p.running ? (db <= METER_FLOOR_DB ? "Silent" : `${db} dBFS`) : p.idle}</b>
      </div>
      <span className="meter meter-wide" role="meter" aria-label="Mic level" aria-valuemin={METER_FLOOR_DB} aria-valuemax={0} aria-valuenow={db}>
        <span className="meter-bar" ref={bar}>
          <i />
        </span>
      </span>
    </>
  );
}

/** Where the voice goes: a real microphone, background noise removed, into VB-CABLE, which apps see as a microphone. */
export function Mic(p: {
  mics: Device[];
  /** VB-CABLE is there, or was when the mic was switched on. */
  cable: boolean;
  /** The microphone apps pick to get the voice. */
  cableName: string;
  /** The list the cable is in, and the one of the microphones. */
  cableList: ListState;
  list: ListState;
  mic: SavedMic;
  /** The one the mic path uses, or would: first in the list that is there. */
  inUse: string | null;
  /** The headset's model name while it is switched off: Windows still lists its mic. */
  headsetAway: string | null;
  /** Listed by Windows, which won't open them. */
  refused: string[];
  status: MicSnapshot;
  level(): Promise<number>;
  onMic(mic: SavedMic): void;
  onRefresh(): void;
  onCableSite(): void;
  /** The outgoing voice, for the Mic EQ's analyser. Null while the mic is off. */
  spectrum: (() => Promise<number[] | null>) | null;
  onAnalysing(on: boolean): void;
  onUndoEq: (() => void) | null;
  /** Where "Hear yourself" would play. Null: there is no output yet. */
  listenOn: string | null;
}) {
  const [checked, setChecked] = useState(false);
  const mics = p.mics.filter((d) => !isCable(d)); // the cable's own output is what apps listen to, not a mic to clean
  const nameOf = (m: { id: string; name: string }) => mics.find((d) => d.id === m.id)?.name ?? m.name;
  const online = (m: { id: string; name: string }) => (!p.list.known || mics.some((d) => d.id === m.id)) && !(p.headsetAway && nameOf(m).includes(p.headsetAway));
  const available = mics.filter((d) => !p.mic.list.some((m) => m.id === d.id));
  const running = p.mic.on && p.status.running && !p.status.error;

  if (!p.cable && !p.cableList.known) {
    return (
      <div className="page">
        <h2>Virtual microphone</h2>
        <p className="hint">{p.cableList.late && NO_LIST}</p>
      </div>
    );
  }
  if (!p.cable) {
    return (
      <div className="page">
        <h2>Virtual microphone</h2>
        <p className="hint">
          FreeSeries cleans up your microphone and hands the result to Discord, Teams and your games as a microphone of its own. That needs a virtual audio cable: {SYSTEM.cableAbout}
        </p>
        <div className="actions">
          <button className="button button-primary" onClick={p.onCableSite}>
            {SYSTEM.getCable}
          </button>
          <button className="button" onClick={() => (setChecked(true), p.onRefresh())}>
            Check again
          </button>
        </div>
        <p className="hint hint-below" role="status">{p.cableList.late ? NO_LIST : checked ? SYSTEM.cableMissing : SYSTEM.cableInstall}</p>
      </div>
    );
  }
  const inUse = [...mics, ...p.mic.list].find((d) => d.id === p.inUse);
  const broadcast = isBroadcast(inUse?.name);
  const why = p.mic.on ? p.status.why : null;
  return (
    <div className="page page-wide">
      <h2>You talk into</h2>
      {p.mic.list.length > 0 && (
        <DeviceOrder
          items={p.mic.list}
          nameOf={(m) => shortName(nameOf(m)) || "Unknown microphone"}
          stateOf={(m) => (m.id === p.inUse && running ? "active" : online(m) && !p.refused.includes(m.id) ? "online" : "offline")}
          onItems={(list) => p.onMic({ ...p.mic, list, chosen: list.some((m) => m.id === p.mic.chosen) ? p.mic.chosen : null, on: p.mic.on && list.length > 0 })}
          chosen={p.mic.chosen}
          unused={(m) => !p.mic.autoSwitch && m.id !== p.inUse}
          active="In use"
          use="Use this"
          useTitle="Talk into this one now, whatever the order says"
          canUse={p.mic.list.length > 1}
          onUse={(m) => p.onMic({ ...p.mic, chosen: m.id })}
          onUnpin={() => p.onMic({ ...p.mic, chosen: null })}
          detail={(m) => p.refused.includes(m.id) && <small className="is-problem">No sound from it. Replug it, or switch it off and on.</small>}
        />
      )}
      <p className="hint hint-below">
        {p.list.late
          ? NO_LIST
          : p.mic.list.length === 0
          ? "Add the microphone you talk into."
          : p.mic.list.length === 1
            ? available.length > 0 && "Add a second one to fall back on when this one is off or unplugged."
            : p.mic.autoSwitch
              ? p.mic.chosen
                ? `You picked ${shortName(nameOf(p.mic.list.find((m) => m.id === p.mic.chosen) ?? p.mic.list[0]))}, so it is used whenever it is online, whatever the order.`
                : "In your order of preference. When one is switched off or unplugged, the next one goes live by itself."
              : `Only ${shortName(nameOf(p.mic.list.find((m) => m.id === p.mic.chosen) ?? p.mic.list[0]))} is used. It never switches by itself.`}
      </p>
      {p.mic.list.length > 1 && (
        <ul className="group group-below">
          <li>
            <label className="row">
              <span className="row-title">Switch microphones automatically</span>
              <input type="checkbox" role="switch" className="switch" checked={p.mic.autoSwitch} onChange={(e) => p.onMic({ ...p.mic, autoSwitch: e.target.checked })} />
            </label>
          </li>
        </ul>
      )}
      {available.length > 0 && (
        <ul className="group group-below">
          {available.map((d) => (
            <li key={d.id} className="row">
              <span className="row-title">{shortName(d.name)}</span>
              <button className="link" onClick={(e) => (focusNext(e.currentTarget.closest("ul"), '[aria-label="Mic on"]'), p.onMic({ ...p.mic, list: [...p.mic.list, { id: d.id, name: d.name }] }))}>
                Add
              </button>
            </li>
          ))}
        </ul>
      )}

      <h2>Your voice</h2>
      <div className="mic-top">
        <ul className="group">
          <li>
            <label className="row">
              <span className="row-title">
                Remove background noise
                <small>{broadcast ? "NVIDIA Broadcast already does this" : "Fans, keys and room hum, gone between words"}</small>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                disabled={broadcast}
                value={broadcast ? 0 : p.mic.strength}
                onChange={(e) => p.onMic({ ...p.mic, strength: e.target.valueAsNumber })}
                onDoubleClick={() => p.onMic({ ...p.mic, strength: 1 })}
                title="Double-click for all of it"
              />
              <output>{share(broadcast ? 0 : p.mic.strength)}</output>
            </label>
          </li>
          <li>
            <label className="row">
              <span className="row-title">
                Even out loudness
                <small>Quiet words come up, shouts come down</small>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={p.mic.evenOut}
                onChange={(e) => p.onMic({ ...p.mic, evenOut: e.target.valueAsNumber })}
                onDoubleClick={() => p.onMic({ ...p.mic, evenOut: 0 })}
                title="Double-click for off"
              />
              <output>{share(p.mic.evenOut)}</output>
            </label>
          </li>
          <li>
            <label className="row">
              <span className="row-title">
                Mic volume
                <small>{SYSTEM.micVolume}</small>
              </span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={p.mic.volumeDb}
                onChange={(e) => p.onMic({ ...p.mic, volumeDb: e.target.valueAsNumber })}
                onDoubleClick={() => p.onMic({ ...p.mic, volumeDb: 0 })}
                title="Double-click for 0 dB"
              />
              <output>{formatDb(p.mic.volumeDb)}</output>
            </label>
          </li>
          <li>
            <label className="row">
              <span className="row-title">
                Hear yourself
                <small>{p.listenOn ? `On ${p.listenOn}, about 0.1 s late` : "Add your headphones in Devices first"}</small>
              </span>
              <input type="checkbox" role="switch" className="switch" checked={p.mic.monitor && !!p.listenOn} disabled={!p.listenOn} onChange={(e) => p.onMic({ ...p.mic, monitor: e.target.checked })} />
            </label>
          </li>
        </ul>

        <section className="mic-level" aria-label="Your voice">
          <MicMeter level={p.level} running={running} idle={why ? "No signal" : p.mic.on ? "Starting" : "Off"} />
          {/* In the same place, so nothing below moves. */}
          {why ? (
            <p className="hint is-problem">{micProblem(why, shortName(inUse?.name ?? "") || "your microphone").long}</p>
          ) : (
            // Where the peaks of normal speech belong: -18 to -6 dBFS.
            <span className="mic-target" aria-hidden="true">
              <i>Good</i>
            </span>
          )}
          <p className="hint">
            {why === "blocked" ? (
              `Apps that use ${p.cableName} hear silence until you change this. Another microphone won't help: ${OS} blocks them all.`
            ) : why === "off" ? (
              `Apps that use ${p.cableName} hear silence until then. To talk without the headset, use another microphone above.`
            ) : why === "cable" ? (
              <>
                Apps that use {p.cableName} hear silence until this works. Meanwhile, pick your real one in the app.{" "}
                <button className="link" onClick={p.onCableSite}>
                  {SYSTEM.getCable}
                </button>
              </>
            ) : why ? (
              `Apps that use ${p.cableName} hear silence until this works. Meanwhile, add another microphone above, or pick your real one in the app.`
            ) : p.mic.on ? (
              <>
                Talk as you normally do: the loudest parts should reach “Good”. In Discord, Teams and your games, pick <strong>{p.cableName}</strong> as the microphone.{SYSTEM.micOtherEnd}
              </>
            ) : p.inUse ? (
              `While this is off, apps that use ${p.cableName} hear silence. Switch it on at the top, or pick your real microphone in the app.`
            ) : (
              "Add the microphone you talk into first."
            )}
          </p>
        </section>
      </div>

      <h2>Mic EQ</h2>
      <Equalizer preset={p.mic.eq} correction={undefined} bypass={false} accent={channelColor("mic")} morphKey="mic" spectrum={p.spectrum} onAnalysing={p.onAnalysing} onUndo={p.onUndoEq} onPreset={(eq) => p.onMic({ ...p.mic, eq })} />
      <p className="hint">{/^blackhole/i.test(p.cableName) ? "The virtual microphone is BlackHole by Existential Audio, existential.audio/blackhole." : "The virtual microphone is VB-CABLE by VB-Audio Software, www.vb-cable.com. VB-CABLE is donationware; all participations are welcome."}</p>
    </div>
  );
}
