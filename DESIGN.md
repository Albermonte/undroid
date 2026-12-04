---
name: Undroid 16
description: Android 16 running in a browser tab, shown as one phone on a navy stage beside a quiet column.
colors:
  navy: "#040724"
  navy-90: "#1d203a"
  navy-80: "#363950"
  navy-70: "#4f5166"
  navy-60: "#686a7c"
  navy-40: "#9b9ca7"
  navy-30: "#b4b5bd"
  navy-20: "#cdcdd3"
  navy-10: "#e6e6e9"
  navy-5: "#f2f3f4"
  gold: "#ffb700"
  gold-100: "#ffefc5"
  white: "#ffffff"
  black: "#000000"
typography:
  display:
    fontFamily: "Manrope, system-ui, Arial, sans-serif"
    fontSize: "clamp(40px, 3.6vw, 52px)"
    fontWeight: 500
    lineHeight: 1.08
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "Manrope, system-ui, Arial, sans-serif"
    fontSize: "20px"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Manrope, system-ui, Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "-0.005em"
  body-list:
    fontFamily: "Manrope, system-ui, Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "-0.005em"
  body-small:
    fontFamily: "Manrope, system-ui, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "-0.005em"
  caption:
    fontFamily: "Manrope, system-ui, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "-0.005em"
  fine-print:
    fontFamily: "Manrope, system-ui, Arial, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: "-0.005em"
  button:
    fontFamily: "Manrope, system-ui, Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 500
    letterSpacing: "-0.01em"
  button-small:
    fontFamily: "Manrope, system-ui, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 500
  label:
    fontFamily: "JetBrains Mono, ui-monospace, Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: "0.04em"
  meta:
    fontFamily: "JetBrains Mono, ui-monospace, Menlo, Consolas, monospace"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.45
  data:
    fontFamily: "JetBrains Mono, ui-monospace, Menlo, Consolas, monospace"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.4
  data-small:
    fontFamily: "JetBrains Mono, ui-monospace, Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1
rounded:
  xs: "2px"
  sm: "4px"
  md: "8px"
  lg: "12px"
  screen: "32px"
  device: "42px"
  pill: "999px"
spacing:
  gutter: "24px"
  gap: "64px"
  pad-x: "clamp(40px, 5vw, 88px)"
  pad-y: "32px"
  bezel: "10px"
components:
  button-primary:
    backgroundColor: "{colors.navy}"
    textColor: "{colors.white}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
    padding: "0 16px 0 22px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.navy-90}"
  button-primary-dark:
    backgroundColor: "{colors.white}"
    textColor: "{colors.navy}"
  button-primary-dark-hover:
    backgroundColor: "{colors.navy-10}"
  button-light:
    backgroundColor: "{colors.white}"
    textColor: "{colors.navy}"
    typography: "{typography.button-small}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "40px"
  button-light-hover:
    backgroundColor: "{colors.navy-10}"
  button-fab:
    backgroundColor: "{colors.white}"
    textColor: "{colors.navy}"
    rounded: "{rounded.pill}"
    size: "40px"
  segment:
    rounded: "{rounded.pill}"
    padding: "2px"
  segment-option:
    textColor: "{colors.navy-70}"
    typography: "{typography.data}"
    rounded: "{rounded.pill}"
    padding: "6px 12px"
  segment-option-hover:
    backgroundColor: "{colors.navy-5}"
    textColor: "{colors.navy}"
  segment-option-selected:
    backgroundColor: "{colors.navy}"
    textColor: "{colors.white}"
  segment-option-selected-dark:
    backgroundColor: "{colors.white}"
    textColor: "{colors.navy}"
  keycap:
    textColor: "{colors.navy}"
    typography: "{typography.data-small}"
    rounded: "{rounded.sm}"
    padding: "3px 6px"
  stage:
    backgroundColor: "{colors.navy}"
    rounded: "{rounded.lg}"
    padding: "32px clamp(40px, 5vw, 88px)"
  device-frame:
    backgroundColor: "{colors.navy-90}"
    rounded: "{rounded.device}"
    padding: "10px"
  screen:
    backgroundColor: "{colors.black}"
    rounded: "{rounded.screen}"
  boot-cover:
    backgroundColor: "{colors.navy}"
    textColor: "{colors.white}"
    padding: "32px"
  progress-track:
    backgroundColor: "{colors.navy-80}"
    rounded: "{rounded.xs}"
    height: "3px"
    width: "min(200px, 64%)"
  progress-fill:
    backgroundColor: "{colors.white}"
    rounded: "{rounded.xs}"
  install-toast:
    backgroundColor: "{colors.navy-90}"
    textColor: "{colors.white}"
    typography: "{typography.caption}"
    rounded: "{rounded.lg}"
    padding: "10px 14px"
  log-well:
    backgroundColor: "{colors.navy-5}"
    textColor: "{colors.navy-70}"
    rounded: "{rounded.md}"
    padding: "10px 12px"
---

# Design System: Undroid 16

## Overview

**Creative North Star: "The Navy Stage"**

One phone stands on a navy stage and starts booting the moment the page opens. Beside it, a white column holds the name, one headline, a paragraph of facts, a few gestures, the install button, the machine settings and the checkpoints, in that order. The page plays the category standard straight: a device frame on a stage with a quiet column next to it, built to the craft level of hosted-device services such as Appetize.io and BrowserStack App Live. Deep Navy and white do almost all the work, and gold appears in the logo and once more as a highlight.

The column is sparse and flat. It has no cards and no shadows, and a single hairline separates the settings from what comes before. All the depth and all the ambient motion sit on the stage: the brand's stack of rounded hexagons turns slowly behind the phone while Android boots and stops when Android is ready or fails, so afterwards the only thing moving is Android itself. Installed to a home screen, the page drops the stage, the column and the stack, and the Android display fills a pure black screen.

The direction rejects two looks by name: the dark emulator console (monospace everywhere, a terminal on black) and this project's old teal-on-black page.

**Key Characteristics:**
- White page, navy ink and a navy stage; the dark scheme flips to a navy page with white ink and white solid controls. The scheme follows the system until the visitor picks Light or Dark in the theme switch.
- Gold #FFB700 only in the logo.
- Manrope 400 and 500 for words; JetBrains Mono for anything the machine says or counts.
- Every control is a pill.
- Hexagon geometry is the one ornament: the turning stack behind the phone.
- Motion is the stack's 192-second turn and the boot handoff. The 0.2 s colour changes on controls are state feedback, outside that grammar.

## Colors

Two working colours, Deep Navy and white, with a navy-tinted grey ramp between them and gold held back for a single highlight.

### Primary
- **Deep Navy** (#040724): Text on white, the stage, the boot and error covers, the logo tile, and the primary button and selected segments in the light scheme. In the dark scheme it is the page.
- **Bezel Navy** (#1D203A): The device frame around the screen and the install toast. Hover for the primary button in light; segment hover and the stage's 1px edge in dark.

### Secondary
- **Brand Gold** (#FFB700): The phone outline in the logo. It reads at 11.3:1 on navy and only 1.75:1 on white, so it is never text on white.
- **Gold Cream** (#FFEFC5): The text-selection background, with Deep Navy text.

### Neutral
- **White** (#FFFFFF): The light page, ink on every navy surface, solid controls in the dark scheme, the pills on the Android screen, and the progress fill.
- **Screen Black** (#000000): Behind the Android display, and the whole page in the home-screen app.
- **Night Slate** (#363950): The boot progress track; the hairline in the dark scheme.
- **Slate Ink** (#4F5166): Secondary text in the light scheme (lede, instructions, labels, notes, footer, unselected segments), 7.8:1 on white.
- **Pewter** (#686A7C): Link underlines in the dark scheme.
- **Haze** (#9B9CA7): The elapsed-time counter on the boot cover, 7.3:1 on navy.
- **Fog** (#B4B5BD): Secondary text in the dark scheme and the stage line on the boot and error covers, 9.7:1 on navy.
- **Pale Slate** (#CDCDD3): Link underlines in the light scheme and the boot-log scrollbar.
- **Hairline** (#E6E6E9): Dividers, the segment-group outline and keycap borders in light; hover on the white pills.
- **Wash** (#F2F3F4): Segment hover and the boot-log well in light.

The page works through role tokens written as `light-dark()` pairs, so they follow the root's `color-scheme`. By default that is the system's; the theme switch pins it to light or dark with `data-theme` on the root:

| Role | Light | Dark |
|---|---|---|
| page | White | Deep Navy |
| ink | Deep Navy | White |
| ink-2 (secondary text) | Slate Ink | Fog |
| line (hairlines) | Hairline | Night Slate |
| hover | Wash | Bezel Navy |
| solid (primary button, selected segment) | Deep Navy | White |
| solid-ink | White | Deep Navy |
| solid-hover | Bezel Navy | Hairline |
| stage | Deep Navy | Deep Navy |
| underline (links) | Pale Slate | Pewter |
| stage-edge | none | Bezel Navy |

The brand file lists error, warning and success colours as TBD, and the build defines none. Errors are stated in words on the navy cover.

### Named Rules
**The One Gold Rule.** Gold appears in the logo and in at most one highlight per layout; this page uses it only in the logo. It is never text, never a fill behind text on white, and never a state colour. Gold Cream as the selection tint is the only other gold, and it shows only when the visitor selects text.

**The Navy Ink Rule.** Text is Deep Navy on white and white on navy. Secondary text and lines come from the navy ramp (Slate Ink and Hairline in light, Fog and Night Slate in dark), never from a neutral grey.

**The Flip Rule.** In the dark scheme the page and ink swap, solid controls turn white with navy text, and the stage stays navy and gains a 1px Bezel Navy edge so it still reads against the navy page. The browser theme colour follows the scheme in use: #FFFFFF in light, #040724 in dark, #000000 in the home-screen app.

## Typography

**Display Font:** Manrope (with system-ui, Arial, sans-serif)
**Body Font:** Manrope (with system-ui, Arial, sans-serif)
**Label/Mono Font:** JetBrains Mono (with ui-monospace, Menlo, Consolas, monospace)

**Character:** Manrope Medium with tight tracking gives the headline a compact, geometric voice, and Manrope Regular keeps the facts plain. JetBrains Mono is the machine's voice: the settings, the file types, the timer.

Both families are self-hosted in `web/fonts/` as variable woff2 files covering weights 400 to 500, split into latin and latin-ext subsets with `font-display: swap`. The latin files are preloaded.

### Hierarchy
- **Display** (500, clamp(40px, 3.6vw, 52px), 1.08, -0.04em): The page's one H1, wrapped with `text-wrap: balance`. 36px on phones.
- **Headline** (500, 20px, 1.3, -0.02em): Titles on the navy covers inside the screen ("Starting Android", error titles).
- **Body** (400, 16px, 1.55, -0.005em): The lede. Every Manrope size inherits the -0.005em body tracking unless it sets its own.
- **Body list** (400, 15px, 1.5): The instruction rows.
- **Body small** (400, 14px, 1.5): Sentences on the covers, balanced and capped at 30ch (34ch for error text).
- **Caption** (400, 13px, 1.45): The note under the settings and the install toast.
- **Fine print** (400, 12px, 1.6): Credits and the legal notice.
- **Button** (500, 15px, -0.01em) and **Button small** (500, 14px): Labels on the primary pill and on the white pills over the screen.
- **Label** (JetBrains Mono 400, 12px, 1.4, +0.04em, uppercase): Setting names and the "Boot log" disclosure.
- **Meta** (JetBrains Mono 400, 11px, 1.45): The accepted file types and ABI, two stacked lines beside the install button.
- **Data** (JetBrains Mono 500, 13px): Segment options and the storage value.
- **Data small** (JetBrains Mono 500, 12px, 1): Keycaps, and the boot timer, which adds +0.04em tracking and tabular figures.

### Named Rules
**The Two Weights Rule.** Use 400 and 500 only, in both families. Headings are 500; nothing on the page is bold.

**The Machine Voice Rule.** JetBrains Mono carries anything the machine says or counts: setting names and values, file extensions and the ABI, the elapsed timer, keycaps and the boot log. Sentences and headings stay in Manrope, and uppercase appears only in mono labels.

## Layout

The page is one row on wide screens, one column on narrow ones, and a bare display when installed to a home screen.

Wide windows (wider than 899px and wider than tall) centre a row with 24px gutters and a 64px gap. On the left the stage sticks 24px from the top, padded 32px vertically and clamp(40px, 5vw, 88px) horizontally. The screen inside is the largest rectangle of the chosen screen's ratio (540:960 by default) that fits both the viewport height and the width the column leaves: its height is the smaller of `100dvh - 2 * gutter - 2 * pad-y - 2 * bezel` and `(100vw - 2 * gutter - gap - 460px - 2 * pad-x - 2 * bezel) * screen height / screen width`. On the right the column is a fixed 460px, vertically centred. At 1440x900 nothing scrolls. Below about 900px of window height the column outgrows the viewport, so the page scrolls while the stage stays pinned 24px from the top.

The column runs top to bottom with this rhythm: brand row, 24px, H1, 14px, lede, 20px, instruction rows (8px apart, a 24px icon column and 14px to the text), 20px, the install row (one line, 16px gap), 24px, a 1px hairline with 16px below it, the settings grid (label column sized to content, 6px by 20px gaps), 10px, the restart note, 40px, the footer (paragraphs 4px apart), 4px, the Boot log disclosure.

Narrow or portrait windows (899px and below, or aspect ratio 1:1 and taller) stack the stage above the column. The stage spans the width with the phone centred, gutters drop to 16px, stage padding to 24px, the gap to 32px, and the column takes min(560px, 100%). The page scrolls.

Phones (520px and below) take the frame away: 8px gutters and stage padding, no bezel, a 16px screen radius, no frame fill or shadow, and no hexagon stack. The H1 drops to 36px, the column gets 8px side padding, and the round install button appears on the screen itself as the first action in view.

Touch pointers swap the instruction rows to touch wording and hide the keyboard row. On an iPhone in a browser tab, a row explaining Add to Home Screen appears.

The home-screen app (standalone, fullscreen or minimal-ui display mode, iOS `navigator.standalone`, or `?phone` for testing) is pure black and fixed to 100dvh. The Android display fills it edge to edge with no radius, the bottom respects the safe-area inset, the column and stack are gone, text selection and the iOS callout are off, and the install button sits top right inside the safe-area insets.

### Named Rules
**The Phone Leads Rule.** The screen takes the largest rectangle of its ratio the viewport allows; the column keeps a fixed width and never squeezes the screen smaller.

## Elevation & Depth

The column is flat. Depth exists only on and over the stage, made from tonal navy layers plus a few soft shadows on dark ground. Behind the phone, ten translucent white hexagon layers stack over the navy to form a grey tint; the device frame lifts off that tint with a long, low shadow, and the two floating elements over the Android screen (the install toast and the install button) cast short ones.

### Shadow Vocabulary
- **Device lift** (`box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08), 0 28px 64px -12px rgba(0, 0, 0, 0.6)`): The device frame on the stage. The inset hairline catches the frame's edge.
- **Toast** (`box-shadow: 0 10px 28px -6px rgba(0, 0, 0, 0.55)`): The install status over the Android screen.
- **Floating button** (`box-shadow: 0 4px 18px rgba(0, 0, 0, 0.45)`): The round install button on the screen.
- **Stage edge, dark scheme** (`box-shadow: inset 0 0 0 1px #1d203a`): Separates the navy stage from the navy page.
- **Screen focus** (`box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.55)`): Keyboard focus on the Android screen.

### Named Rules
**The Flat Column Rule.** The column has no shadows, no cards and no filled panels. A 1px hairline above the settings is its only divider. Depth lives on the stage.

## Shapes

Controls are pills, surfaces are softly rounded rectangles, and the hexagon supplies the brand's one recurring silhouette.

- Every control is a full pill (999px): the primary button, the white pills over the screen, segment groups and their options. The 40px install button on the screen is a pill of equal width and height, so it reads as a circle.
- The stage is a 12px rounded rectangle, as is the install toast. The device frame is 42px; the screen inside it is 32px, the frame radius minus the 10px bezel, and the drop target inset 8px further is 24px. On phones the screen is 16px with no bezel.
- Small parts: keycaps and focus outlines at 4px, the boot-log well at 8px, the 3px progress line with 2px ends.
- The hexagon appears as a rounded hexagon (a 670x597 path) in the stack. The logo is a navy tile with a 25% corner radius holding a gold rounded-rectangle phone.

### Named Rules
**The Pill Rule.** Anything a visitor presses is a pill.

**The Hexagon Rule.** The hexagon is the only ornament, and it appears in one place: the stack behind the phone on a hero stage. It never goes inside the Android screen, the column, the headline or a control.

## Components

The column has no cards or navigation and one text input, the checkpoint name; the components below are everything the page uses.

### Buttons
- **Shape:** Full pill (999px).
- **Primary:** "Install app", the page's main action. 44px tall, padded 0 16px 0 22px, Manrope 500 15px, with a 16px Phosphor caret after the label. Deep Navy with white text in light; white with Deep Navy text in dark.
- **Hover / Focus:** Background shifts to Bezel Navy (Hairline in dark) over 0.2 s on the standard ease. Pressing moves it down 1px. Focus is a 2px ink outline 3px out. Disabled is 40% opacity and lasts only until the script wires the button at page load. Apps picked or dropped before Android is ready wait, and the install toast says so.
- **Light pill:** White with Deep Navy text, 40px tall, padded 0 16px, Manrope 500 14px, a 16px icon before the label. It lives on navy or on the Android screen (Reload on the error cover), so it looks the same in both schemes. Hover is Hairline; focus is a white outline.
- **Install button on the screen:** A 40px white circle with a 20px Phosphor plus, top right of the screen inside the safe-area insets, at 82% opacity with the floating-button shadow; 35% when disabled. Shown only on phones and in the home-screen app.

### Chips (segmented choices)
- **Style:** A group with a 1px line-colour outline, 2px inner padding and a pill radius. Options are JetBrains Mono 500 13px, padded 6px 12px, in secondary text colour on no fill.
- **State:** Hover fills with the hover colour and darkens the text to ink. The selected option takes the solid colour (Deep Navy in light, white in dark), is marked `aria-pressed="true"` and does nothing on click. Choosing another option reloads the page with the new setting, which restarts Android; the note under the settings says so. Focus outlines sit 1px out and follow the pill.

### Theme switch
Three icon-only segments at the right end of the lockup row, in the chip group style: System (Phosphor desktop), Light (sun) and Dark (moon), 16px icons padded 5px 10px, each with an `aria-label` and a matching `title`. System is pressed by default. A pick applies at once, does not restart Android, and is kept in this browser (`localStorage` key `undroid-theme`); a script in the head applies it before first paint, so a returning visitor sees no flash. Picking System clears it. The switch also rewrites the two scheme `theme-color` metas to the picked page colour.

### Settings rows
A two-column grid: an uppercase mono label on the left, a segment group or a read-only value on the right. CPUs (2 or 4), Memory (1024 MB or 2048 MB), Internet (On or Off) and Pixels (Scaled or Exact) are segments; Screen is a native select (`.pick`: JetBrains Mono 500 13px, ink on the page colour, 1px hairline border, pill radius, 30px tall, hover wash) grouped Sizes, Google, Samsung, Other, each option "name · W×H dp" with "(est.)" where the density is estimated; the value column is `minmax(0, 1fr)` so the select truncates rather than widening the page; with a custom size from the URL the select shows "Custom" and the Pixels row shows that size as a value instead of its segments; below 360px segment options pad 7px instead of 12px and the label column gap is 12px, so every row fits the column; Storage is a value in JetBrains Mono 500 13px ("This browser · OPFS").

### Device row and checkpoints
Device is the last settings row: three outline pills, Restart Android, Reboot and Factory reset. An outline pill is 30px tall, padded 0 12px, Manrope 500 13px in ink with a 1px line-colour border; hover fills it with the hover colour, and disabled is 40% opacity. A pill stays disabled while its action cannot run, for example Restart Android until Android is ready.

Checkpoints follows the settings after 32px, with a mono label heading. A form holds the name field (a 30px pill with a 1px line-colour border, Manrope 400 14px), a `.pick` select (In this browser, As a file) and a Save pill. Under it sit a Restore from file pill and the list. Each row shows the name in Manrope 15px ink, its size and date in JetBrains Mono 11px secondary text, and Restore, Download and Delete as 26px outline pills at 12px; at 420px and below the pills move under the name. An empty list says "No checkpoints in this browser yet." in Caption secondary text.

Erase, restore and delete ask first in one native dialog: page colour, 1px line-colour border, 12px radius, padded 20px, a Body small sentence, then Cancel as an outline pill and the action (Erase, Replace or Delete) as a solid pill. The backdrop is Deep Navy at 60%.

### Instruction list
Rows of a 24px Phosphor icon in ink and a sentence in Slate Ink at 15px. Keycaps inside a sentence use JetBrains Mono 500 12px, padded 3px 6px, with a 4px radius and a 1px line-colour border that thickens to 2px at the bottom.

### Links and focus
Links keep the text colour and carry a 1px underline in Pale Slate (Pewter in dark), 3px below the baseline; on hover the underline takes the text colour. Default focus is a 2px solid ink outline, 3px out, with a 4px radius. Text selection is Gold Cream with navy text.

### The Stage (signature)
A Deep Navy panel with a 12px radius that clips the hexagon stack and holds the device frame: a 10px Bezel Navy bezel at 42px radius around a black screen of the chosen ratio (540:960 by default). The stack is ten layers. Each is a square 260% of the stage's width, centred on the stage, holding one rounded hexagon drawn off-centre in white fill and white non-scaling stroke, so its edge sweeps past a corner of the stage as it turns. Layer fill opacities are the brand file's values multiplied by 0.25 (0.0025 for the faintest layer up to 0.125 for the top one), which keeps the full overlap a grey tint behind the phone; stroke opacities run from 0.05 to 0.2. Each layer turns 360 degrees around the stack centre in 192 s, linear and endless, from -160 to 200 degrees, starting 0.4 s after the layer above it.

### Boot cover and handoff (signature)
While Android starts, a Deep Navy cover fills the screen: a Headline title, a Body small line for the current stage in Fog, a 3px Night Slate track with a white fill that eases over 0.8 s toward the next stage, and an elapsed counter in whole seconds in Haze. After 120 s with no detailed progress, the stage line changes to "Taking longer than usual. A slower computer can need a few minutes." When Android reports boot completed, the cover dissolves (opacity to 0 and a 10px blur over 0.6 s on the standard ease), is removed after 650 ms, and keyboard focus moves to the screen. An error uses the same cover with `role="alert"`, a title, a sentence and a Reload light pill.

### Drop target and install toast
Dragging a file over the page shows a drop target inset 10px inside the screen: Deep Navy at 88% opacity, a 2px dashed white border at 72% opacity, a 24px radius, and "Drop the app to install it" in white Manrope 500 17px. Install progress appears in a toast centred 76px above the bottom of the screen, at most 86% of its width: Bezel Navy, white Caption text, 12px radius, padded 10px 14px. It hides after 6 s unless the step is still running.

### Boot log
A disclosure at the end of the column, labelled "Boot log" in the mono label style. Open, it shows a well up to 220px tall in JetBrains Mono 400 11px/1.5, secondary text on the hover colour, 8px radius, padded 10px 12px, with a thin scrollbar.

### Brand lockup, icons and rasters
- **Lockup:** A 28px logo tile, 10px gap, then "Undroid" in Manrope 500 18px at -0.02em, sentence case, in ink. The social image uses the same lockup at 22px.
- **Logo:** A Deep Navy tile holding a Brand Gold phone outline with a navy screen and home dot. `web/favicon.svg` is the 32px tile with an 8px radius. `web/icon.svg` is a 1024px full-bleed square, left unrounded because iOS applies its own mask. Both were recoloured to #040724 and #FFB700.
- **Icons:** Phosphor Regular, inlined as SVG on a 256 viewBox and filled with currentColor: 24px beside text, 16px inside pills, 20px on the round install button. No tiles or circles behind standalone icons.
- **`web/icon-512.png`, `web/icon-192.png`, `web/apple-touch-icon.png` (180px):** Rendered with headless Chrome from `web/icon.svg` after the recolour.
- **`web/og.png` (1200x630):** A composition rendered with headless Chrome. The left half carries the Undroid lockup (logo tile and "Undroid" in Manrope 500 22px, navy, sentence case, matching the page), the headline "Android 16 in your browser" (still framed by the gold half-hexagon brackets the page has since dropped) and a one-line lede on white. The right half is the navy stage with the hexagon stack and the device frame, and the phone shows a real screenshot of the booted Android home screen captured from this page. It replaced an older image that said "Android 13 / LineageOS 20".
- Every shipping raster is rendered from the project's own code or SVG with headless Chrome. The build uses no generated imagery.

## Do's and Don'ts

### Do:
- **Do** keep Deep Navy (#040724) and white as the two working colours, and take every text grey and line from the navy ramp.
- **Do** spend gold on the logo and at most one highlight per layout; this page uses none beyond the logo.
- **Do** make every control a pill (999px): solid navy in light, solid white in dark, with a 1px line-colour outline around segment groups.
- **Do** set sentences and headings in Manrope 400/500, and machine facts in JetBrains Mono, with labels uppercase at +0.04em.
- **Do** use Phosphor Regular icons inlined and filled with currentColor: 24px beside text, 16px inside pills.
- **Do** pause the hexagon stack when Android is ready or fails (`html.settled`), hide it at 520px and below, and leave it still under `prefers-reduced-motion`.
- **Do** dissolve the boot cover over 0.6 s with opacity and a 10px blur, then move focus to the screen.

### Don't:
- **Don't** set gold text on white (1.75:1), or use gold for hover, state or a second highlight.
- **Don't** add red, amber or green state colours, or borrow the red end of the gold ramp (#E93700 and darker) for errors; the brand file lists system colours as TBD. Say what went wrong in words on the navy cover.
- **Don't** put cards, filled panels or shadows in the column.
- **Don't** use the hexagon stack anywhere except behind the phone on a hero stage (the page's stage and the social image), and never inside the Android screen, the column or a control.
- **Don't** raise the stack's fill opacities back to the brand file's full values on this stage; at 0.25 of them the overlap stays a grey tint and the phone stays the brightest thing on it.
- **Don't** add a third weight, a third typeface, or uppercase Manrope.
- **Don't** add entrance, scroll or hover-lift animation. Motion is the stack's turn and the boot handoff; the 0.2 s colour changes and 1px press on controls are state feedback and sit outside that grammar.
- **Don't** style the page as an emulator console or bring back the old teal-on-black look; the boot log stays folded under its disclosure.
- **Don't** give the home-screen app any chrome: pure black, no column, no stack, no rounded corners.
