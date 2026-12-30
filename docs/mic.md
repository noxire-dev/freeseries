# Microphone processing: research notes (2026-09-21)

Goal: capture the real mic, process it in our user-mode engine (noise suppression, EQ, gate), and
have Discord and games see the result as a microphone. That needs either a virtual capture
endpoint or code that runs on the real mic's endpoint. Web research only; nothing installed or
run. Items marked unverified were not confirmed.

## Dead ends

- fxvad: all three signed INFs in FxSound's repo have the capture interface commented out
  (`;AddInterface=%KSCATEGORY_CAPTURE%`); the signed package can't be edited.
- VirtualDrivers/Virtual-Audio-Driver (MIT + MS-PL, speaker + mic): the "Signed" release is signed
  by SignPath Foundation under GlobalSign, not by Microsoft, so it does not load with Secure Boot;
  its README still asks for `testsigning on`, issue #15 (Code 52) is open. DeckX's driver looks
  the same (unverified).
- Microsoft SYSVAD / simpleaudiosample: source only, test certificate.
- Steam Streaming Microphone: its render side only passes audio during a Remote Play session
  (found in ClassicOldSong/Apollo PR 1428); silent otherwise. Proprietary.
- Scream (render only), AudioMirror, SAR, VAW: test signing. Voicemeeter, Muzychenko VAC, NVIDIA
  Broadcast, Wave Link: proprietary, usable only if the user already has them.

## Route A: VB-CABLE as the virtual mic

Our existing shape, pointed the other way: capture the real mic, process, play into "CABLE
Input"; apps pick "CABLE Output" as their microphone. All our code stays in user mode; if we
crash, the mic goes quiet and nothing else.

- Microsoft-signed, widely deployed (Secure Boot chain not inspected: unverified).
- Licence (vb-audio.com/Services/licensing.htm): may be bundled free of charge if the user can
  tell it is VB-Audio's, is told where it comes from (www.vb-cable.com), sees "VB-CABLE is a
  donationware, all participations are welcome" and can donate. Cables A+B and C+D may not be
  bundled. It comes with
  FreeSeries since 0.5.0, unchanged. The readme.txt inside their package says the opposite of that
  page (no other installer without the author's agreement): written confirmation is still open.
- Silent install `VBCABLE_Setup_x64.exe -i -h` as admin, uninstall `-u -h`, reboot advised.
- Buffer ceiling defaults to 7168 samples (~150 ms at 48 kHz), can be lowered to 512; real-world
  latency unverified.
- Closed source. Inside an AGPL installer it is mere aggregation.

## Route B: our own capture APO (no driver)

A user-mode COM DLL that audiodg loads on the real mic's endpoint, the way Equalizer APO does it:
take ownership of `HKLM\...\MMDevices\Audio\Capture\{endpoint}`, write our CLSID into
`FxProperties`, keep the vendor's APO to chain to. Admin once, no kernel code, no EV cert.
Discord, Teams and Zoom open the mic RAW, which skips SFX and MFX but not EFX, so it must
register as an endpoint effect. Latency is one algorithm frame (10 ms for RNNoise). The real mic
becomes the processed mic; no new device.

Costs: Equalizer APO sets `DisableProtectedAudioDG=1`, which weakens audiodg protection for the
whole machine (whether a merely OV-signed APO loads without it: unverified); driver and Windows
updates wipe `FxProperties`; exclusive-mode streams bypass it; our code would run real-time
inside audiodg, so a bug of ours takes down ALL audio; DeepFilterNet is heavy there. Equalizer
APO is GPL-2.0-or-later, reusable from AGPL-3.0.

## Position

Route A first. Route B puts our code inside the Windows audio service and lowers a machine-wide
protection, which is the opposite of what this project is for, and the first thing a reviewer
would flag. Route A reuses the engine we have and fails safe. Route B stays on file as the
no-extra-driver option if VB-CABLE's terms or latency turn out badly.

Experiment for route A: with VB-CABLE installed, capture the mic, run it through a noise
suppressor (`nnnoiseless`, the pure-Rust RNNoise port) and play into CABLE Input; measure the
added latency with `examples/latency.rs` and record Discord's mic test with a keyboard clattering.

## Second pass (2026-10-11)

Checked against primary sources where they could be read; the rest is marked.

**What this PC has.** No VB-CABLE. SteelSeries GG is installed and left a signed "SteelSeries
Sonar Virtual Audio Device" (15.7.9.759) with a "Sonar - Microphone" capture endpoint, not
present while GG is off: proprietary, not ours to use. The "Microphone (FxSound Audio
Enhancer)" capture endpoints in the registry are state 4, not present: stale entries, and the
installed fxvad INF still has `;AddInterface=%KSCATEGORY_CAPTURE%` commented out. Dead end
confirmed. Mics: Arctis Nova Pro Wireless (48 kHz), Realtek array, two webcams.

**VB-CABLE, from its reference manual (rev. 3, October 2024) and licence page.**
- Latency is a pipe of `Max Latency` samples, default 7168 at 48 kHz (150 ms of memory). The
  manual's rule: `Max Latency = 3 x the biggest buffer any client uses`; WASAPI clients at 10 ms
  periods use 480-sample buffers, so 1536 is the floor and 2048 the safe setting. The delay
  through the cable is then a few of those buffers, not the whole pipe. Actual ms: still
  unverified, needs the cable installed and `examples/latency.rs`-style measurement.
- Set the cable's Internal SR to 48000 so nothing is resampled inside it.
- Licence: bundling is allowed as long as the user can see it is VB-Audio's, is told it comes
  from www.vb-cable.com, sees "VB-CABLE is a donationware, all participations are welcome" and
  can donate. A+B and C+D may not be bundled. No written permission is required by the page;
  asking anyway costs one e-mail. Package: VBCABLE_Driver_Pack45, XP to Windows 11 incl. Arm64.
- Signing: the page says nothing. Check the .cat in the driver store after install
  (`Get-AuthenticodeSignature`): Microsoft Windows Hardware Compatibility Publisher means
  attestation or WHQL, both load under Secure Boot.

**Noise suppressors, in Rust, no C toolchain.**
| | nnnoiseless (RNNoise) | deep_filter (DeepFilterNet3) |
|---|---|---|
| Version | 0.5.2 (2026-09-06), BSD-3 | 0.2.5, MIT/Apache-2 |
| Frame | 480 samples = 10 ms at 48 kHz, `process_frame(out, in) -> vad` in 16-bit units | 20 ms windows, 10 ms hop |
| Added latency | 10 ms (one frame); first output frame fades in, discard it | **40 ms** (paper: 2 frames look-ahead) |
| CPU | tiny (measured below) | real-time factor 0.19 single-threaded on an i5-8250U, i.e. ~2 ms per 10 ms |
| Quality | the 2018 model; fine on steady noise, weaker on keyboards | state of the art |

Start with RNNoise: 10 ms, trivially cheap, and the model can be retrained on keyboard
recordings if it falls short. DeepFilterNet is the upgrade if the keyboard test fails, at the
price of 30 ms more on the voice path.

**What Windows already does.** Voice Clarity (Windows 11 24H2+, this PC runs 25H2) is an
AI echo/noise/reverb stage, but only for streams in the Communications signal-processing
mode (Teams, Phone Link, WhatsApp). Discord runs its own Krisp; most games' voice chat runs
nothing. Our stage sits in front of all of them, so a game lobby gets what Discord users get.

**Discord opens the mic raw** (skips SFX/MFX): irrelevant on route A, since the cable's output
is the mic Discord sees and our processing already happened.

**The headset.** The Nova Pro's ClearCast Gen 2 is a bidirectional capsule (marketing: 25 dB of
noise rejection by pickup pattern); the "AI noise cancellation" is Sonar software on the PC, so
with GG off the mic is plain. That is the gap we fill.

**Spike, step 1 (no cable needed).** `examples/micspike.rs` records a mic for ten seconds,
runs RNNoise over it offline, reports the model's cost per frame and the noise floor between
words before and after, and writes `mic-raw.wav` / `mic-denoised.wav` to listen to.

**Step 2 (needs VB-CABLE installed by the user, admin).** A mic session in the engine: capture
the chosen mic, RNNoise, mic EQ, render into CABLE Input; apps pick CABLE Output. Measure the
delay mic -> CABLE Output with a click, Sonar-style sidetone is out of scope (the base station
does sidetone in hardware). Settings: which mic, suppression on/off, a meter.

**Step 1 result (2026-10-11, this PC).** RNNoise costs 0.03-0.04 ms per 10 ms frame (worst 0.28 ms):
nothing. Noise floor between words: Arctis mic -66.6 -> -94.7 dBFS (nobody spoke; the headset's
own floor), Realtek array with room sound -49.4 -> -102.7 dBFS; voice level dropped 7-11 dB
overall, which is the room between words going away. Whether a keyboard goes with it: listen to
`target/mic-spike/*-denoised.wav` next to `*-raw.wav`. Step 2 waits on VB-CABLE.

**Step 2, first run (2026-10-11, VB-CABLE installed, not yet rebooted; its endpoints were live anyway).**
`src/mic.rs` is the mic session: one thread paced by the cable input's render event, draining
the mic (or an output's loopback, for measuring), RNNoise per 480-sample frame, then the same
`Feed` cushion as the output engine into the cable. `freeseries mics`, `freeseries mic <mic#|o<out#>> <cable#> [s] [raw]`.
`examples/miclatency.rs` plays a 1 ms click into an output and listens on a capture endpoint, both
on the performance counter (play time from `IAudioClock`, arrival from the capture packet's QPC).

| Path | Median |
|---|---|
| CABLE Input -> CABLE Output, nothing of ours | **57 ms** |
| monitor loopback -> mic session (raw) -> cable | 106 ms |
| the same with RNNoise | 113 ms |

The cable itself is 57 ms at its default `VBAudioCableWDM_Latency = 7168` (in
`HKLM\SOFTWARE\VB-Audio\Cable`, read at driver start; the control panel changes it live). The
manual's rule for 480-frame WASAPI clients gives 1536 minimum, 2048 safe: expect the cable to drop
to ~15 ms. Our session adds ~49 ms (loopback capture, 12 ms cushion, two periods ahead, RNNoise's
frame alignment, 7 ms measured). A real mic replaces the loopback with its USB delay.
The cable's .cat is signed by Microsoft Windows Hardware Compatibility Publisher: loads under
Secure Boot. `VBAudioCableWDM_SR` is already 48000.

## Step 2 results (2026-10-13)

The path runs end to end: `freeseries mic <mic#> <cable#>` (or `o<out#>` for an output's loopback
as the source, which is how it is measured), RNNoise on unless `raw`, into CABLE Input; apps pick
CABLE Output. `examples/miclatency.rs` plays a 1 ms click into an output once a second and listens
on a capture endpoint, both on the performance counter.

| Path | Median |
|---|---|
| Cable alone (click into CABLE Input, heard on CABLE Output) | 57.5 ms |
| Loopback -> mic session, no RNNoise -> cable, first version | 106 ms |
| Same with RNNoise | 113-119 ms |
| Same after the trim below | 105.4 ms (20 clicks within 1.1 ms) |

**The cable's 57 ms is the cable's default `Max Latency` of 7168 samples, and the registry key the
manual names is not the one the driver reads.** `HKLM\SOFTWARE\VB-Audio\Cable\VBAudioCableWDM_Latency`
is the control panel's copy; set to 2048 and rebooted, the delay did not move. The driver's own copy
is `HKLM\SYSTEM\CurrentControlSet\Services\VB-Cable\VBAudioCableWDM_Latency` (still 7168 here),
read at driver start. The control panel (`C:\Program Files\VB\CABLE\VBCABLE_ControlPanel.exe`,
asks for admin) writes both and also has a live "Current Latency: 3x N smp" setting, default 7168.
Strings in the binary: Max Latency 4096..32768 "requires REBOOT", Current Latency 3x128 .. 3x8192.
Next: set the Services key to 2048 (admin), reboot, measure again; then try the live setting.

**Our share, trimmed from ~62 ms to ~48.** The 12 ms queue cushion is gone: the cable's render
buffer, kept two periods ahead, is the cushion. Only what the queue holds is written (`Feed::ready`),
so a wake without a packet leaves the device one period low and the next wake, with two packets,
fills it back; a device left short for a whole second (mic clock slower than the cable's) is refilled
by stretching the queue (`Feed::hold_back`). The first write waits until two periods are queued, so
the path starts in that state instead of one packet behind. What is left: two 10 ms periods in the
cable's buffer, one packet of capture, the wake phase (0-10 ms), RNNoise's alignment (~7 ms).
Smaller periods (`IAudioClient3`) are not offered by any driver here.

**App side.** Tauri commands `list_mics`, `set_mic`, `set_mic_suppress`, `mic_snapshot`,
`mic_level`, `open_cable_site`; a Mic page (mic picker, noise removal switch, on/off, level meter,
VB-CABLE attribution and donationware notice per the licence). A dead session is reopened after two
seconds; the dev build never opens the mic path (it would double the installed app's). Type-checked
and compile-checked, not yet run in the app. The browser preview shows the page with `npm run dev`;
`?nocable` previews a PC without the cable.

Adjacent: `devices.ts` no longer treats "CABLE Input" as a channel device (it was an alternative to
fxvad once; now it is the mic's cable), and the Devices page hides the cable's inputs from the
output list.

## The cable's names (2026-10-13)

VB-CABLE names its ends from the cable's point of view: "CABLE Input" is where sound goes in, "CABLE
Output" is where it comes out, which reads backwards to everyone else. Setup renames them, the same
property write it uses for the fxvad endpoints (no admin needed): "CABLE Output" becomes **FreeSeries
Mic** (what to pick in Discord), "CABLE Input" becomes **FreeSeries Mic Feed - do not pick**. The
unused "CABLE In 16ch" is disabled through `IPolicyConfig::SetEndpointVisibility` (undocumented, the
same call every device-disabling tool makes; state 0x2 afterwards, back via the Sound control panel's
"Show disabled devices"). The app runs the rename by itself when it sees a cable still under
VB-Audio's names. The interface name "(VB-Audio Virtual Cable)" stays on both, and the app finds
the cable by it.

## Latency key, measured (2026-10-14)

Services key `VBAudioCableWDM_Latency` 7168 -> 2048, rebooted: cable alone 57.5 -> 53.0 ms (8 clicks,
51.9-54.0, one 65.3); full path loopback -> RNNoise -> cable 105-110 ms. The key is the cable's
ring size, not its delay: 5120 samples less bought 4.5 ms. What is left is mostly the two shared-mode
engines on either side of the cable (render pre-roll, capture packet), which no cable setting moves.
The control panel's live "Current Latency" (3x128 .. 3x8192 smp, admin) is the one knob not tried;
expected gain a few ms. Device numbers after the 16ch endpoint was hidden: cable = output 5.

## Strength, EQ, hear yourself (2026-10-14)

Noise removal is a slider: the raw voice, delayed by RNNoise's 480-sample lag (`rnnoise_delay`
test: the correlation peak lands within 4 samples of it, the band gains and pitch filter pull it),
is mixed back in by `1 - strength`, so a half setting is not a comb filter. A mic EQ (`eq::Eq`, mono,
`PresetCell` retuned live, `eq::limit` after it) runs after the denoiser, where the training data
lived. "Hear yourself" opens a second shared render stream on the output in use and writes the
voice to it three periods ahead; the two clocks are not matched (a drop every few minutes if the
headphones run slow, a short gap if fast), and the delay is the whole mic path, about 100 ms.
CLI: `mic <mic#> <cable#> [seconds] [raw] [m<out#>]`.

## Agent tools (2026-10-14)

The MCP endpoint (docs/roadmap.md, "Agent access") gained `get_mic`, `listen_mic` and `set_mic`.
`listen_mic` is the output's `listen` pointed at the voice as it leaves (noise removed, EQ applied):
a `spectrum::Tap` in `mic::Settings`, fed by the mic thread while an agent looks, read through
`mic_spectrum`. It returns the 30-band average and the overall level, so an agent can compare a
spoken passage with a silent one at different strengths. `set_mic` takes the strength and/or the
EQ (same validation as `set_eq`). Checked by `npm run check` against a fake host.

## "Your voice sounds terrible" (2026-10-26)

Looked into without a voice to listen to (the user's mic read -94 dBFS, the headset muted or
nobody talking), so what follows is what could be measured.

- The installed build is the current code (exe 2026-10-19 01:37, HEAD e478057). Windows has both
  endpoints at 100 %, unmuted, no enhancements.
- The log's only mic lines are "the cable is 10 ms short ... stretching", every 11 s to 14 min,
  always 10 ms then 5 ms a second later. That is one mic packet arriving late over the 2.4 GHz
  link, not clock drift (drift would be steady); the feed reads 0.5 % slower for two seconds and
  then 0.5 % faster to let the late packet out again: 9 cents of pitch wobble, not audible on a
  voice. A packet later than the cable's two periods would be a gap, and that was not logged
  because nothing checked for it. Now checked: `AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY` on the
  mic's packets and a wake that finds the cable's buffer empty, one warning per second.
- The processing itself, offline (`examples/micfile.rs`: a 48 kHz WAV through RNNoise and the
  strength mix exactly as `mic.rs` does it, Windows text-to-speech as the voice): during words it
  changes nothing below 3 kHz; with white noise at -40 dBFS it trims 2.5 dB at 6-10 kHz and 4 dB
  above; with noise at -30 dBFS (a loud room) 9 and 13 dB, which is "muffled". Between words it
  takes 8-17 dB off. Strength 0.5 halves all of that. So on a clean headset mic RNNoise is not
  what ruins a voice; in a loud room at strength 1 it dulls it.
- Still open, and the likeliest: Discord's own noise suppression (Krisp), echo cancellation and
  automatic gain control running on a signal that is already gated and denoised. Two suppressors
  in series is the classic "underwater" voice, and AGC pumps on the gated silence between words.

To settle it: `tools/mic-ab.ps1` records the headset mic and "FreeSeries Mic" at the same time
while the user talks, so both can be heard side by side. Run it at strength 0, 0.5 and 1, and
with Discord's noise suppression off.

## The stretch lines come in bursts (2026-10-28)

Over 2026-10-27 the "cable is 10 ms short ... stretching" lines ran at 8-26 an hour most of the
day and 99, 251 and 161 an hour at 13h, 15h and 16h: a mic packet late at the cable's wake every
17 s (median) instead of every few minutes. That is when the headset is in use; with it muted,
`examples/micjitter.rs` saw 9000 packets in 90 s with none more than 15 ms apart and the mic clock
5 ppm off the wall clock. Each event is 2 s of 0.5 % slower then faster, which nobody hears; what
would hurt is a packet later than the cable's 20 ms of cushion, which the installed build (still
2026-10-19) cannot log. The build after it counts those once a second. Until it is installed and
the user talks on the headset, "every 17 s" is the one hard number.

## The stretch lines were phase, not drift (2026-10-29)

Measured while a burst was running (103 lines in 30 min): the Arctis mic delivered 6000 packets in
60 s with none more than 15 ms apart, 11 ppm off the wall clock (`examples/micjitter.rs`), and the
cable's audio clock ran at the wall clock's rate (`examples/cableclock.rs`, silence played into
"FreeSeries Mic Feed", `IAudioClock` against QPC: 0 ppm between 40 and 50 s). Nothing drifts. The
mic and the cable are two 10 ms clocks; when their phases pass through each other, a packet lands
just after the cable's wake, that wake writes nothing, the next one sees two packets and refills
the device. No gap: the device is kept two periods ahead. But the once-a-second sample of "how
short is the device" sometimes landed on the empty wake and called `hold_back` for a shortfall that
was already gone, so the feed read 0.5 % slower for two seconds and 0.5 % faster after: during a
burst the voice wobbled 9 cents up and down continuously. Now the decision uses the least shortfall
seen over the whole second: one empty wake no longer counts, a device short at every write (a
really slower mic clock) still does. The "late wireless packet" reading of 2026-10-26 and 10-28
above was wrong; this is what the lines were.

## The mic dies silently when the headset drops off USB (2026-11-01)

Seen in the log at 20:45:26: "headset: Arctis Nova Pro Wireless went away (The device is not
connected)", the output session died with 0x88890004 (device invalidated) and the engine moved to
the monitor and back within seven seconds. The mic path reads the same base station; its capture
client was invalidated too, but `run` swallowed the error (`Err(_) => break` out of the drain loop)
and went on waiting on the cable's event with no input: no log line, Discord hearing silence until
the mic was switched off and on. Now a capture error ends the session with "mic session died",
and the app's two-second retry brings the mic back once the headset is. This is also the answer
to the open "audio session died 0x88890004" item: the base station leaves USB for a moment.

## First minutes of the counters: the cable kept two periods was one miss from empty (2026-11-02)

The build with the counters went on at 20:57. Within six minutes: "the cable ran dry N time(s)"
nearly every second (N = 1), and twice a two-second burst of 37, 100, 89, 100 while the installer
was still busy. What "ran dry" measured was a wake that found the cable's buffer empty, which with
two periods in hand is what one missed mic packet leaves at the next wake (the two 10 ms clocks
passing through phase; the next wake refills it). That is not a gap by itself: the engine took the
last period at the wake and the next one is written microseconds later. But after a late wake the
cable sat at one period for the two seconds the 0.5 % stretch took to pay the missing period back,
and every one of those 200 wakes was a gap if it came late. Now the cable is kept three periods
ahead: a miss leaves one period in hand, a stall's aftermath two. Mic latency 105 -> 115 ms. The
warning now says what it means ("had nothing in hand at N wakes"), and the first packet's
discontinuity flag, which every stream carries, is no longer counted.

## Three periods did not fit (2026-11-03)

The three-period build logged "the cable stayed 8 ms short of three periods all second" every
second from start. VB-CABLE's default shared buffer is 1056 frames (22 ms): 30 ms never fits, so
the feed was stretched every second for nothing. The cable is now opened with a 40 ms buffer
(it gives 1920 frames when asked), and `ahead` is capped at the buffer size so a cable that
refuses can never cause an endless stretch. The start line now says how much cable room it got.
Meanwhile the "nothing in hand" warnings fell from ~200 per 10 minutes to 5 in half an hour.

## The mic was silent for days after the headset was re-detected (2026-11-12)

From at least 2026-11-09 the log held one line every two seconds: `mic: 0x88890004`. The Arctis
had come back from a USB re-detection as "8- Arctis Nova Pro Wireless" with new endpoint ids;
the saved mic was the "7-" one, which Windows keeps listed as unplugged, so every retry failed
and "FreeSeries Mic" carried silence (the A/B recording of 11-12 was 10 s of digital zero). The
outputs had the same hole: `adoptRenamed` matched names exactly. Now `sameDevice` ignores
Windows' "N- " counter, outputs adopt through it, the mic stores the name it was picked under
and follows it to the new id, and a mic error re-lists the mics so that happens without a restart.

## Two controllers fighting over one lead (2026-11-13)

"The mic is kinda weird sometimes." Two things in the log since 11-12. About 270 one-second
blackouts (the cable had nothing at ~100 wakes): the headset itself, its packets stopped,
the headphones stumbled at the same moments, the base station dropped off USB twice. Not ours.
And ~800 "10 ms short: stretching" lines in pairs every 10-30 s, which were ours: `micjitter`
read the Arctis for 3 minutes (18000 packets, none late, none lost) while the app logged six of
them. The feed's own once-a-second look eased out a packet sitting in its queue as "delay",
but that packet was the cable's lead in transit; the cable then came up 10 ms short and the
mic path stretched it back. Faster, slower, over and over. Now the mic path steers one number,
the cable buffer plus the queue after each write (`steer`): short all second stretches, a bit
over eases, a backlog behind a stall is cut instead of played 2 % fast for seconds.

## Holes turned into a second of broken voice (2026-11-14)

Friends heard the voice cut during calls, not with the headset mic used directly. A separate
recorder on the raw mic saw the headset hold its packets back for ~280 ms at the same instants
FreeSeries logged 50-117 dry wakes. The hole is the headset's; Discord papers over it. Ours was
the second after it: each packet was written as it came, so the cable had nothing in hand at every
wake until the stretch paid three periods back. Now a dry cable is primed again: 30 ms more silence,
then clean voice with the lead back.

## A gate in the pauses, and why not DeepFilterNet (2026-11-20)

DeepFilterNet3 against RNNoise on `mic-ab/headset.wav`: DFN takes more rumble out under speech
and between words, RNNoise leaves the real pauses quieter (-55 against -53 dBFS), and DFN costs
1.7 dB of voice, 20 ms more delay, 12 times the CPU and 24 MB. Not clearly better: not adopted.
Instead, RNNoise's own voice probability now drives a gate (`Gate`): 15 dB down at full strength
once nothing has sounded like voice for 250 ms. On the same recording the pauses went from about
-65 to -80 dBFS and no voiced 100 ms changed. Keyboard clicks in pauses are the case it is for; no
recording of those yet.

## The virtual mic held at 0 dB (2026-12-18)

The voice sounded quieter through FreeSeries than the raw mic. Windows had "FreeSeries Mic" (the
cable's recording end) at 40 %, -14 dB, after every bit of our processing; Discord's automatic gain
control moves that slider. The mic path now finds the cable's recording end (same driver as the
cable input) and puts it back to 100 % when the mic starts and whenever it drops, logging the first
time. Set the level on the real microphone instead.
