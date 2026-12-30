---
name: FreeSeries
description: A free, open-source Sonar alternative for Windows, drawn as a record sleeve for sound.
colors:
  ground: "#111214"
  rail: "#0d0e10"
  surface: "#17181b"
  popover: "#1a1b1e"
  raise: "#1f2125"
  raise-hover: "#272a2f"
  well: "#0c0d0f"
  line: "#26282c"
  line-2: "#33363b"
  line-3: "#4a4d53"
  ink: "#ededee"
  dim: "#a4a6ab"
  faint: "#85878d"
  game: "#ff6a3d"
  media: "#3dd6ff"
  chat: "#c3ff3d"
  mic: "#b48cff"
  amber: "#ffb020"
  red: "#ff5a4f"
  go: "#4ade80"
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
  heading:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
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
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.45
    fontFeature: "tnum"
rounded:
  mark: "3px"
  tag: "4px"
  control: "6px"
  well: "8px"
  panel: "10px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  xxl: "28px"
components:
  button:
    backgroundColor: "{colors.raise}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "32px"
  button-hover:
    backgroundColor: "{colors.raise-hover}"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "32px"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.dim}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "32px"
  segmented:
    backgroundColor: "{colors.well}"
    rounded: "{rounded.well}"
    padding: "2px"
  segmented-option:
    backgroundColor: "transparent"
    textColor: "{colors.dim}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "28px"
  segmented-option-checked:
    backgroundColor: "{colors.line-2}"
    textColor: "{colors.ink}"
  text-input:
    backgroundColor: "{colors.well}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "32px"
  band-cell:
    backgroundColor: "{colors.well}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 8px"
    height: "28px"
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.panel}"
    padding: "0 16px"
  nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.dim}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "34px"
  nav-item-hover:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
  nav-item-current:
    backgroundColor: "{colors.raise}"
    textColor: "{colors.ink}"
  popover:
    backgroundColor: "{colors.popover}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    padding: "14px"
    width: "380px"
  preset-row-current:
    backgroundColor: "{colors.line-2}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "34px"
  mute-on:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.ground}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    height: "28px"
  badge:
    backgroundColor: "{colors.line-2}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.tag}"
    padding: "1px 8px"
---

# Design System: FreeSeries

## Overview

**Creative North Star: "The Sleeve, Softened"**

A dark audio tool where the sound itself is the picture. The EQ curve in its channel's colour, with the live spectrum as one quiet white line behind it, is the hero of every channel page. Around it, everything is a control that looks like a control: panels with a soft radius, filled buttons, fields sunk into wells, rounded switches. It sits between the strict record-sleeve look it started from and classic grey utility software, keeping the first one's colour discipline and the second one's legibility.

It is an Operate surface, opened for a minute between games or calls. Density is moderate: 34-50px rows, one 208px rail on a darker tone and a 56px toolbar framing a single work area of rounded panels. Colour is rationed by meaning. Ink and greys do the work; each channel owns exactly one hue and that hue appears only where that channel is (its swatch, its curve, its meter, its selected band). Amber means "act on this", red means "failed or clipping", green means "running".

Depth is tonal: rail below ground, ground below surface, surface below raise. The one floating thing, the preset popover, carries the only soft shadow. Motion is short colour and background fades (0.15s) and one eased translate on switches; the analyser is the only thing that moves on its own.

**Key Characteristics:**
- Cool near-black ground (#111214) with a darker rail; groups sit on rounded surface panels (#17181b, 1px Line border, 10px radius).
- Controls are filled and rounded at 6px; fields sit in a darker well.
- One hue per channel, used wherever that channel appears and nowhere else.
- Segoe UI Variable with tabular figures throughout; labels in sentence case at 12px.
- Round status dots, round slider thumbs, rounded switches; EQ handles are rounded squares.
- Signature: the live spectrum as a single line behind the channel-coloured curve. No trails: the owner found them tiring.

## Colors

A cool-grey dark system with four channel hues and three signal colours.

### Primary
- **Ink** (#ededee): primary text, the primary button fill, focus outlines (at 0.7 alpha), slider thumbs and fader caps, the checked switch track, the Output strip's meter, and the analyser line. White is the working colour; the hues are identity.

### Secondary (channel hues)
- **Game Ember** (#ff6a3d): the Game channel.
- **Media Cyan** (#3dd6ff): the Media channel.
- **Chat Lime** (#c3ff3d): the Chat channel.
- **Mic Violet** (#b48cff): the Mic page, its rail entry and its outgoing-level meter.

A hue appears on: the 10px swatch beside the channel's name (rail, toolbar title, mixer strip plate), the EQ curve and its 8% body fill, band handles on hover and when selected, the selected band's number, cells and readout number, the mixer thumbnail curve, the meter's lower 72%, the crossfade end labels, and a mixer strip's border when something is dragged over it. A channel not yet set up shows its hue as an outlined swatch only. Unknown keys fall back to Ink.

### Tertiary (signals)
- **Signal Amber** (#ffb020): something to act on. The notice (as a 0.07 fill, 0.3 border and a pale amber text), the Mute-on fill, the reconnecting status dot, mic-error text in the rail, the meter's 88% zone, the "dev" tag (0.15 fill).
- **Fault Red** (#ff5a4f): offline status dot, the danger link, the delete icon on hover, the meter's top.
- **Running Green** (#4ade80): the running/online status dot and a done setup step. Nothing else.

### Neutral
- **Ground** (#111214): the work area behind the panels.
- **Rail** (#0d0e10): the sidebar, one step below Ground.
- **Surface** (#17181b): panels: settings groups, the graph, the band table, mixer strips, the crossfade, the mic level, the setup steps. Also the hover fill for rail entries.
- **Popover** (#1a1b1e): the preset popovers only.
- **Raise** (#1f2125): button and select fill, app rows, the current rail entry, readout, hover fill for quiet buttons, icon buttons and preset rows. Hovered buttons and app rows go one step lighter (#272a2f).
- **Well** (#0c0d0f): inside fields: text inputs, band cells, the segmented control's tray, the mixer EQ thumbnail, meter and fader tracks.
- **Line** (#26282c): panel borders, row dividers inside panels, rail edge, toolbar base, band-cell border.
- **Line 2** (#33363b): control borders (buttons, inputs, selects, kbd, readout, popover), the selected segment, the current preset row, badges, unchecked switch track, step marks, the dashed drop zone and the dashed "not set up" strip.
- **Line 3** (#4a4d53): hover borders on controls and cells, scrollbar thumb.
- **Dim** (#a4a6ab): secondary text, labels, unchecked segments, icon strokes, row subtitles.
- **Faint** (#85878d): tertiary text: axis ticks, placeholders, meter scale, rail preset names, the dashed flat baseline, the preset trigger's "Preset" label.

### Named Rules
**The One Hue Per Channel Rule.** A channel's hue marks that channel and nothing else. It is never a generic accent, a button fill, a panel tint at rest, or a heading colour. A new channel gets a new hue at the same lightness band, and it must appear in every place the existing four do.

**The Signal Rule.** Amber is "act on this", red is "failed or too loud", green is "running or done". If it is none of those, it is Ink, Dim or Faint.

## Typography

**Body Font:** Segoe UI Variable Text (with Segoe UI, system-ui)

**Character:** One Windows-native face, so the app sits in the OS like a tool rather than a web page. Hierarchy comes from size and weight, never from case or tracking. `font-variant-numeric: tabular-nums` is set on the body, so every dB, Hz and Q value aligns in columns.

**The landing page is the exception.** `site/` keeps the colours and the channel hues but sets its text in Archivo at poster sizes, because visitors have no Segoe UI on a phone or a Mac and a page read once needs bigger type than a tool.

### Hierarchy
- **Display** (400, 22px): large live figures only: a mixer strip's fader level, the mic's outgoing dBFS. Never prose, never a heading.
- **Title** (600, 15px): the toolbar page title, mixer strip plates, setup step titles.
- **Heading** (600, 13px, Ink): page section headings ("Your Windows output", "Mic EQ"), 28px above, 10px below.
- **Body** (400, 13px, line-height 1.45): everything readable. Hints cap at 62ch.
- **Small** (400, 12px): row subtitles, readouts, select cells, log lines, help text under the EQ, popover hints.
- **Label** (500, 12px, Dim, sentence case): table row and column heads (Band, Type, Freq, Gain, Q, Preamp), popover group heads ("Built in", "Yours"), status heads ("Playing on"), segmented options, Mute, the "Preset" field label inside its trigger, the flat-graph state line. Axis ticks are 11px Faint.

### Named Rules
**The Sentence Case Rule.** Labels are sentence case at 12px with no tracking. Weight and colour separate a label from a value; uppercase and letter-spacing are not used.

**The Figures Line Up Rule.** Every number is tabular and formatted with its unit and a true minus sign (−4.0 dB, 2.5 kHz, Q 0.71).

## Layout

A fixed window frame: a 208px rail on the left (Rail tone, 1px Line on its right edge) and a main column with a 56px toolbar (1px Line below) over the work area. The window has its own title bar; the toolbar is the drag region and ends in three 46px window controls.

The rail, top to bottom: the wordmark (14px/650) with an amber "dev" tag when applicable, and one 18x5px rounded colour code per set-up channel; Mixer (home). Pages without a hue (Mixer, Devices, Plugins, Settings) carry a 16px line icon in currentColor where the swatch would be, so every row starts with a mark; one entry per channel with its swatch and current preset name right-aligned in Faint; Mic with its swatch and the microphone in use, or off; a 1px rule; Devices and Plugins. Settings sits at the rail bottom. Under a top hairline, the Playing-on status block: a label with an 8px round status dot, then the output name in 13px/500.

Presets are not a page. They live in the channel page's toolbar preset picker; each Mixer strip's preset button opens a short one in place, floating over the strips and clamped to the window. Under it sits the channel's spatial sound, a 28px select without fill, Dim while off and Ink while on; the output strip shows its own in the same place as text, and in amber when both have it on.

The work area: pages pad 24px 28px 40px and cap content at 720px; the channel EQ, Mic top section and wide pages cap at 1040px. The channel page is the graph panel filling the height, then the band-table panel. The Mixer is one panel per channel (170px or wider, 16px padding, 12px gaps) plus a 200px Output panel, with the Game/Media crossfade panel beneath; the panels share the whole window, width and height. From 1700px wide everything in them is a step larger (18px names, 40px app rows, 28px level, a curve up to 200px tall), the app list sits beside the fader instead of above it, and the Output is 280px. The Mic page puts its settings panel and the outgoing-level panel side by side (3fr / 2fr), its EQ below. Settings rows are 50px min with 16px gaps inside a panel padded 0 16px; table rows 38px.

Spacing rhythm is 4/8/12/16/20/28px, with 2, 10 and 14px used inside dense components (nav gaps, segmented tray, popover padding).

## Elevation & Depth

Tonal, with one shadow. Depth is four steps of tone (Rail, Ground, Surface, Raise) plus a 1px Line border on every panel. The preset popovers are the only floating surfaces and the only thing with a drop shadow.

### Shadow Vocabulary
- **Popover** (`box-shadow: 0 12px 32px rgb(0 0 0 / 0.55)`): the preset popover.
- **Thumb** (`box-shadow: 0 1px 3px rgb(0 0 0 / 0.5)`): slider thumbs and fader caps, so they read as grabbable.
- **Drop rule** (`box-shadow: inset 0 2px 0 var(--ink)`, top or bottom): a row drop target while reordering. A marker, not elevation.

### Named Rules
**The Panels Hold Groups Rule.** A group of related rows sits in one Surface panel (1px Line border, 10px radius); rows inside it are divided by 1px Line rules. Panels do not nest, and a panel is never tinted with a hue at rest.

## Shapes

Soft and consistent. Panels are 10px, controls (buttons, inputs, selects, segments, nav entries, preset rows, app rows, icon buttons, the readout) are 6px, the segmented tray and the notice are 8px, tags and kbd are 4px, swatches 3px. Round things are round: status dots (8px), step marks (24px), switch tracks (38x22, fully rounded) and knobs (16px), range thumbs (16px). Meters and tracks are 4px bars with 2px ends. EQ handles stay rounded squares (12px, 3px corners, a 6px-cornered selection ring) so they read as points on a plot. The fader cap is a 24x12px bar with 3px corners. Icons are 1.4-1.6px strokes with round caps. Dashed borders mean "empty, put something here": the "Drop apps here" zone and a channel strip not set up.

## Components

### Buttons
- **Shape:** 6px radius, 32px tall, 0 14px, 13px weight 500.
- **Default:** Raise fill with a Line 2 border; hover goes to #272a2f with a Line 3 border.
- **Primary:** Ink fill and border, Ground text; hover goes to pure white. One per view at most (Install, Save).
- **Quiet:** no border or fill, Dim text; hover fills Raise and turns Ink.
- **Disabled:** 0.4 opacity.
- **Link:** Ink text, Faint underline at 3px offset that turns Ink on hover; the danger variant is Red.
- **Icon button:** 28px, 6px radius, 12px stroke icon in Dim; Raise fill and Ink stroke on hover, Red stroke for delete.

### Segmented control
Toolbar toggles (EQ on / EQ off, Headroom / Loud). A Well tray with a 1px Line border, 8px radius and 2px padding; options are 28px, 6px radius, 12px/500 in Dim. The checked option is a lighter fill (Line 2) with Ink text, not an inverted one.

### Inputs / Fields
- **Text:** 32px, Well fill, Line 2 border, 6px radius, Faint placeholder; focus lifts the border to Line 3 with a 2px Ink outline at 0.5 alpha.
- **Select:** 32px, Raise fill, Line 2 border, 6px radius, a 12px Dim chevron; hover border Line 3.
- **Band cell:** a visible field: Well fill, 1px Line border, 28px; hover Line 3, focus Ink. The selected band's cells take the channel hue as text and a 45% hue border.
- **Switch:** a 38x22 rounded track in Line 2 with a 16px round light-grey knob; checked turns the track Ink, the knob Ground, and slides it 16px (0.18s ease-out).
- **Range:** a 4px rounded Line 2 track with a 16px round Ink thumb.

### Cards / Containers (panels)
Surface fill, 1px Line border, 10px radius. Settings groups pad 0 16px with Line rules between rows; mixer strips and the mic level pad 16px; setup steps pad 0 18px. No shadow.

### Navigation
Rail entries are 34px, inset 10px from the rail edges with 12px padding and a 6px radius, Dim text, 2px apart. Hover: Ink text on Surface. Current: Ink text on Raise. Channel entries carry their 10px swatch and the current preset name in 11px Faint, truncated.

### Preset picker
The trigger is a default button reading "Preset" (12px Faint) then the preset name and a chevron. It opens a 380px popover (Popover fill, Line 2 border, 10px radius, 14px padding, the soft shadow): Flat, then the groups "Yours" and "Built in" (with a Hide / Show link), 34px rounded rows with the band count right-aligned, Raise on hover, the current row filled Line 2 with weight 600; the name field with Save closes "Yours". What a preset can do besides being picked sits at the foot of the page as three buttons, each with a popover of the same make that opens upwards: Auto-load (its button says in Dim what is set, "1 app"), Compare blind, Import or copy. The Mixer strips use the same trigger at full strip width. Their popover is 300px and only picks: no save, delete or hide, and one button at its foot, "Edit the Game EQ".

### Notice
Something to act on: an amber-tinted box (0.07 amber fill, 0.3 amber border, 8px radius, 10px 14px padding) with pale amber text and an optional link. No icon.

### Mixer strip (signature)
A panel: plate (swatch + 15px/600 name, device in 12px Dim), a 44px EQ thumbnail in a Well with a 6px radius that takes the channel hue as its border on hover, the preset trigger, a list of 32px Raise app rows with 18px rounded letter icons, then the fader block: a Faint scale (0, −12, −24, −36, −48), a 4px meter whose fixed gradient runs channel hue to 72%, Amber at 88%, Red at the top (revealed from the bottom), and a 4px Well fader track with the Ink cap. The foot, under a Line rule, shows the level at 22px and a Mute button that fills Amber when on. Muted strips drop their body to 0.4 opacity. Dragging an app over a strip tints it 6% with the hue and borders it in the hue. A channel not set up is a dashed, unfilled panel with its outlined swatch, one hint and a real "Add … channel" button.

### EQ graph (signature)
A Surface panel holding a log-frequency plot over a hairline grid (minor 0.035, decade 0.08, zero line 0.22 alpha of Ink), Faint 11px ticks. Behind the curve, the analyser draws the current spectrum of that channel alone as one thin, faint Ink line over a light fill, with no trails. The curve is 2.5px in the channel hue over an 8% body fill; band handles are 12px rounded squares (Surface fill, Ink border; hover strokes the hue; selected fills the hue with a ring). Dragging shows a readout (Raise, Line 2 border, 6px radius, 12px, band number in the hue). EQ off turns the curve into a dashed Faint line and fades the rest. A flat curve shows one state line in the top-right corner instead of an empty-state panel.

### Band table
A panel: label row heads (Band, Type, Freq, Gain, Q) at 56px, 38px rows divided by Line, every value a well-filled cell, the selected band's number and cells in the hue, "Add band" as a default button, and Preamp split off by a vertical Line rule.

### Amount
How much of something a channel gets (Even out loudness, Remove noise): a 12px label, its reading right ("Off", "50 %"), and a full-width slider under both. Sits below the preamp, or beside it while the curve is flat. When it can't work, the slider is dimmed and the reading says why.

### Tray panel
A 320px window over the tray icon, Surface with a Line-2 border, as high as its content. Outputs and mics are 36px rows with a check on the one in use; each channel is its swatch, name, a slider filled in the channel's hue, the number and a mute that turns amber. Nothing in it opens a second level: that is what the app is for.

### Setup steps
One panel; 24px round step marks (Line 2 fill with the number in Dim; done fills Running Green with a dark check), 15px/600 titles, 18px vertical padding with Line rules between steps. The second step's outputs are radio rows; the one Windows plays on now is picked and says so. One primary button at a time, on the step that is next.

### An update
Settings opens with one row: the version, what the last look found, "What's new" and one button. The rail's Settings entry says "Update" in amber while there is one. Nothing pops up.

### A device that won't open
Its row gets the red dot and one amber line that says what to do. The rail names it in amber under the output that plays instead.

## Do's and Don'ts

### Do:
- **Do** put a group of related rows in one Surface panel (1px Line border, 10px radius) with Line rules between rows.
- **Do** give every control a 6px radius and a fill: Raise for buttons and selects, Well for anything you type into.
- **Do** use a channel's hue for that channel's swatch, curve, meter and selected values, and nowhere else.
- **Do** write labels in sentence case at 12px/500 Dim, and page section headings at 13px/600 Ink.
- **Do** set every number tabular with its unit and a true minus sign.
- **Do** route "act on this" through the amber notice, failures through Red, and "running" or "done" through Green.
- **Do** open presets from the channel toolbar picker; the Mixer's preset buttons open the same picker.

### Don't:
- **Don't** uppercase or letter-space labels, or put a small label above a heading that already says the same thing.
- **Don't** nest panels, or tint a panel with a channel hue except as a drop-target state.
- **Don't** add drop shadows to panels; the popover and slider thumbs are the only shadows.
- **Don't** invert the selected segment; it is a lighter fill.
- **Don't** use a channel hue as a general accent, or Amber, Red or Green for decoration.
- **Don't** introduce a display face or a fifth hue without a fifth channel.
- **Don't** give presets their own page or tab.
