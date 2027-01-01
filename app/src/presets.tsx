import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Preset, SonarApi } from "./api";
import { formatDb, formatPreset } from "./eqmath";
import { SYSTEM } from "./platform/index";
import { sonarPresets } from "./sonar";
import { OFF, spatialLabel } from "./spatial";
import { freeName, reservedName } from "./store";
import type { NamedPreset } from "./store";

/**
 * A button and the panel that floats from it. Outside, Escape and tabbing out close it.
 * `strip`: from a Mixer strip, which scrolls and clips, so it is placed on the window. `above`: from the foot of the page.
 */
function Floating(p: {
  from: "strip" | "below" | "above";
  open: boolean;
  onOpen(open: boolean): void;
  /** What the panel is, for a screen reader. */
  title: string;
  /** The button, where its text isn't enough. */
  label?: string;
  className?: string;
  button: React.ReactNode;
  children(close: (refocus?: boolean) => void): React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!p.open || p.from !== "strip") return;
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
  }, [p.open, p.from]);
  const close = (refocus = true) => {
    p.onOpen(false);
    if (refocus) trigger.current?.focus();
  };
  useEffect(() => {
    if (!p.open) return;
    (box.current?.querySelector<HTMLElement>(".preset-row.is-current") ?? box.current)?.focus();
    const outside = (e: PointerEvent) => box.current?.contains(e.target as Node) || trigger.current?.contains(e.target as Node) || close(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") return close();
      if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || (e.target as HTMLElement).closest("input, select")) return;
      const rows = [...(box.current?.querySelectorAll<HTMLElement>(".preset-row") ?? [])];
      if (!rows.length) return;
      e.preventDefault(); // the list would scroll as well
      const at = rows.indexOf(document.activeElement as HTMLElement);
      rows[at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))].focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [p.open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`picker-anchor is-${p.from}`}>
      <button ref={trigger} type="button" className={`button ${p.className ?? ""}`} aria-label={p.label} aria-haspopup="dialog" aria-expanded={p.open} onClick={() => p.onOpen(!p.open)}>
        {p.button}
      </button>
      {p.open && (
        <div ref={box} className="popover" role="dialog" tabIndex={-1} aria-label={p.title} onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== trigger.current && close(false)}>
          {p.children(close)}
        </div>
      )}
    </div>
  );
}

const CHEVRON = <svg className="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>;

/** The presets there are and the one a channel has, as the menu and the tools both need them. */
interface Shelf {
  builtin: NamedPreset[];
  hideBuiltin: boolean;
  library: NamedPreset[];
  current: string;
}

function read(p: Shelf) {
  const all: NamedPreset[] = [{ name: "Flat", preset: { preampDb: 0, bands: [] } }, ...p.builtin, ...p.library];
  const base = p.current.replace(/ \(edited\)$/, "");
  return {
    all,
    base,
    edited: p.current !== base,
    /** What is loaded is a preset as it was saved, so a rule can name it. */
    saved: p.current === base && all.some((n) => n.name === base),
    /** Hidden built-in presets are out of the lists too, but never one that a list has selected. */
    listed: (...selected: string[]) => all.filter((n) => !p.hideBuiltin || !p.builtin.includes(n) || selected.includes(n.name)),
  };
}

/** What was just added, replaced or deleted, and the way back. */
function Lost(p: { lost: { text: string } | null; onUndo(): void }) {
  return p.lost && (
    <p className="notice" role="status">
      {p.lost.text}
      <button
        key={p.lost.text}
        className="link"
        autoFocus
        onClick={(e) => {
          e.currentTarget.closest<HTMLElement>(".popover")!.focus(); // the button goes away
          p.onUndo();
        }}
      >
        Undo
      </button>
    </p>
  );
}

/**
 * The channel's presets. In a Mixer strip it only picks one, and `onEdit` leads to the rest. On the channel's page it also
 * saves, deletes and hides. What a preset can do besides being picked is in `PresetTools`.
 */
export function PresetPicker(p: Shelf & {
  /** The channel it belongs to. */
  label: string;
  /** In a Mixer strip: opens the channel's page. */
  onEdit?(): void;
  open: boolean;
  onOpen(open: boolean): void;
  onHideBuiltin(hide: boolean): void;
  onLoad(named: NamedPreset): void;
  onFlat(): void;
  onSave(name: string): void;
  onRename(from: string, to: string): void;
  onDelete(name: string): void;
  /** The preset just deleted or replaced. `onLost(true)` brings it back, `onLost(false)` lets it go. */
  lost: { text: string } | null;
  onLost(back: boolean): void;
}) {
  const [name, setName] = useState("");
  /** The preset getting another name, and that name as far as it is typed. */
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => setRenaming(null), [p.open]);
  const strip = p.onEdit !== undefined;
  const { base, edited } = read(p);
  const taken = reservedName(name.trim());
  // "hd600 WARM" is the one they already have, not a second preset beside it.
  const existing = p.library.find((n) => n.name.toLowerCase() === name.trim().toLowerCase());
  const editedOwn = edited && p.library.some((n) => n.name === base);
  const builtin = p.hideBuiltin ? p.builtin.filter((n) => n.name === base) : p.builtin; // the one in use stays to be seen
  const rename = ({ from, to }: { from: string; to: string }) => {
    const name = to.trim();
    const why = reservedName(name) ? "That name belongs to a built-in preset." : p.library.some((n) => n.name !== from && n.name.toLowerCase() === name.toLowerCase()) ? "You already have a preset with that name." : null;
    return (
      <li key={from} className="preset-rename">
        <form
          className="row-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name || why) return;
            e.currentTarget.closest<HTMLElement>(".popover")!.focus(); // the field goes away
            if (name !== from) p.onRename(from, name);
            setRenaming(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation(); // that would close the menu
            e.currentTarget.closest<HTMLElement>(".popover")!.focus();
            setRenaming(null);
          }}
        >
          <input className="text" autoFocus onFocus={(e) => e.target.select()} maxLength={60} value={to} onChange={(e) => setRenaming({ from, to: e.target.value })} aria-label={`New name for ${from}`} />
          <button className="button" disabled={!name || why !== null}>
            Rename
          </button>
        </form>
        {why && <p className="hint" role="status">{why}</p>}
      </li>
    );
  };
  const row = (title: string, about: string, load: () => void, removable = false) => renaming && removable && renaming.from === title ? rename(renaming) : (
    <li key={title} className="preset-item">
      <button className={`preset-row${base === title ? " is-current" : ""}`} aria-current={base === title || undefined} onClick={load}>
        <span className="row-title">{title}</span>
        <span className="row-detail">{base === title && edited ? "edited" : about}</span>
      </button>
      {removable && (
        <>
          <button className="icon-button" onClick={() => setRenaming({ from: title, to: title })} aria-label={`Rename ${title}`} title="Rename">
            <svg viewBox="0 0 12 12"><path d="M2 10l.6-2.4L8.2 2l1.8 1.8-5.6 5.6L2 10z" /></svg>
          </button>
          <button className="icon-button is-danger" onClick={() => p.onDelete(title)} aria-label={`Delete ${title}`} title="Delete">
            <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
          </button>
        </>
      )}
    </li>
  );

  return (
    <Floating
      from={strip ? "strip" : "below"}
      open={p.open}
      onOpen={(open) => {
        p.onOpen(open);
        if (!open) p.onLost(false);
      }}
      title={`Presets for ${p.label}`}
      label={strip ? `Preset for ${p.label}: ${p.current}` : undefined}
      className="preset-trigger"
      button={
        <>
          {!strip && <span className="preset-trigger-label">Preset</span>}
          <span className="preset-trigger-name">{p.current}</span>
          {CHEVRON}
        </>
      }
    >
      {(close) => {
        const pick = (named: NamedPreset) => () => {
          p.onLoad(named);
          close();
        };
        const rows = (list: NamedPreset[], removable: boolean) => (
          <ul className="preset-list">
            {list.map((n) => row(n.name, n.about ?? `${n.preset.bands.length} ${n.preset.bands.length === 1 ? "band" : "bands"}`, pick(n), removable))}
          </ul>
        );
        return (
          <>
            <ul className="preset-list">
              {row("Flat", "no change", () => {
                p.onFlat();
                close();
              })}
            </ul>
            {(!strip || p.library.length > 0) && <h3 className="cap">Yours</h3>}
            {p.library.length > 0 ? rows(p.library, !strip) : !strip && <p className="hint">Nothing saved yet. Tune a curve, then name it below.</p>}
            {!strip && (
              <>
                <Lost lost={p.lost} onUndo={() => p.onLost(true)} />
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
              </>
            )}
            {(!strip || builtin.length > 0) && (
              <div className="popover-head">
                <h3 className="cap">Built in</h3>
                {!strip && (
                  <button className="link" aria-label={p.hideBuiltin ? "Show built-in presets" : "Hide built-in presets"} title={`Here, in the Mixer, in the ${SYSTEM.trayMenu} and for the preset shortcuts`} onClick={() => p.onHideBuiltin(!p.hideBuiltin)}>
                    {p.hideBuiltin ? "Show" : "Hide"}
                  </button>
                )}
              </div>
            )}
            {builtin.length > 0 && rows(builtin, false)}
            {p.onEdit && (
              <div className="popover-foot">
                <button className="button" onClick={p.onEdit}>
                  Edit the {p.label} EQ
                </button>
              </div>
            )}
          </>
        );
      }}
    </Floating>
  );
}

/** Under the bands on the channel's page: what loads a preset by itself, two of them compared, and presets from elsewhere. */
export function PresetTools(p: Shelf & {
  /** The channel it belongs to. */
  label: string;
  sound: Preset;
  path: Path;
  /** Resolves to the codes of the filters it had to leave out. */
  onImport(name: string, text: string): Promise<string[]>;
  sonar: SonarApi;
  /** Adds presets to the library, without loading one. */
  onAdd(presets: NamedPreset[]): void;
  /** The presets just added. `onLost(true)` takes them out again, `onLost(false)` lets it be. */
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
  const [open, setOpen] = useState<"path" | "rules" | "compare" | "import" | null>(null);
  const { all, base, saved, edited, listed } = read(p);
  const count = p.apps.rules.length;
  const does = [count && `${count} ${count === 1 ? "app" : "apps"}`, p.device?.rule && "this output"].filter(Boolean).join(", ");
  const tool = (which: "path" | "rules" | "compare" | "import", title: string, detail: string, body: (close: (refocus?: boolean) => void) => React.ReactNode) => (
    <Floating
      from="above"
      open={open === which}
      onOpen={(on) => {
        setOpen((now) => (on ? which : now === which ? null : now)); // the one just opened has taken its place already
        if (!on) p.onLost(false);
      }}
      title={title}
      className="tool"
      button={
        <>
          {title}
          {detail && <small>{detail}</small>}
        </>
      }
    >
      {body}
    </Floating>
  );
  return (
    <div className="eq-tools">
      {tool("path", "Signal path", "", () => <SignalPath label={p.label} current={p.current} sound={p.sound} {...p.path} />)}
      {tool("rules", "Auto-load", does, () => <Rules {...p} base={base} saved={saved} listed={listed} />)}
      {tool("compare", "Compare blind", "", (close) => <Compare all={all} listed={listed} base={base} edited={edited} onCompare={(a, b) => (close(false), p.onCompare(a, b))} />)}
      {tool("import", "Import or copy", "", (close) => <Import {...p} close={close} />)}
    </div>
  );
}

type Read = ReturnType<typeof read>;

/** What the channel's sound goes through besides its EQ. Null: this channel, or this system, doesn't have it. */
interface Path {
  spatial: string | null;
  noise: number | null;
  evenOut: number;
  /** What the fader, the balance and Mute leave of it, 0 to 1. */
  gain: number;
  correction: NamedPreset | null;
  output: string | null;
  bypass: boolean;
  loud: boolean;
}

/** Everything between the app and the ears, in the order the engine does it (`src/strip.rs`). */
function SignalPath(p: Path & { label: string; current: string; sound: Preset }) {
  const percent = (v: number) => (v > 0 ? `${Math.round(v * 100)} %` : null);
  const curve = ({ preampDb, bands }: Preset) =>
    !bands.length && !preampDb ? null : [`${bands.length} ${bands.length === 1 ? "band" : "bands"}`, preampDb && (p.loud && preampDb < 0 ? "preamp skipped by Loud" : `preamp ${formatDb(preampDb)}`)].filter(Boolean).join(", ");
  /** `does` null: it lets the sound through as it is. */
  const step = (name: string, does: string | null, detail?: string | null) => (
    <li key={name} className={does === null ? "is-idle" : undefined}>
      <span className="row-title">{name}</span>
      <span className="row-detail">{does ?? "Off"}</span>
      {does !== null && detail && <small>{detail}</small>}
    </li>
  );
  const eq = (name: string, loaded: string, preset: Preset | undefined) => (p.bypass ? step(name, null) : step(name, preset && curve(preset) ? loaded : null, preset && curve(preset)));
  return (
    <>
      <h3>{p.label}</h3>
      <ol className="path">
        {p.spatial !== null && step("Spatial sound", p.spatial === OFF ? null : spatialLabel(p.spatial))}
        {p.noise !== null && step("Remove noise", percent(p.noise))}
        {step("Even out loudness", percent(p.evenOut))}
        {eq("EQ", p.current, p.sound)}
        {step("Volume and balance", p.gain === 0 ? "Silent" : formatDb(20 * Math.log10(p.gain)))}
      </ol>
      <h3>All channels together{p.output && `, on ${p.output}`}</h3>
      <ol className="path">
        {eq("Headphone correction", p.correction?.name ?? "", p.correction?.preset)}
        {step("Limiter", "Always on", "Only touches peaks close to full scale.")}
      </ol>
      <p className="hint">{p.bypass ? "The EQ is off: that skips the channel's EQ and the correction. The rest still works." : "“EQ off” skips the EQ and the headphone correction. The rest stays on."}</p>
    </>
  );
}

function Rules(p: Pick<Parameters<typeof PresetTools>[0], "label" | "apps" | "onAppRule" | "device" | "onRule"> & Pick<Read, "base" | "saved" | "listed">) {
  const { base, saved, listed } = p;
  const [app, setApp] = useState("");
  const addable = (p.apps.open ?? []).filter((name) => !p.apps.rules.some((rule) => rule.app === name));
  return (
    <>
      <h3>When an app opens</h3>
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
          ? "Save this sound in the preset menu first: an app loads a saved preset."
          : !p.apps.open
            ? "Start audio to pick an app."
            : addable.length > 0 || p.apps.rules.length > 0
              ? `The list has the apps on ${p.label} that are open now. Closing one brings back the sound from before.`
              : `Open the game first. Apps on ${p.label} show up here once they make sound.`}
      </p>
      <h3>On this output</h3>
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
                  "Save this sound in the preset menu first: a device loads a saved preset."
                )}
              </p>
            </>
          );
        })()
      )}
    </>
  );
}

function Compare(p: Pick<Read, "all" | "listed" | "base" | "edited"> & { onCompare(a: NamedPreset, b: NamedPreset): void }) {
  const { all, listed } = p;
  const first = all.some((n) => n.name === p.base) ? p.base : "Flat";
  const [pair, setPair] = useState<[string, string]>([first, (listed().find((n) => n.name !== first) ?? all.find((n) => n.name !== first)!).name]);
  return (
    <>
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
      {p.edited && <p className="hint">Your unsaved edit isn't in these lists. Save it in the preset menu to compare it.</p>}
      <p className="hint">Plays the two as 1 and 2 in a random order, at the same loudness, so the louder one can't win by being louder.</p>
    </>
  );
}

function Import(p: Pick<Parameters<typeof PresetTools>[0], "sound" | "onImport" | "sonar" | "library" | "onAdd" | "lost" | "onLost" | "onDevices"> & { close(refocus?: boolean): void }) {
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [sonar, setSonar] = useState(false);
  /** The text being pasted. Null: that isn't open. */
  const [pasted, setPasted] = useState<string | null>(null);
  const { close } = p;
  const load = (name: string, text: Promise<string>) => {
    setError(undefined);
    text.then((text) => p.onImport(name, text)).then(
      (skipped) => (skipped.length ? setError(`Loaded, without ${skipped.length === 1 ? "one filter" : `${skipped.length} filters`} FreeSeries doesn't have (${[...new Set(skipped)].join(", ")}). It will sound different.`) : close()),
      (err) => setError(String(err.message ?? err)),
    );
  };
  return (
    <>
      <div className="popover-actions import-actions">
        <label className="button">
          Import file
          <input
            type="file"
            accept=".txt,text/plain"
            className="visually-hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ""; // so picking the same file again still fires
              if (file) load(file.name.replace(/(\s*ParametricEQ)?\.txt$/i, ""), file.text());
            }}
          />
        </label>
        <button type="button" className="button" aria-expanded={pasted !== null} onClick={() => (setPasted(pasted === null ? "" : null), setSonar(false), setError(undefined))}>
          Paste text
        </button>
        <button
          className="button"
          onClick={() => navigator.clipboard.writeText(formatPreset(p.sound)).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)), (err) => setError(String(err.message ?? err)))}
        >
          {copied ? "Copied" : "Copy as text"}
        </button>
        {SYSTEM.sonar && (
          <button type="button" className="button" aria-expanded={sonar} onClick={() => (setSonar(!sonar), setPasted(null), setError(undefined))}>
            From Sonar
          </button>
        )}
      </div>
      {pasted !== null && (
        <form
          className="paste-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (pasted.trim()) load("Pasted", Promise.resolve(pasted));
          }}
        >
          <textarea className="text" autoFocus rows={6} spellCheck={false} placeholder={"Preamp: -6.0 dB\nFilter 1: ON PK Fc 100 Hz Gain 3.0 dB Q 1.00"} value={pasted} onChange={(e) => setPasted(e.target.value)} aria-label="Preset as text" />
          <button className="button" disabled={!pasted.trim()}>
            Load it
          </button>
        </form>
      )}
      {error && <p className="notice" role="status">{error}</p>}
      {sonar ? (
        <>
          <Lost lost={p.lost} onUndo={() => p.onLost(true)} />
          <SonarImport api={p.sonar} library={p.library} onAdd={p.onAdd} />
        </>
      ) : (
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
      )}
    </>
  );
}

/** The presets someone made in Sonar, to tick and take over. Asks when it is shown, not before. */
function SonarImport(p: { api: SonarApi; library: NamedPreset[]; onAdd(presets: NamedPreset[]): void }) {
  const box = useRef<HTMLDivElement>(null);
  /** Null: Sonar isn't on this PC. */
  const [found, setFound] = useState<ReturnType<typeof sonarPresets> | null>();
  const [failed, setFailed] = useState(false);
  const [left, setLeft] = useState<number[]>([]);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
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
    <div ref={box} className="sonar">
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
