// How often things happen that could happen on every mouse move, or on every refresh of the display.

/**
 * Asks every `ms`, one question at a time, and hands over the answers. Not while the page is hidden: back in sight it
 * asks at once. At most ten times a second while another window has the focus, which is usually a game. Timers, because animation frames come 240 times a second on a 240 Hz display, needed or not.
 * Returns the way to stop it. An answer that comes after that is dropped, and one that fails is skipped.
 */
export function watch<T>(ms: number, ask: () => Promise<T>, show: (answer: T) => void = () => {}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let next = -Infinity;
  let asking = false;
  let live = true;
  const look = () => {
    clearTimeout(timer);
    if (asking || !live || document.hidden) return;
    asking = true;
    const began = performance.now();
    const late = began - next;
    const step = document.hasFocus?.() === false ? Math.max(ms, 100) : ms;
    next = (late >= 0 && late < step ? next : began) + step; // from when it was due, or every timer's delay would add up
    ask()
      .then((answer) => live && show(answer), () => {})
      .finally(() => {
        asking = false;
        if (live) timer = setTimeout(look, next - performance.now());
      });
  };
  look();
  document.addEventListener("visibilitychange", look);
  return () => {
    live = false;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", look);
  };
}

/** Passes values on at most every `ms`: the first at once, the last one always. `send` hears whether it was held back. */
export function spaced<T>(ms: number, send: (value: T, late: boolean) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  let held: { value: T } | null = null;
  const pass = (value: T, late: boolean) => {
    clearTimeout(timer);
    held = null;
    last = performance.now();
    send(value, late);
  };
  const flush = () => void (held && pass(held.value, true));
  return {
    soon(value: T) {
      const left = last + ms - performance.now();
      // A hidden page's timers run up to a second late, and the app can have quit by then.
      if (left <= 0 || globalThis.document?.hidden) return pass(value, false);
      if (!held) timer = setTimeout(flush, left);
      held = { value };
    },
    /** At once, in place of anything held back. */
    now: (value: T) => pass(value, false),
    /** What is held back goes now. */
    flush,
  };
}
