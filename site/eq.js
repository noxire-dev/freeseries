// The EQ at the top of the page. Same filters and the same Footsteps preset as the app (app/src/builtin.ts).
const $ = (id) => document.getElementById(id);
const STEPS = [
  { type: "lowshelf", f: 110, g: -4, q: 0.71 },
  { type: "peaking", f: 250, g: -2, q: 1 },
  { type: "peaking", f: 2500, g: 4, q: 1.2 },
  { type: "peaking", f: 4500, g: 3, q: 1.5 },
  { type: "highshelf", f: 9000, g: 1.5, q: 0.71 },
];
const RATE = 48000, LOW = 20, HIGH = 20000, RANGE = 12;
let bands = STEPS.map((b) => ({ ...b }));
let sound = null; // { context, filters, volume, analyser } once someone pressed Hear it

const x = (f) => Math.log(f / LOW) / Math.log(HIGH / LOW);
const y = (db) => 0.47 - (db / RANGE) * 0.4;

/** Gain in dB of one band at a frequency (the RBJ cookbook, which is also what the browser's own filters use). */
function gainAt(b, f) {
  const A = 10 ** (b.g / 40), w0 = (2 * Math.PI * b.f) / RATE, c = Math.cos(w0), a = Math.sin(w0) / (2 * b.q), r = 2 * Math.sqrt(A) * a;
  const s = b.type === "lowshelf" ? 1 : -1;
  const [b0, b1, b2, a0, a1, a2] = b.type === "peaking"
    ? [1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A]
    : [A * (A + 1 - s * (A - 1) * c + r), s * 2 * A * (A - 1 - s * (A + 1) * c), A * (A + 1 - s * (A - 1) * c - r), A + 1 + s * (A - 1) * c + r, -s * 2 * (A - 1 + s * (A + 1) * c), A + 1 + s * (A - 1) * c - r];
  const w = (2 * Math.PI * f) / RATE, at = (p, q, t) => (p + q * Math.cos(w) + t * Math.cos(2 * w)) ** 2 + (q * Math.sin(w) + t * Math.sin(2 * w)) ** 2;
  return 10 * Math.log10(at(b0, b1, b2) / at(a0, a1, a2));
}

function draw() {
  let line = "", peak = 0;
  for (let i = 0; i <= 200; i++) {
    const f = LOW * (HIGH / LOW) ** (i / 200), db = bands.reduce((sum, b) => sum + gainAt(b, f), 0);
    peak = Math.max(peak, db);
    line += `${i ? "L" : "M"}${i * 5} ${(y(db) * 300).toFixed(1)}`;
  }
  $("curve").setAttribute("d", line);
  $("body").setAttribute("d", `${line}L1000 ${y(0) * 300}L0 ${y(0) * 300}Z`);
  points.forEach((p, i) => {
    const b = bands[i];
    p.style.left = `${x(b.f) * 100}%`;
    p.style.top = `${y(b.g) * 100}%`;
    p.setAttribute("aria-valuenow", b.g.toFixed(1));
    p.setAttribute("aria-valuetext", `${b.g.toFixed(1)} dB at ${Math.round(b.f)} Hz`);
  });
  if (sound) {
    const now = sound.context.currentTime;
    bands.forEach((b, i) => (sound.filters[i].frequency.setTargetAtTime(b.f, now, 0.02), sound.filters[i].gain.setTargetAtTime(b.g, now, 0.02)));
    sound.preamp.gain.setTargetAtTime(10 ** (-peak / 20), now, 0.02); // as the app does: boosts cost level, not clipping
  }
  const same = (list) => bands.every((b, i) => b.g === list[i].g && b.f === list[i].f);
  const flat = bands.every((b) => b.g === 0);
  for (const b of document.querySelectorAll("[data-preset]")) b.setAttribute("aria-pressed", b.dataset.preset === "flat" ? flat : same(STEPS));
}

const points = STEPS.map((b, i) => {
  const p = document.createElement("button");
  p.type = "button";
  p.className = "point";
  p.setAttribute("role", "slider");
  p.setAttribute("aria-label", `Band ${i + 1}`);
  p.setAttribute("aria-valuemin", -RANGE);
  p.setAttribute("aria-valuemax", RANGE);
  const set = (f, g) => {
    bands[i] = { ...bands[i], f: Math.min(16000, Math.max(30, f)), g: Math.min(RANGE, Math.max(-RANGE, g)) };
    draw();
  };
  p.addEventListener("pointerdown", (e) => p.setPointerCapture(e.pointerId));
  p.addEventListener("pointermove", (e) => {
    if (!p.hasPointerCapture(e.pointerId)) return;
    const box = $("graph").getBoundingClientRect();
    set(LOW * (HIGH / LOW) ** ((e.clientX - box.left) / box.width), ((0.47 - (e.clientY - box.top) / box.height) / 0.4) * RANGE);
  });
  p.addEventListener("keydown", (e) => {
    const [df, dg] = { ArrowUp: [1, 0.5], ArrowDown: [1, -0.5], ArrowRight: [1.06, 0], ArrowLeft: [1 / 1.06, 0] }[e.key] ?? [];
    if (!df) return;
    e.preventDefault();
    set(bands[i].f * df, bands[i].g + dg);
  });
  $("graph").append(p);
  return p;
});

/** Eight seconds that loop: someone walks past from left to right while something heavy rumbles. Made here, not recorded. */
function scene(rate) {
  const n = rate * 8, fade = rate / 2, left = new Float32Array(n), right = new Float32Array(n);
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const side of [left, right]) {
    const long = new Float32Array(n + fade);
    let brown = 0, air = 0;
    for (let i = 0; i < long.length; i++) {
      brown = brown * 0.992 + noise() * 0.045;
      air = air * 0.9 + noise() * 0.1;
      long[i] = brown * (0.75 + 0.25 * Math.sin((2 * Math.PI * i) / (rate * 4))) + air * 0.05;
    }
    // The end runs into the start, or the loop would click.
    for (let i = 0; i < n; i++) side[i] = i < fade ? long[i] * Math.sqrt(i / fade) + long[n + i] * Math.sqrt(1 - i / fade) : long[i];
  }
  for (let step = 0; step < 16; step++) {
    const start = Math.round((0.12 + step * 0.49) * rate), pan = step / 15, near = 0.55 + 0.45 * Math.sin(Math.PI * pan);
    for (const [late, hz, decay, level] of [[0, 2300, 0.022, 0.5], [0.07, 4300, 0.03, 0.34]]) {
      const from = start + Math.round(late * rate), w = (2 * Math.PI * hz) / rate, r = 0.93;
      let one = 0, two = 0;
      for (let i = 0; i < rate * 0.16 && from + i < n; i++) {
        const t = i / rate, now = noise() * 0.16 + 2 * r * Math.cos(w) * one - r * r * two;
        two = one;
        one = now;
        const v = now * level * near * Math.min(1, t / 0.002) * Math.exp(-t / decay);
        left[from + i] += v * Math.cos((pan * Math.PI) / 2);
        right[from + i] += v * Math.sin((pan * Math.PI) / 2);
      }
    }
  }
  return [left, right];
}

function build() {
  const context = new AudioContext();
  const buffer = context.createBuffer(2, context.sampleRate * 8, context.sampleRate);
  scene(context.sampleRate).forEach((side, i) => buffer.copyToChannel(side, i));
  const source = new AudioBufferSourceNode(context, { buffer, loop: true });
  const filters = bands.map((b) => new BiquadFilterNode(context, { type: b.type, frequency: b.f, gain: b.g, Q: b.type === "peaking" ? b.q : 1 }));
  const preamp = new GainNode(context), analyser = new AnalyserNode(context, { fftSize: 8192, smoothingTimeConstant: 0.75 }), volume = new GainNode(context, { gain: 0.5 });
  [source, ...filters, preamp, analyser, volume, context.destination].reduce((a, b) => a.connect(b));
  source.start();
  return { context, filters, preamp, analyser };
}

let frame = 0;
function follow() {
  const data = follow.data ??= new Float32Array(sound.analyser.frequencyBinCount);
  sound.analyser.getFloatFrequencyData(data);
  const bin = sound.context.sampleRate / sound.analyser.fftSize;
  let line = "";
  for (let i = 0; i <= 125; i++) {
    const at = (k) => LOW * (HIGH / LOW) ** (k / 125) / bin, from = Math.floor(at(i - 0.5)), to = Math.max(from + 1, Math.ceil(at(i + 0.5)));
    let top = -120;
    for (let k = from; k < to && k < data.length; k++) top = Math.max(top, data[k]);
    line += `${i ? "L" : "M"}${i * 8} ${Math.min(300, Math.max(10, 300 - (top + 100 + 9 * x(LOW * (HIGH / LOW) ** (i / 125))) * 3.6)).toFixed(1)}`;
  }
  $("live").setAttribute("d", `${line}L1000 300L0 300Z`);
  frame = requestAnimationFrame(follow);
}

async function listen(on) {
  if (on) {
    sound ??= build();
    await sound.context.resume();
    draw();
    cancelAnimationFrame(frame);
    follow();
  } else if (sound) {
    await sound.context.suspend();
    cancelAnimationFrame(frame);
    $("live").removeAttribute("d");
  }
  $("listen").setAttribute("aria-pressed", on);
  $("listen").querySelector("span").textContent = on ? "Stop" : "Hear it";
  $("eq-says").textContent = on ? "Switch between Flat and Footsteps, or drag a point." : "Footsteps under a loud rumble. Press Hear it, then switch to Flat.";
}

$("listen").addEventListener("click", () => listen($("listen").getAttribute("aria-pressed") !== "true").catch(() => ($("eq-says").textContent = "This browser won't play it. The curve still moves.")));
document.addEventListener("visibilitychange", () => document.hidden && listen(false));

let moving = 0;
for (const button of document.querySelectorAll("[data-preset]")) button.addEventListener("click", () => {
  cancelAnimationFrame(moving);
  const from = bands, to = STEPS.map((b) => (button.dataset.preset === "flat" ? { ...b, g: 0 } : { ...b })), start = performance.now();
  const length = matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 420;
  const step = (now) => {
    const t = Math.min(1, Math.max(0, (now - start) / length)), e = t === 1 ? 1 : 1 - 2 ** (-10 * t);
    bands = t === 1 ? to : to.map((b, i) => ({ ...b, f: from[i].f * (b.f / from[i].f) ** e, g: from[i].g + (b.g - from[i].g) * e }));
    draw();
    if (t < 1) moving = requestAnimationFrame(step);
  };
  moving = requestAnimationFrame(step);
});

$("grid").innerHTML = [-12, -6, 0, 6, 12].map((db) => `<line x1="0" x2="1000" y1="${y(db) * 300}" y2="${y(db) * 300}"${db ? "" : ' class="zero"'}/>`).join("") + [50, 100, 200, 500, 1000, 2000, 5000, 10000].map((f) => `<line y1="0" y2="300" x1="${x(f) * 1000}" x2="${x(f) * 1000}"/>`).join("");
$("ticks").innerHTML = [[50, "50"], [200, "200"], [1000, "1 kHz"], [5000, "5 kHz"], [10000, "10 kHz"]].map(([f, t]) => `<span style="left:${x(f) * 100}%">${t}</span>`).join("") + [6, -6].map((db) => `<span class="db" style="top:${y(db) * 100}%">${db > 0 ? "+" : "−"}6 dB</span>`).join("");

// A phone can't use the installer, so there the button sends the page on instead.
if (/Android|iPhone|iPad/.test(navigator.userAgent) && navigator.share) for (const get of document.querySelectorAll(".get")) {
  get.textContent = "Send this to your PC";
  get.addEventListener("click", (e) => (e.preventDefault(), navigator.share({ title: document.title, url: location.href }).catch(() => {})));
}
draw();
