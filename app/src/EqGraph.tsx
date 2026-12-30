import { useEffect, useMemo, useRef, useState } from "react";
import type { Band, Preset } from "./api";
import { DB_RANGE, F_MAX, F_MIN, bandGainDb, clamp, formatDb, formatHz, frequencies, pointDb, totalGainDb } from "./eqmath";
import { watch } from "./pace";

// A log grid the way analysers draw it: every step of the leading digit, decades emphasised.
const GRID_MINOR = [1, 2, 3, 4].flatMap((decade) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => n * 10 ** decade)).filter((hz) => hz > F_MIN && hz < F_MAX);
const DECADES = new Set([100, 1000, 10000]);
const LABEL_HZ = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const GRID_DB = [-12, -6, 0, 6, 12];
const PAD = { left: 36, right: 14, top: 14, bottom: 24 };
const FREQS = frequencies(240);

// Analyser. Levels are tilted 4.5 dB/octave around 1 kHz, the usual analyser convention, so music
// (which falls off towards the treble) fills the display instead of sagging to the right.
const TILT_DB_PER_OCTAVE = 4.5;
const ANALYSER_TOP_DB = -12;
const ANALYSER_BOTTOM_DB = -84;
const FRAME_MS = 1000 / 30;
const RELEASE_DB = 27; // a second: bars fall at that, rise at once

interface Props {
  preset: Preset;
  /** Goes up when something else than an edit here replaced the preset. */
  replaced: number;
  /** A fixed curve underneath (the headphone correction), drawn for reference only. */
  base?: Preset;
  selected: number | null;
  bypass: boolean;
  /** The channel's colour: the curve and the band in hand. */
  accent: string;
  /** False while a preset change is animating: what's drawn isn't what an edit would change. */
  interactive: boolean;
  /** dBFS per log-spaced band of what is playing; null when there is nothing to show. Itself null while nothing plays. */
  spectrum: (() => Promise<number[] | null>) | null;
  onSelect(index: number | null): void;
  onChange(index: number, band: Band): void;
  onAdd(band: Band): void;
  onRemove(index: number): void;
}

export default function EqGraph({ preset, replaced, base, selected, bypass, accent, interactive, spectrum, onSelect, onChange, onAdd, onRemove }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 360 });
  useEffect(() => {
    const observer = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const plot = { w: size.w - PAD.left - PAD.right, h: size.h - PAD.top - PAD.bottom };
  const x = (hz: number) => PAD.left + (Math.log(hz / F_MIN) / Math.log(F_MAX / F_MIN)) * plot.w;
  const y = (db: number) => PAD.top + (0.5 - clamp(db, -DB_RANGE, DB_RANGE) / (2 * DB_RANGE)) * plot.h;
  const hzAt = (px: number) => F_MIN * (F_MAX / F_MIN) ** clamp((px - PAD.left) / plot.w, 0, 1);
  const dbAt = (py: number) => (0.5 - clamp((py - PAD.top) / plot.h, 0, 1)) * 2 * DB_RANGE;

  const line = (gain: (hz: number) => number) => FREQS.map((hz, i) => `${i ? "L" : "M"}${x(hz).toFixed(1)},${y(gain(hz)).toFixed(1)}`).join("");
  const toZero = `L${x(F_MAX)},${y(0)}L${x(F_MIN)},${y(0)}Z`;
  // The curve leaves the preamp out so every handle sits on it; the preamp has its own fader.
  const total = useMemo(() => line((hz) => totalGainDb({ ...preset, preampDb: 0 }, hz)), [preset.bands, size]);
  const baseLine = useMemo(() => (base?.bands.length ? line((hz) => totalGainDb({ ...base, preampDb: 0 }, hz)) : null), [base, size]);
  const fill = useMemo(() => (selected !== null && preset.bands[selected] ? line((hz) => bandGainDb(preset.bands[selected], hz)) + toZero : null), [preset.bands, selected, size]);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { px: e.clientX - r.left, py: e.clientY - r.top };
  };
  const round = (b: Band): Band => ({ ...b, fc: Math.round(b.fc), gainDb: Math.round(b.gainDb * 10) / 10, q: Math.round(b.q * 100) / 100 });

  // A point in hand belongs to the preset it was picked up in.
  const picked = useRef(replaced);
  const drag = (i: number) => (e: React.PointerEvent) => {
    if (!(e.buttons & 1) || picked.current !== replaced) return;
    const { px, py } = local(e);
    const b = preset.bands[i];
    onChange(i, round({ ...b, fc: hzAt(px), gainDb: b.kind === "highPass" ? 0 : dbAt(py) }));
  };
  const nudge = (i: number) => (e: React.KeyboardEvent) => {
    const b = preset.bands[i];
    const step = e.shiftKey ? 5 : 1;
    const louder = (db: number): Band => (b.kind === "highPass" ? b : { ...b, gainDb: clamp(b.gainDb + db, -DB_RANGE, DB_RANGE) });
    const moves: Record<string, Band> = {
      ArrowUp: louder(0.5 * step),
      ArrowDown: louder(-0.5 * step),
      ArrowRight: { ...b, fc: clamp(b.fc * 1.02 ** step, F_MIN, F_MAX) },
      ArrowLeft: { ...b, fc: clamp(b.fc / 1.02 ** step, F_MIN, F_MAX) },
    };
    if (moves[e.key]) onChange(i, round(moves[e.key]));
    else if (e.key === "Delete" || e.key === "Backspace") onRemove(i);
    else return;
    e.preventDefault();
  };

  // Over a point the wheel is the band's width, and only there: anywhere else it scrolls the page. React's own wheel
  // listener is passive and could not keep the page still, so this is a real one.
  const wheel = useRef<(index: number, up: boolean) => void>(() => {});
  wheel.current = (i, up) => {
    const b = preset.bands[i];
    if (interactive && b) onChange(i, round({ ...b, q: clamp(b.q * (up ? 1.1 : 1 / 1.1), 0.1, 10) }));
  };
  useEffect(() => {
    const el = box.current!;
    const turn = (e: WheelEvent) => {
      const band = (e.target as Element).closest<SVGElement>(".handle")?.dataset.band;
      if (band === undefined || e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      wheel.current(Number(band), e.deltaY < 0);
    };
    el.addEventListener("wheel", turn, { passive: false });
    return () => el.removeEventListener("wheel", turn);
  }, []);

  // The analyser paints straight onto a canvas, outside React: 30 frames a second must not
  // re-render the editor. It stops while the window is hidden, and while nothing plays.
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size.w * dpr);
    el.height = Math.round(size.h * dpr); // clears it too
    if (!spectrum) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bottom = PAD.top + plot.h;

    let held: number[] = [];
    let blank = true;
    let drawn = 0;
    const clear = () => {
      if (!blank) ctx.clearRect(0, 0, size.w, size.h); // touching a canvas costs a frame, also when nothing changes on it
      blank = true;
    };
    const fill = ctx.createLinearGradient(0, PAD.top, 0, bottom);
    fill.addColorStop(0, "rgb(237 237 238 / 0.10)");
    fill.addColorStop(1, "rgb(237 237 238 / 0.01)");
    const draw = (levels: number[] | null) => {
      if (!levels) {
        held = [];
        return clear();
      }
      const now = performance.now();
      const fallen = (RELEASE_DB * (now - drawn)) / 1000;
      drawn = now;
      held = levels.map((db, i) => Math.max(db, (held[i] ?? -Infinity) - fallen));
      const points = held.map((db, i) => {
        const hz = F_MIN * (F_MAX / F_MIN) ** ((i + 0.5) / held.length);
        const shown = clamp(db + TILT_DB_PER_OCTAVE * Math.log2(hz / 1000), ANALYSER_BOTTOM_DB, ANALYSER_TOP_DB);
        return [x(hz), bottom - ((shown - ANALYSER_BOTTOM_DB) / (ANALYSER_TOP_DB - ANALYSER_BOTTOM_DB)) * plot.h];
      });
      // A curve through the midpoints rather than a row of corners.
      const contour = new Path2D();
      contour.moveTo(PAD.left, points[0][1]);
      for (let i = 0; i < points.length - 1; i++) {
        contour.quadraticCurveTo(points[i][0], points[i][1], (points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2);
      }
      contour.lineTo(PAD.left + plot.w, points[points.length - 1][1]);
      if (points.every(([, py]) => py >= bottom - 0.5)) return clear(); // silence
      clear();
      blank = false;
      // One live line with a faint fill under it: the curve stays the thing to look at.
      const body = new Path2D(contour);
      body.lineTo(PAD.left + plot.w, bottom);
      body.lineTo(PAD.left, bottom);
      body.closePath();
      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD.left, PAD.top, plot.w, plot.h);
      ctx.clip();
      ctx.fillStyle = fill;
      ctx.fill(body);
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgb(237 237 238 / 0.35)";
      ctx.stroke(contour);
      ctx.restore();
    };

    return watch(FRAME_MS, () => spectrum().catch(() => null), draw);
  }, [spectrum, size]);

  const focused = selected !== null ? preset.bands[selected] : undefined;

  return (
    <div
      ref={box}
      className={`graph${bypass ? " is-bypassed" : ""}${interactive ? "" : " is-morphing"}`}
      onPointerDown={(e) => (e.target as Element).closest(".handle") || onSelect(null)}
      onDoubleClick={(e) => {
        if ((e.target as Element).closest(".handle")) return;
        const { px, py } = local(e);
        onAdd(round({ kind: "peak", fc: hzAt(px), gainDb: dbAt(py), q: 1.41 }));
      }}
    >
      <canvas ref={canvas} className="analyser" style={{ width: size.w, height: size.h }} aria-hidden="true" />
      <svg width={size.w} height={size.h} role="group" aria-label="Frequency response. Double-click to add a band.">
        {GRID_MINOR.map((hz) => (
          <line key={hz} className={DECADES.has(hz) ? "grid grid-major" : "grid"} x1={x(hz)} x2={x(hz)} y1={PAD.top} y2={PAD.top + plot.h} />
        ))}
        {LABEL_HZ.map((hz) => (
          <text key={hz} className="tick" x={x(hz)} y={size.h - 7} textAnchor={hz === F_MIN ? "start" : hz === F_MAX ? "end" : "middle"}>
            {hz >= 1000 ? `${hz / 1000}k` : hz}
          </text>
        ))}
        {GRID_DB.map((db) => (
          <g key={db}>
            <line className={db === 0 ? "grid grid-zero" : "grid grid-major"} x1={PAD.left} x2={PAD.left + plot.w} y1={y(db)} y2={y(db)} />
            <text className="tick" x={PAD.left - 8} y={y(db) + 3.5} textAnchor="end">
              {db > 0 ? `+${db}` : db}
            </text>
          </g>
        ))}
        {fill && <path className="band-fill" d={fill} fill={accent} />}
        {baseLine && <path className="curve-base" d={baseLine} />}
        <path className="curve-body" d={total + toZero} />
        <path className="curve" d={total} stroke={accent} />
        {preset.bands.map((b, i) => (
          <g
            key={i}
            data-band={i}
            className={`handle${selected === i ? " is-selected" : ""}`}
            transform={`translate(${x(b.fc)},${y(pointDb(b))})`}
            style={{ color: accent }}
            tabIndex={0}
            role="slider"
            aria-label={`Band ${i + 1}`}
            aria-valuetext={`${formatHz(b.fc)}, ${b.kind === "highPass" ? "high pass" : formatDb(b.gainDb)}, Q ${b.q}`}
            onFocus={() => onSelect(i)}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              picked.current = replaced;
              onSelect(i);
            }}
            onPointerMove={drag(i)}
            onKeyDown={nudge(i)}
            onDoubleClick={() => onRemove(i)}
          >
            <rect className="handle-hit" x="-16" y="-16" width="32" height="32" />
            <rect className="handle-ring" x="-11" y="-11" width="22" height="22" />
            <rect className="handle-dot" x="-6" y="-6" width="12" height="12" />
          </g>
        ))}
      </svg>

      {focused && interactive && (
        <output
          className={`readout${y(pointDb(focused)) < 64 ? " is-below" : ""}`}
          style={{ left: clamp(x(focused.fc), 86, size.w - 86), top: y(pointDb(focused)) }}
        >
          <b>{selected! + 1}</b>
          <span>{formatHz(focused.fc)}</span>
          <span>{focused.kind === "highPass" ? "High pass" : formatDb(focused.gainDb)}</span>
          <span>Q {focused.q.toFixed(2)}</span>
        </output>
      )}
    </div>
  );
}
