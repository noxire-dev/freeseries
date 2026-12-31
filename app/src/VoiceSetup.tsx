import { useEffect, useRef, useState } from "react";
import { FLAT } from "./store";
import type { SavedMic } from "./store";
import { formatDb } from "./eqmath";
import { watch } from "./pace";
import { ENOUGH, LOOK_MS, spoken, tuneVoice } from "./voicetune";
import type { VoiceSettings, VoiceTune } from "./voicetune";

/** Everyday words with deep, open and hissing sounds in them, about fifteen seconds long. */
const READ_THIS =
  "Take the second house on the left, and watch the stairs. I can hear somebody moving around up there. I have six shots, two smokes and no shield, so give me a minute. If they push us, fall back to the garage and wait. Nice, that was close! Next time we should just buy a better car.";

const PLAIN: VoiceSettings = { volumeDb: 0, evenOut: 0, eq: FLAT };
/** The first looks still have the settings from before in them. */
const SKIP = 5;
/** Looks without a word before it says so. */
const PATIENCE = 60;

const change = (from: string, to: string) => (from === to ? `${to}, as it is` : `${from} → ${to}`);
const evenly = (amount: number) => (amount ? `${Math.round(amount * 100)} %` : "Off");

/** Reads a voice on its microphone and offers mic volume, evening out and an EQ for it. Nothing is saved before "Use this". */
export function VoiceSetup(p: {
  mic: SavedMic;
  /** The microphone's name, and whether sound arrives from it. */
  name: string;
  running: boolean;
  muted: boolean;
  thirds(): Promise<number[] | null>;
  onAnalysing(on: boolean): void;
  /** What goes out meanwhile. Null: the saved settings again. */
  onTry(settings: VoiceSettings | null): void;
  onMic(mic: SavedMic): void;
  hear: { on: boolean; possible: boolean; where: string };
  onClose(): void;
}) {
  const [listening, setListening] = useState(false);
  const [said, setSaid] = useState(0);
  const [waited, setWaited] = useState(0);
  const [found, setFound] = useState<VoiceTune | null>(null);
  const [after, setAfter] = useState(true);
  const calls = useRef(p);
  calls.current = p;

  // However this page is left, the saved settings are back.
  useEffect(() => () => calls.current.onTry(null), []);
  useEffect(() => {
    if (!listening || !p.running) return;
    const { thirds, onAnalysing, onTry } = calls.current;
    const looks: number[][] = [];
    let skip = SKIP;
    setSaid(0);
    setWaited(0);
    onTry(PLAIN);
    onAnalysing(true);
    const stop = watch(LOOK_MS, thirds, (look) => {
      if (!look || skip-- > 0) return;
      looks.push(look);
      const heard = spoken(looks).length;
      setSaid(heard);
      setWaited(looks.length);
      if (heard < ENOUGH) return;
      const tune = tuneVoice(looks);
      setFound(tune);
      setAfter(true);
      setListening(false);
      onTry(tune);
    });
    return () => {
      stop();
      onAnalysing(false);
    };
  }, [listening, p.running, p.name]);

  const compare = (withIt: boolean) => {
    setAfter(withIt);
    p.onTry(withIt ? found : null);
  };
  const start = () => {
    setFound(null);
    setListening(true);
  };
  const { volumeDb, evenOut } = p.mic;

  if (found) {
    return (
      <div className="page ear">
        <section className="ear-run voice-run" aria-label="Your voice">
          <p className="ear-question" role="status">{found.does.length ? "This is what your voice needs" : "Your voice needs almost nothing"}</p>
          <ul className="group">
            <li className="row">
              <span className="row-title">Mic volume</span>
              <span className="row-detail is-strong">{change(formatDb(volumeDb), formatDb(found.volumeDb))}</span>
            </li>
            <li className="row">
              <span className="row-title">Even out loudness</span>
              <span className="row-detail is-strong">{change(evenly(evenOut), evenly(found.evenOut))}</span>
            </li>
            <li className="row">
              <span className="row-title">Mic EQ</span>
              <span className="row-detail is-strong">{found.words.join(", ") || "Rumble removed"}</span>
            </li>
            <li>
              <label className="row">
                <span className="row-title">
                  Hear yourself
                  <small>{p.hear.where}</small>
                </span>
                <input type="checkbox" role="switch" className="switch" checked={p.hear.on} disabled={!p.hear.possible} onChange={(e) => p.onMic({ ...p.mic, monitor: e.target.checked })} />
              </label>
            </li>
          </ul>
          <div className="segmented" role="radiogroup" aria-label="What goes out now">
            <button role="radio" aria-checked={!after} onClick={() => compare(false)}>
              Before
            </button>
            <button role="radio" aria-checked={after} onClick={() => compare(true)}>
              After
            </button>
          </div>
          <p className={`hint${found.tooQuiet ? " is-problem" : ""}`}>
            {found.tooQuiet ? "Your microphone is still quiet at the most FreeSeries can add. Turn it up in Windows, or move it closer." : "Talk, and switch between the two. Friends in a call hear the same one."}
          </p>
          <div className="actions">
            <button className="button button-primary" autoFocus onClick={() => (p.onMic({ ...p.mic, volumeDb: found.volumeDb, evenOut: found.evenOut, eq: found.eq }), p.onClose())}>
              Use this
            </button>
            <button className="button" onClick={start}>
              Read again
            </button>
            <button className="button button-quiet" onClick={p.onClose}>
              Keep what I had
            </button>
          </div>
        </section>
      </div>
    );
  }

  const deaf = listening && waited >= PATIENCE && said < 5;
  return (
    <div className="page ear">
      <section className="ear-run voice-run" aria-label="Set up my voice">
        <p className="cap">Read this out loud, the way you talk to friends</p>
        <p className="ear-question voice-text">{READ_THIS}</p>
        <div className="voice-progress" role="progressbar" aria-label="Speech heard" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((100 * said) / ENOUGH)}>
          <i style={{ transform: `scaleX(${Math.min(1, said / ENOUGH)})` }} />
        </div>
        <p className={`hint voice-says${deaf || !p.running ? " is-problem" : ""}`} role="status">
          {!p.running
            ? p.mic.on
              ? `No sound from ${p.name}.`
              : "The microphone is off."
            : p.muted
              ? "Your headset's microphone is muted. Press its mute button."
              : deaf
                ? `I can't hear you over the room. Speak up, or check that ${p.name} is the microphone you talk into.`
                : listening
                  ? said
                    ? "Listening. Keep reading, and start over at the end if you like."
                    : "Listening. Start reading."
                  : "It takes about 15 seconds. FreeSeries then suggests a volume, evening out and an EQ. Nothing is recorded, and apps hear your plain voice meanwhile."}
        </p>
        <div className="actions">
          {!p.running && !p.mic.on ? (
            <button className="button button-primary" onClick={() => p.onMic({ ...p.mic, on: true })}>
              Switch it on
            </button>
          ) : (
            <button className="button button-primary" autoFocus disabled={!p.running || listening} onClick={start}>
              {listening ? "Listening" : "Start"}
            </button>
          )}
          <button className="button" onClick={p.onClose}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}
