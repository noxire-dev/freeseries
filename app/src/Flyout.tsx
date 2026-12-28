import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FlyoutApi } from "./api";
import { muteId, volumeId } from "./tray";
import type { FlyoutState } from "./tray";

const Check = () => (
  <svg className="check" viewBox="0 0 12 12" aria-hidden="true">
    <path d="M2 6.5 4.8 9 10 3.5" />
  </svg>
);

const ANSWERS_MS = 500;

/**
 * One channel: its volume and its mute. The slider shows the hand, not the answers coming back: those of a drag are still
 * on their way when it is let go, so it follows the app again once they have stopped.
 */
function ChannelRow(p: { channel: FlyoutState["channels"][number]; onPick(id: string): void }) {
  const { key, label, color, volume, muted } = p.channel;
  const [held, setHeld] = useState<number | null>(null);
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (down || held === null) return;
    const settled = setTimeout(() => setHeld(null), ANSWERS_MS);
    return () => clearTimeout(settled);
  }, [down, held, volume]);
  const shown = held ?? volume;
  return (
    <li className={`flyout-channel${muted ? " is-muted" : ""}`} style={{ "--channel": color } as React.CSSProperties}>
      <i className="swatch" aria-hidden="true" />
      <span className="row-title">{label}</span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={shown}
        style={{ "--at": `${shown * 100}%` } as React.CSSProperties}
        aria-label={`${label} volume`}
        onChange={(e) => {
          setDown(true);
          setHeld(e.target.valueAsNumber);
          p.onPick(volumeId(key, e.target.valueAsNumber));
        }}
        onPointerUp={() => setDown(false)}
        onKeyUp={() => setDown(false)}
        onBlur={() => setDown(false)}
      />
      <output>{Math.round(shown * 100)}</output>
      <button className="icon-button" aria-pressed={muted} aria-label={`Mute ${label}`} title={muted ? `Unmute ${label}` : `Mute ${label}`} onClick={() => p.onPick(muteId(key))}>
        <svg viewBox="0 0 16 16">
          <path d="M2.5 6v4h2.6L8.5 13V3L5.1 6z" />
          <path d={muted ? "M11 6l3.5 4M14.5 6 11 10" : "M11 5.8a3.2 3.2 0 0 1 0 4.4M12.8 4a5.8 5.8 0 0 1 0 8"} />
        </svg>
      </button>
    </li>
  );
}

/** The panel over the tray icon. The main window owns everything in it; this shows it and says what was clicked. */
export default function Flyout({ api }: { api: FlyoutApi }) {
  const [state, setState] = useState<FlyoutState | null>(null);
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stop = api.subscribe(setState);
    api.state().then((first) => setState((now) => now ?? first), () => {});
    const key = (e: KeyboardEvent) => e.key === "Escape" && api.hide();
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      void stop.then((unsubscribe) => unsubscribe());
    };
  }, [api]);
  const ready = state !== null;
  useLayoutEffect(() => {
    if (!ready) return;
    const fit = () => void api.fit(page.current!.scrollHeight + 2); // the frame's two edges
    fit(); // the window waits for this, and a hidden one gets no frames for the observer to work in
    const watch = new ResizeObserver(fit);
    watch.observe(page.current!.firstElementChild!);
    return () => watch.disconnect();
  }, [api, ready]);
  if (!state) return null;
  const pick = (id: string) => void api.pick(id);

  const choices = (items: { id: string; name: string; active: boolean; detail?: string | null; away?: boolean; problem?: string | null }[], kind: string, label: string) => (
    <ul className="flyout-list" aria-label={label}>
      {items.map((d) => (
        <li key={d.id}>
          <button className={`flyout-row${d.active ? " is-current" : ""}${d.away ? " is-away" : ""}`} aria-pressed={d.active} title={d.name} onClick={() => pick(`${kind}:${d.id}`)}>
            <Check />
            <span className="row-title">{d.name}</span>
            {(d.problem ?? d.detail) && <small className={d.problem ? "is-problem" : undefined}>{d.problem ?? d.detail}</small>}
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="flyout" ref={page}>
      <div>
        <section>
          <header>
            <h2 className="cap">Play on</h2>
          </header>
          {choices(state.outputs.map((o) => ({ ...o, active: o.active && state.running, detail: o.away ? "Off" : o.battery === null ? null : `Battery ${Math.round(o.battery * 100)} %` })), "output", "Play on")}
          {!state.running && (
            <div className="flyout-stopped" role="status">
              Audio is stopped
              <button className="button button-primary" onClick={() => pick("running")}>
                Start
              </button>
            </div>
          )}
        </section>
        <section>
          <header>
            <h2 className="cap">Volume</h2>
          </header>
          <ul className="flyout-list">
            {state.channels.map((c) => (
              <ChannelRow key={c.key} channel={c} onPick={pick} />
            ))}
          </ul>
        </section>
        {state.micOn !== null && (
          <section>
            <header>
              <label>
                <span className="cap">Mic</span>
                <input type="checkbox" role="switch" className="switch" aria-label="Mic on" checked={state.micOn} onChange={() => pick("mic")} />
              </label>
            </header>
            {choices(state.mics, "usemic", "Talk into")}
          </section>
        )}
        <footer>
          <label>
            <span className="cap">EQ</span>
            <input type="checkbox" role="switch" className="switch" aria-label="EQ on" checked={state.eqOn} onChange={() => pick("bypass")} />
          </label>
          <button className="button" onClick={() => api.openApp()}>
            Open FreeSeries
          </button>
        </footer>
      </div>
    </div>
  );
}
