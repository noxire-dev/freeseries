/**
 * Two short notes for a mic shortcut pressed inside a game, where nothing on the screen says which way it went: up is
 * on, down is off. They play where the PC plays, so the people in the call don't hear them.
 */
export function micCue(on: boolean) {
  const audio = new AudioContext();
  const level = audio.createGain();
  level.connect(audio.destination);
  const note = (hz: number, at: number) => {
    const tone = audio.createOscillator();
    tone.frequency.value = hz;
    tone.connect(level);
    tone.start(at);
    tone.stop(at + 0.08);
    return tone;
  };
  const from = audio.currentTime + 0.03;
  level.gain.setValueAtTime(0, from);
  level.gain.linearRampToValueAtTime(0.1, from + 0.01);
  level.gain.setValueAtTime(0.1, from + 0.13);
  level.gain.linearRampToValueAtTime(0, from + 0.16);
  const [first, second] = on ? [587, 880] : [587, 392];
  note(first, from);
  note(second, from + 0.08).onended = () => void audio.close(); // left open it would keep the output, and the PC, awake
}
