---
name: FreeSeries
description: A free, open-source Sonar alternative for Windows, drawn as a record sleeve for sound.
colors:
  ground: "#0b0b0b"
  raise: "#121212"
  line: "#202020"
  line-2: "#2c2c2c"
  line-3: "#444444"
  ink: "#f2f2f2"
  dim: "#9a9a9a"
  faint: "#7c7c7c"
  game: "#ff6a3d"
  media: "#3dd6ff"
  chat: "#c3ff3d"
  mic: "#b48cff"
  amber: "#ffb020"
  red: "#ff5a4f"
typography:
  display:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "tnum"
  title:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.45
    fontFeature: "tnum"
  body:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "tnum"
  small:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "tnum"
  label:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.45
    letterSpacing: "0.14em"
    fontFeature: "tnum"
rounded:
  none: "0px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  xxl: "32px"
components:
  button:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 14px"
    height: "30px"
  button-hover:
    backgroundColor: "{colors.raise}"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    rounded: "{rounded.none}"
    padding: "0 14px"
    height: "30px"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.dim}"
    padding: "0 14px"
    height: "30px"
  segmented-option:
    backgroundColor: "transparent"
    textColor: "{colors.dim}"
    typography: "{typography.small}"
    padding: "0 12px"
    height: "28px"
  segmented-option-checked:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
  text-input:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 10px"
    height: "30px"
  nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.dim}"
    padding: "0 24px"
    height: "36px"
  nav-item-hover:
    backgroundColor: "{colors.raise}"
    textColor: "{colors.ink}"
  popover:
    backgroundColor: "{colors.raise}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "16px"
    width: "380px"
  mute-on:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.ground}"
    typography: "{typography.small}"
    height: "28px"
  badge:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    padding: "1px 8px"
---

# Design System: FreeSeries

## Overview

**Creative North Star: "The Catalog Sleeve"**

The app is a record sleeve for sound. A matte black ground, hairline rules where other apps put cards, square corners everywhere, and the audio itself drawn as stacked white lines receding behind the EQ curve. It reads like a Factory Records catalogue: a few tracked-caps labels, plain sentences, figures that line up. The category's grey rounded cards with one accent are what it refuses.

It is an Operate surface, opened for a minute between games or calls. Density is moderate: 34-48px rows, 1px dividers, one 208px rail and a 56px toolbar framing a single work area. Colour is rationed by meaning. White ink does the work; each channel owns exactly one hue and that hue appears only where that channel is (its square, its curve, its meter, its selected band). Amber means "act on this" and red means "failed or clipping". Nothing else carries colour.

Depth comes from rules and one step of tone (ground to raise), never from shadow. Motion is short colour and background fades (0.15s) and one eased translate on switches; the analyser is the only thing that moves on its own.

**Key Characteristics:**
- Matte black ground (#0b0b0b), one raised tone (#121212) for hover and popovers.
- 1px hairlines in three weights divide everything; no cards, no shadows, 0px radius.
- One hue per channel, used wherever that channel appears and nowhere else.
- Segoe UI Variable with tabular figures throughout; 11px tracked caps for labels.
- Square marks: channel swatches, status dots, EQ handles, slider thumbs, fader caps.
- Signature: the live spectrum as stacked receding hairlines behind the curve.

## Colors

A near-monochrome ink-on-black system with four channel hues and two signal colours.

### Primary
- **Sleeve Ink** (#f2f2f2): all primary text, the primary button fill, the checked segment, the current-page rule in the rail, focus outlines, slider thumbs and fader caps, the Output strip's meter, and the analyser lines (at 0.62 alpha for the live line, fading to 0 for history). White is the accent; the hues are identity.

### Secondary (channel hues)
- **Game Ember** (#ff6a3d): the Game channel.
- **Media Cyan** (#3dd6ff): the Media channel.
- **Chat Lime** (#c3ff3d): the Chat channel.
- **Mic Violet** (#b48cff): the Mic page and its rail entry.

A hue appears on: the 10px swatch beside the channel's name (rail, toolbar title, mixer strip plate), the EQ curve and its 6% body fill, selected handles and band values, the mixer thumbnail curve, the meter's lower 72%, the crossfade end labels, the strip's drop-target rule. A channel not yet set up shows its hue as a 1px outline square only. Unknown keys fall back to ink.

### Tertiary (signals)
- **Signal Amber** (#ffb020): something to act on. The notice square, the Mute-on fill, the reconnecting status dot, mic-error text in the rail, the meter's 88% zone, the DEV tag.
- **Fault Red** (#ff5a4f): offline status dot, the danger link, the delete icon on hover, the meter's top.

### Neutral
- **Ground** (#0b0b0b): the window, inputs, and the readout/flat-state backplates.
- **Raise** (#121212): hover fill on rows, nav, buttons and icon buttons; popover background; selected band column.
- **Line** (#202020): the default hairline. Rail edge, toolbar base, row dividers, strip dividers, meter track.
- **Line 2** (#2c2c2c): control borders (buttons, inputs, selects, segmented, notice, readout, kbd) and the dashed drop zone.
- **Line 3** (#444444): hover borders, popover border, badges, step marks, slider and fader tracks, switch frame.
- **Dim** (#9a9a9a): secondary text, caps labels, unchecked segments, icon strokes.
- **Faint** (#7c7c7c): tertiary text: axis ticks, placeholders, meter scale, rail details, the dashed flat baseline.

### Named Rules
**The One Hue Per Channel Rule.** A channel's hue marks that channel and nothing else. It is never used as a generic accent, a button fill, or a heading colour. A new channel gets a new hue at the same lightness band, and it must appear in every place the existing four do.

**The Signal Rule.** Amber is "act on this", red is "failed or too loud". If it is neither, it is ink, dim or faint.

## Typography

**Body Font:** Segoe UI Variable Text (with Segoe UI, system-ui)
**Label Font:** the same face, 11px, weight 500, tracked 0.14em, uppercase

**Character:** One Windows-native face, so the app sits in the OS like a tool rather than a web page; character comes from tracking and figures, not from a display face. `font-variant-numeric: tabular-nums` is set on the body, so every dB, Hz and Q value aligns in columns.

### Hierarchy
- **Display** (400, 22px): large live figures only: a mixer strip's fader level, the mic's outgoing dBFS. Never prose, never a heading.
- **Title** (600, 15px): the toolbar page title, mixer strip plates, setup step titles.
- **Body** (400, 13px, line-height 1.45): everything readable. Hints cap at 62ch.
- **Small** (400 or 500, 12px): row subtitles, segmented options, Mute, readouts, select cells, log lines, help text under the EQ.
- **Label** (500, 11px, 0.14em, uppercase): section heads (page h2), table row/column heads (Band, Type, Freq, Gain, Q, Preamp), popover group heads, status heads ("Playing on"), the "Preset" field label inside its trigger, single-line state ("Flat · double-click the graph to add a band"), axis ticks (not uppercase).

### Named Rules
**The Caps Name Things Rule.** Tracked caps name a section, a column, a field or a state. They are never decoration above a heading that already says the same thing.

**The Figures Line Up Rule.** Every number is tabular and formatted with its unit and a true minus sign (−4.0 dB, 2.5 kHz, Q 0.71).

## Layout

A fixed window frame: a 208px rail on the left (1px Line on its right edge) and a main column with a 56px toolbar (1px Line below) over the work area. The window has its own title bar; the toolbar is the drag region and ends in three 46px window controls.

The rail, top to bottom: the wordmark (13px/600, 0.04em) with one 18x6px colour code per set-up channel; Mixer (home); one entry per channel (Game, Media, Chat, or a single "Everything") with its swatch and current preset name right-aligned in Faint; Mic with its swatch and on/off state; a 1px rule; Devices and Plugins. Settings sits at the rail bottom (Log opens under it and keeps Settings current). Under a top hairline, the Playing-on status block: a caps head with a 7px square status dot, then the output name in 13px/500, and battery when known. A mic failure adds a second amber block.

Presets are not a page. They live in the channel page's toolbar preset picker; each Mixer strip's preset button opens the same picker.

The work area: pages pad 28px 32px 40px and cap content at 720px; the channel EQ, Mic top section and wide pages cap at 1040px. The channel page is the graph filling the height, then the band table. The Mixer is one column per channel (170-260px, 20px side padding) divided by vertical hairlines, plus a 200px Output column, with the Game/Media crossfade beneath. Rows are 48px min with 16px gaps; table rows 34px.

Spacing rhythm is 4/8/12/16/24/32px, with 10, 14 and 20px used inside dense components (nav gaps, strip gaps, step padding).

## Elevation & Depth

Flat. There are no drop shadows anywhere. Depth is two tones (Ground, Raise) and three hairline weights. The popover is the one floating surface: Raise fill with a Line 3 border, no shadow.

`box-shadow` appears only as an inset 2px rule used as a marker, not elevation: the current rail entry and the current preset row (left edge, ink), a row drop target (top or bottom edge, ink), a mixer strip drop target (top edge, channel hue).

### Named Rules
**The Rules Not Boxes Rule.** Groups are separated by 1px horizontal or vertical rules, never enclosed in a filled, bordered card. The only framed things are controls, the notice, the readout, the popover and the empty drop zone.

## Shapes

Square, everywhere: 0px radius on every control, swatch, dot, badge, popover and handle. Marks are squares at fixed sizes: 10px swatches, 7px status dots and notice squares, 12px EQ handles (22px selection ring), 12px slider thumbs and switch knobs, a 22x8px fader cap. Meters are 3px bars. Icons are 1-1.5px strokes with square caps where they end. The only non-solid border is the 1px dashed Line 2 frame of an empty "Drop apps here" zone.

## Components

### Buttons
- **Shape:** square (0px), 30px tall, 0 14px, 13px weight 500.
- **Default:** transparent with a Line 2 border; hover lifts the border to Line 3 and fills Raise.
- **Primary:** Ink fill and border, Ground text; hover goes to pure white. One per view at most (Install, Save).
- **Quiet:** no border, Dim text, Ink on hover.
- **Disabled:** 0.35 opacity.
- **Link:** Ink text, Faint underline at 3px offset that turns Ink on hover; the danger variant is Red.
- **Icon button:** 28px square, 12px stroke icon in Dim, Raise fill and Ink stroke on hover, Red stroke for delete.

### Segmented control
Toolbar toggles (EQ on / Bypass, Headroom / Loud). A Line 2 frame, options 28px tall at 12px/500 in Dim split by Line 2 rules; the checked option fills Ink with Ground text.

### Inputs / Fields
- **Text:** 30px, Ground fill, Line 2 border, Faint placeholder; focus sets the border to Ink with no glow.
- **Select:** same frame with a 12px Dim chevron drawn in; hover border Line 3.
- **Band cell:** borderless until hover (Line 2) or focus (Ink); selected-band values take the channel hue.
- **Switch:** 36x20 Line 3 frame with a 12px Faint square; checked moves the square 16px (0.18s ease-out) and turns frame and square Ink.
- **Range:** a 1px Line 3 track with a 12px Ink square thumb.

### Navigation
Rail entries are 36px rows, 24px side padding, Dim text. Hover: Ink text on Raise. Current: Ink text with a 2px inset Ink rule on the left edge. Channel entries carry their 10px swatch and the current preset name in 11px Faint, truncated (an edited preset shows a trailing `*`).

### Preset picker
The trigger is a default button reading "PRESET" (11px caps, Faint) then the preset name and a chevron. It opens a 380px popover (Raise, Line 3 border, 16px padding): caps heads "Built in" and "Yours", 36px rows divided by Line 2 with the band count right-aligned in Dim, the current row marked by the inset left rule and weight 600, then a name field with Save, Import file / Copy as text, and a one-line hint linking Devices. The Mixer strips use the same trigger at full strip width.

### Notice
Something to act on: a 1px Line 2 frame, 8px 12px padding with a 7px Amber square at the left, the text in Ink. No fill, no icon.

### Mixer strip (signature)
Plate (swatch + 15px/600 name, device in 12px Dim), a 44px EQ thumbnail framed in Line that takes the channel hue on hover, the preset trigger, an app list of 34px rows with 18px square letter icons, then the fader block: a Faint scale (0, −12, −24, −36, −48), a 3px meter whose fixed gradient runs channel hue to 72%, Amber at 88%, Red at the top (revealed from the bottom, so red shows only when the level is really there), and a 1px fader track with the flat Ink cap. The foot shows the level at 22px and a Mute button that fills Amber when on. Muted strips drop to 0.4 opacity. A channel not set up shows its outlined swatch, one hint and a real "Add … channel" button.

### EQ graph (signature)
A log-frequency plot over a hairline grid (minor 0.035, decade 0.08, zero line 0.22 alpha of Ink), Faint 11px ticks. Behind the curve, the analyser draws the last seconds as stacked 1px Ink contours, each older one a step lower and fainter. The curve is 2.5px in the channel hue over a 6% body fill; band handles are 12px squares (Ground fill, Ink border; selected fills the hue with a 22px ring). Dragging shows a readout (Ground, Line 2 frame, 12px, band number in the hue). Bypass turns the curve into a dashed Faint line and fades the rest. A flat curve shows one caps state line in the top-right corner instead of an empty-state panel.

### Band table
Caps row heads (Band, Type, Freq, Gain, Q) at 56px, 34px rows divided by Line, the selected band column on Raise, "Add band" as a default button, and Preamp split off by a vertical Line rule.

### Setup steps
22px square step marks (Line 3 frame with the number; done fills Ink with a Ground check), 15px/600 titles, 20px vertical padding between hairlines.

## Do's and Don'ts

### Do:
- **Do** separate groups with 1px Line rules and keep everything at 0px radius.
- **Do** use a channel's hue for that channel's swatch, curve, meter and selected values, and nowhere else.
- **Do** mark state with a square: 10px swatch, 7px dot, 12px handle, 2px inset rule for "current".
- **Do** set every number tabular with its unit and a true minus sign.
- **Do** use 11px tracked caps (0.14em) for section, column, field and state names.
- **Do** route "act on this" through the notice (Line 2 frame + Amber square) and failures through Red.
- **Do** open presets from the channel toolbar picker; the Mixer's preset buttons open the same picker.

### Don't:
- **Don't** add cards: no filled, bordered boxes around groups of rows.
- **Don't** add drop shadows or blur; the popover floats on Raise and a Line 3 border.
- **Don't** round a corner or draw a circle for a dot, handle or thumb.
- **Don't** use a channel hue as a general accent, or Amber/Red for decoration.
- **Don't** add a caps eyebrow above a heading or a page title.
- **Don't** introduce a display face or a fifth hue without a fifth channel.
- **Don't** give presets their own page or tab.
