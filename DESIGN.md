---
name: "Cinema Roulette"
description: "Tactile repertory screening broadsheet on warm archival bone paper with charcoal, vermilion, and deep cobalt ink."
colors:
  vermilion: "#c5391e"
  vermilion-ink: "#b13119"
  vermilion-hover: "#ad2f16"
  cobalt: "#182756"
  cobalt-hover: "#21346f"
  paper-bone: "#f6ebe3"
  paper-linen: "#ede3cc"
  ink-charcoal: "#141211"
  ink-solid: "#171716"
  ink-muted: "#5a5751"
  rule-hairline: "rgba(20, 18, 17, 0.24)"
  on-ink-bone: "#f4ece2"
  on-accent-cream: "#f8ece6"
typography:
  display:
    fontFamily: "Noto Serif Display, Georgia, serif"
    fontSize: "36.5px"
    fontWeight: 700
    lineHeight: 1.04
    letterSpacing: "-0.02em"
    fontVariation: "\"wdth\" 62.5, \"wght\" 700"
  headline:
    fontFamily: "Sofia Sans Condensed, Barlow Condensed, sans-serif"
    fontSize: "30px"
    fontWeight: 600
    lineHeight: 1.05
    letterSpacing: "0em"
  title:
    fontFamily: "Barlow Condensed, Archivo Narrow, sans-serif"
    fontSize: "21px"
    fontWeight: 600
    lineHeight: 1.08
    letterSpacing: "0.04em"
  body:
    fontFamily: "Archivo Narrow, Barlow Condensed, sans-serif"
    fontSize: "20px"
    fontWeight: 500
    lineHeight: 1.24
    letterSpacing: "0em"
  label:
    fontFamily: "Barlow Condensed, Archivo Narrow, sans-serif"
    fontSize: "16px"
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: "0.04em"
rounded:
  inner: "3px"
  xs: "4px"
  sm: "5px"
  md: "6px"
  pill: "999px"
  full: "50%"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  2xl: "32px"
components:
  button-spin:
    backgroundColor: "{colors.vermilion}"
    textColor: "{colors.on-accent-cream}"
    typography: "{typography.title}"
    rounded: "{rounded.sm}"
    padding: "0 16px"
    height: "36px"
  button-spin-hover:
    backgroundColor: "{colors.vermilion-hover}"
    textColor: "{colors.on-accent-cream}"
  button-session:
    backgroundColor: "{colors.cobalt}"
    textColor: "{colors.on-accent-cream}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "37px"
  button-session-hover:
    backgroundColor: "{colors.cobalt-hover}"
    textColor: "{colors.on-accent-cream}"
  button-outline:
    backgroundColor: "transparent"
    textColor: "{colors.ink-charcoal}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "0 13px"
    height: "34px"
  button-outline-hover:
    backgroundColor: "rgba(20, 18, 17, 0.08)"
    textColor: "{colors.ink-charcoal}"
  pill-filter:
    backgroundColor: "transparent"
    textColor: "{colors.ink-charcoal}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0 8px"
    height: "36px"
  pill-filter-active:
    backgroundColor: "{colors.ink-solid}"
    textColor: "{colors.on-ink-bone}"
  tab-ledger:
    backgroundColor: "transparent"
    textColor: "{colors.ink-charcoal}"
    typography: "{typography.body}"
    rounded: "6px 6px 0 0"
    padding: "0 14px"
    height: "42px"
  tab-ledger-active:
    backgroundColor: "{colors.ink-solid}"
    textColor: "{colors.on-ink-bone}"
  input-search:
    backgroundColor: "rgba(255, 255, 255, 0.25)"
    textColor: "{colors.ink-charcoal}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "36px"
  progress-track:
    backgroundColor: "{colors.paper-bone}"
    textColor: "{colors.ink-charcoal}"
    rounded: "{rounded.pill}"
    height: "20px"
    width: "272px"
  progress-fill:
    backgroundColor: "{colors.cobalt}"
    rounded: "{rounded.pill}"
    height: "20px"
  needle-readout:
    backgroundColor: "rgba(255, 255, 255, 0.16)"
    textColor: "{colors.ink-charcoal}"
    typography: "{typography.display}"
    rounded: "{rounded.sm}"
    padding: "0 18px"
    height: "38px"
  dialog-sheet:
    backgroundColor: "{colors.paper-bone}"
    textColor: "{colors.ink-charcoal}"
    rounded: "{rounded.md}"
    padding: "22px 24px 24px"
    width: "640px"
---

<!-- World provenance: Cinematheque Repertory Program (seed:0b2e96b00e902466) -->

# Design System: Cinema Roulette

## Overview

**Creative North Star: "Cinematheque Repertory Program"**

Cinema Roulette treats title selection as an archival repertory screening broadsheet printed on warm bone paper stock (`public/assets/plates/paper-texture.png`) in deep charcoal ink, vermilion spot accents, and repertory cobalt timekeeping bars. Grown from the `Cinematheque Repertory Program` world (`seed:0b2e96b00e902466`), the shipped implementation refines the broadsheet palette into warm bone (`#f6ebe3`), alternating linen (`#ede3cc`), charcoal ink (`#141211` / `#171716`), vermilion (`#c5391e` / `#b13119`), and deep cobalt (`#182756`) paired with self-hosted `Noto Serif Display`, `Sofia Sans Condensed`, `Barlow Condensed`, and `Archivo Narrow` web fonts.

The interface rejects dark-mode SaaS cards, drop shadows, frosted glass, and Vegas roulette gradients in favor of explicit `1.5px–2px` ink rules, double-bordered colophon dividers, crisp `5px–6px` ticket corners, and tabular index numerals (`01`, `02`, `001`). By product requirement, the experience explicitly bypasses `prefers-reduced-motion: reduce` so GSAP entrance, tab, scroll, and modal transitions as well as canvas wheel deceleration and spring-damped clapper physics always run in full.

**Key Characteristics:**
- Tiled warm archival bone paper (`#f6ebe3` + `public/assets/plates/paper-texture.png`) across both the broadsheet page and modal dialog sheets.
- Flat, zero-shadow architectural partitioning driven by `1.5px–2px` charcoal rules and `5px–6px` double-line broadsheet dividers.
- Two-role spot accent split: vermilion (`#c5391e` / `#b13119`) for spin action, clapper pointer, and locked picks; deep cobalt (`#182756`) for friend sessions and 24-hour countdown tracking.
- Condensed variable-width editorial serif (`Noto Serif Display`) for masthead, needle readout, and indices paired with `Sofia Sans Condensed`, `Barlow Condensed`, and `Archivo Narrow` for narrow grotesque headings, labels, and tabular numerals.
- Unconditional motion choreography (`public/animations.js` + `public/wheel.js`) intentionally ignoring `prefers-reduced-motion: reduce`.

## Colors

The palette behaves like two-color risograph ink plus a timekeeping stamp pressed onto uncoated warm archival paper, where light tones belong to paper stock and saturated accents appear only on active controls and mechanical indicators.

### Primary
- **Vermilion Spot Ink** (`#c5391e`): Primary `SPIN WHEEL` CTA (`--vermilion`), SVG clapper pointer fill, locked-in slice highlight (`rgba(197, 57, 30, 0.12)`–`0.30`) and stroke, locked readout border, index row hover CTA fill, search caret, and `:focus-visible` `2px` outline.
- **Vermilion Editorial Ink** (`#b13119`): High-contrast printed vermilion (`--vermilion-ink`) used for small text roles (`Underrated Gem` badge border/text, `.winner-submeta`, and `.dialog-feedback` status messages).
- **Vermilion Press Hover** (`#ad2f16`): Hover fill (`--vermilion-hover`) for `.spin-cta` and `.btn-vermilion`.

### Secondary
- **Repertory Cobalt** (`#182756`): Active friend-session management (`--cobalt` on `.cobalt-outline` and active `.session-item` borders/tints), 24-hour `.progress-fill` bars, `.winner-countdown-label`, and `Essential Pick` badges. (Note: `.session-btn` in `public/styles.css` uses close literals `#162659` fill / `#152558` border.)
- **Repertory Cobalt Hover** (`#21346f`): Hover fill (`--cobalt-hover`) on `.session-btn` and `.cobalt-outline`.

### Neutral
- **Warm Bone Paper** (`#f6ebe3`): Primary sheet canvas (`--bg-paper`), `.progress-track` interior, modal `.repertory-dialog` surface, and empty/outer rotor ring fill beneath `assets/plates/paper-texture.png`.
- **Warm Linen Paper** (`#ede3cc`): Alternating wheel slice fill (`PAPER_TONES[0]`, paired with `#f7efe6` in `public/wheel.js`), `.winner-badge` translucent base (`rgba(237, 227, 204, 0.6)`), and `.index-row:hover` tint (`rgba(237, 227, 204, 0.72)`).
- **Charcoal Ink** (`#141211`): Primary typography, `1.5px–2.25px` borders, horizontal/vertical rules, wheel slice strokes, and modal `::backdrop` scrim (`rgba(20, 18, 17, 0.58)`).
- **Solid Charcoal Ink** (`#171716`): Inverted fill (`--ink-solid`) for the active `All Pools` pill, active `.ledger-tab`, and active `.mode-btn`.
- **Sepia Muted Ink** (`#5a5751`): Secondary metadata (`--ink-muted`), inactive `.tier-half`, search placeholders, helper notes, dossier `<dt>` labels, and colophon footer copy.
- **Hairline Ink Rule** (`rgba(20, 18, 17, 0.24)`): Subtle vertical and horizontal dividers (`--rule-hairline`) between appendix columns and `.dossier-stats` rows.
- **On-Ink Bone** (`#f4ece2`): Warm light paper ink set inside solid `#171716` active pills, ledger tabs, and mode toggles.
- **On-Accent Cream** (`#f8ece6`): Warm cream text set on `#c5391e` vermilion CTA buttons (with `#f7f1f0` used on cobalt session controls and `.btn-vermilion`).

### Named Rules
**The Spot-Ink Scarcity Rule.** Vermilion (`#c5391e` / `#b13119`) is restricted to spin initiation, the mechanical clapper pointer, the locked-in wheel slice and readout state, `:focus-visible` rings, and `Underrated` status ink—never applied as a panel fill or multi-chip decoration.
**The Cobalt Timekeeping Rule.** Repertory cobalt (`#182756`) is strictly reserved for friend-session ownership controls, the 24-hour active watch countdown bars, and `Essential Pick` badges, separating time-bound viewer state from selection mechanics.

## Typography

**Display Font:** Noto Serif Display (with Georgia, serif fallback)
**Condensed Heading Font:** Sofia Sans Condensed (with Barlow Condensed, sans-serif fallback)
**Condensed UI Font:** Barlow Condensed (with Archivo Narrow, sans-serif fallback)
**Body Font:** Archivo Narrow (with Barlow Condensed, sans-serif fallback)

**Character:** Upright condensed editorial serif display (`wdth` `62.5–68`) for the masthead, needle readout, and numbered indices paired with compact narrow grotesque faces (`Sofia Sans Condensed`, `Barlow Condensed`, `Archivo Narrow`) and tabular numerals (`tabular-nums`), allowing dense screening schedules and 750-title counts to pack into broadsheet columns without wrapping jitter.

### Hierarchy
- **Display** (`700`, `36.5px` at `1376px` stage / `clamp(23px, 6.2vw, 34px)` mobile, `1.04`, `-0.02em`, `wdth` `62.5`): Full-width uppercase masthead (`CINEMA ROULETTE — TONIGHT'S SCREENING WHEEL`), framed `.needle-text` readout (`calc(26 * var(--px))`, `wdth` `62.5`), and large ledger numerals (`calc(36 * var(--px))`, `wdth` `68`, `line-height: 1`) in `Noto Serif Display`.
- **Headline** (`600`, `25px–32px`, `1.0–1.1`): Selected program note title (`calc(30 * var(--px))`), `Curated Archive` index heading (`30px`), `.index-row-title` (`25px`), modal `.dialog-title` (`32px`), and `.dossier-stats dd` counts (`28px`) in `Sofia Sans Condensed`.
- **Title** (`600`, `21px–24px`, `1.08`, `0.04em` uppercase on spin CTA): Primary `SPIN WHEEL` button (`calc(21 * var(--px))` in `Barlow Condensed`), appendix section labels (`24px`), and session modal names (`22px`).
- **Body** (`500`, `18px–22px`, `1.1–1.32`): Filter pills (`calc(20 * var(--px))`), ledger entry titles (`calc(22 * var(--px))`), synopsis copy (`calc(21 * var(--px))` in `1376px` stage / `17.5px` mobile), modal body copy (`18px–20px`), and select/input controls (`18px–18.5px`) in `Archivo Narrow`.
- **Label** (`500–600`, `14.5px–19.5px`, `1.0–1.1`, `0.03em–0.04em`): Ledger `HH:MM:SS` timers (`calc(19.5 * var(--px))`), `.ledger-tab` (`calc(19 * var(--px))`), `.colophon-row` (`16px`, `0.04em`), `.index-row-cta` (`16px`), and `.stat-pair dt` (`14.5px`).

### Named Rules
**The Condensed Masthead & Tabular Index Rule.** Display headlines, needle readouts, and ledger row indices (`01`, `02`) compress horizontally using `Noto Serif Display` width axes (`"wdth" 62.5–68`), while every count, catalog ID, and live `HH:MM:SS` timer carries `.tabular` (`font-variant-numeric: tabular-nums`) to eliminate horizontal layout shift during ticks and spins.

## Layout

Above `960px`, the first viewport (`.broadsheet-hero`) operates as a fixed-proportion broadsheet plate (`aspect-ratio: 1376 / 768`, `max-width: 1600px`) using `container-type: inline-size` and `--px: calc(100cqw / 1376)` with absolute percentage regions (`--r-*`). A `2px` `.masthead-rule` separates the single-row masthead (`2.62%` horizontal inset, `94.62%` rule width) from the horizontal `.filter-strip`, followed by a second `2px` `.filter-rule` at `18.23%`. Below it, a `1.5px` vertical `.column-divider` at `49.71%` partitions the left screening rotor (`#wheel-canvas` at `442 * var(--px)`, `.spin-cta`, double-framed `.needle-readout`) from the right repertory ledger (`Currently Watching` / `Watched` / `Pool` tabs, `35.6%`-tall scrollable `.ledger-panels` with `67px`-scaled rows, `.note-rule`, `.program-note`, `.reshuffle-btn`, and `.bottom-rule`).

Below the first viewport, `.program-appendices` (`max-width: 1600px`, `padding: 20px 2.76% 40px`) opens with a `6px` double-line `.appendix-divider` (`2px` top + `1.5px` bottom), flows into a 3-column `.appendix-controls-grid` (`gap: 32px`, separated by `1.5px` `rgba(20, 18, 17, 0.24)` vertical pseudo-rules), crosses a `1.75px` `.appendix-rule-single`, renders the 5-row `.index-ledger` (`grid-template-columns: 200px 1fr auto`, `13px 6px` row padding), and closes with `.broadsheet-colophon`. At `<= 960px`, `.broadsheet-hero` resets `--px: 1px` and collapses into a single-column vertical flex stack (`padding: 16px 16px 20px`, `gap: 12px`), hiding `.column-divider` and `.bottom-rule`, scaling the rotor shell to `min(88vw, 358px)`, stacking `.appendix-controls-grid` to `1fr`, and stacking `.ledger-actions` below the progress bar; at `<= 600px`, `.ledger-tab` tightens to `13px` and `0 4px` padding.

### Named Rules
**The Ink-Rule Partition Rule.** Divide spatial zones exclusively with crisp `1.5px–2px` charcoal ink rules and `5px–6px` double-rule dividers rather than card containers, drop-shadow gutters, or rounded background panels.

## Elevation & Depth

This design system uses **no drop shadows (`box-shadow: none`)** anywhere in the DOM or canvas. Physical presence and layering come instead from the tiled warm paper plate (`assets/plates/paper-texture.png`), explicit `1.5px–2.25px` `#141211` outer strokes, double-line framing (`.needle-readout` `2px` outer border plus `inset: 3px` `1.25px` inner `::after` rule; `.appendix-divider`, `.colophon-rule`, and `.dialog-double-rule` double strokes), low-opacity surface washes (`rgba(255, 255, 255, 0.16–0.35)` on inputs/readout/session rows, `rgba(24, 39, 86, 0.06–0.08)` on active session/countdown containers, `rgba(197, 57, 30, 0.11)` on locked readout), and a flat `rgba(20, 18, 17, 0.58)` `<dialog>::backdrop` scrim for modal overlays. Tactile button response comes from subtle `translateY(-1px)` hover lifts and `scale(0.975)` (`scale(0.99)` on `.spin-cta`) active depression rather than shadow growth.

### Named Rules
**The Zero-Shadow Broadsheet Rule.** Never add `box-shadow`, soft elevation halos, or backdrop blur to buttons, cards, rows, or dialogs; communicate hierarchy strictly through paper grain, border weight (`1.25px–2.25px`), double-rule dividers, and flat tonal tinting.

## Shapes

The shape language pairs crisp rectangular broadsheet tickets with two strictly scoped curvilinear geometries:
- **Ticket Controls & Frames (`5px` / `6px`):** Action buttons (`.session-btn`, `.spin-cta`, `.needle-readout`, `.btn-ledger`, `.reshuffle-btn`, `.btn-outline`, `.btn-vermilion`, `.index-row-cta`, `.dialog-input`, `.winner-badge`) use `5px` corners (`calc(5 * var(--px))` in the desktop stage), while filter strip pills, `.sound-btn`, `.repertory-select`, `.mode-toggle`, `.repertory-dialog`, `.session-item`, and `.winner-countdown-box` use `6px` corners.
- **Nested Segment Insets (`3px` / `4px`):** Sub-controls inside bordered frames step down in radius—`4px` on `.tier-half` and `.mode-btn` inside `6px` wrappers, and `3px` on the inner `.needle-readout::after` rule inside its `5px` outer frame.
- **Flush Tab Tops (`6px 6px 0 0`):** `.ledger-tab` removes bottom radii so active `#171716` tabs seat flush onto the `1.75px` `.tabs-rule`.
- **Full-Pill Progress (`999px`):** Reserved exclusively for `.progress-track` (`height: calc(20 * var(--px))`, `1.75px` `#141211` stroke) and `.progress-fill`.
- **Mechanical Circle & Clapper Wedge (`50%` / SVG Triangle):** `#wheel-canvas`, `.wheel-hub-btn`, and the spinning pulse ring `.wheel-shell.spinning::before` use `border-radius: 50%`, topped by an inline SVG pointer wedge (`viewBox="0 0 40 44"`, `M20 42L3 4H37L20 42Z`) rotating about `transform-origin: 50% 14%`.

### Named Rules
**The Flush-Tab & Pill-Meter Rule.** Keep ticket buttons and dialogs crisp at `5px–6px`, flatten the bottom corners (`6px 6px 0 0`) of ledger tabs onto their baseline rule, and reserve `999px` pill geometry strictly for 24-hour countdown progress bars.

## Components

### Buttons
- **Primary Spin CTA (`.spin-cta`):** Full-column vermilion (`#c5391e`) rectangular ticket (`5px` radius, `1.5px` `#c5391e` border, `36px` stage-scaled height), `Barlow Condensed` `600` uppercase `0.04em` tracking in `#f8ece6`; shifts to `#ad2f16` + `translateY(-1px)` on `:hover`, `scale(0.99)` on `:active`, and `2px solid #c5391e` (`outline-offset: 2px`) on `:focus-visible`. (`public/styles.css` `.btn-vermilion` inside modals uses `Sofia Sans Condensed` `600` at `19px`, `#f7f1f0` ink.)
- **Cobalt Session Controls (`.session-btn`, `.btn-outline.cobalt-outline`):** Solid repertory cobalt (`#182756` / `#162659` literal on `.session-btn`) with `#f7f1f0` ink and `5px` corners (`37px` stage height / `34px` appendix height); hovers to `#21346f` + `translateY(-1px)`, depresses to `scale(0.975)`.
- **Outlined Paper Buttons (`.sound-btn`, `.btn-ledger`, `.reshuffle-btn`, `.btn-outline`):** Transparent paper fill with `1.75px–2px` `#141211` borders (`5px` radius, `6px` on `.sound-btn`), `#141211` text, `rgba(20, 18, 17, 0.06–0.08)` hover wash, `scale(0.975)` press, and `opacity: 0.45` disabled state.

### Chips & Filter Pills
- **Media Pool Pills (`.pill-btn`):** `36px` stage-scaled (`32px` mobile) chips (`6px` radius, `1.75px solid #141211`). `All Pools` fills solid `#171716` with `#f4ece2` ink when active; isolated medium pills tint to `rgba(20, 18, 17, 0.08)` when `.is-selected`.
- **Split Tier Toggle (`.tier-pill` / `.tier-half`) & Mode Toggle (`.mode-toggle` / `.mode-btn`):** `1.75px solid #141211` `6px` outer shell housing `4px` segment buttons (`#5a5751` muted when inactive; `#171716` / `#f4ece2` fill on active `.mode-btn`).
- **Screening Badges (`.winner-badge`):** `5px` radius, `1.5px` stroke, `3px 10px` padding on `rgba(237, 227, 204, 0.6)`; `.tier-underrated` shifts border/ink to `#b13119` and `.tier-essential` shifts to `#182756`.

### Containers, Ledger Rows & Dialogs
- **Needle Readout Banner (`.needle-readout`):** `38px` stage-scaled double-framed plate (`2px solid #141211` outer border + `inset: 3px` `1.25px` inner `::after` border, `5px` / `3px` radii, `rgba(255, 255, 255, 0.16)` wash) displaying `Noto Serif Display` `wdth` `62.5` `700` title; shifts to `rgba(197, 57, 30, 0.11)` with `#c5391e` border when `.locked-in` and pulses via GSAP `animateWinnerLock`.
- **Repertory Ledger Row (`.ledger-row`):** `67px` stage-scaled 3-column grid (`48px` index numeral | `358px` title + `272px` cobalt `999px` countdown bar + `76px` timer | action buttons) over a `2px solid #141211` bottom rule (`1.5px` and 2-column stacked actions at `<= 960px`).
- **Medium Index Row (`.index-row`):** Full-width interactive ledger row (`1.5px solid #141211` bottom rule, `13px 6px` padding). Enabled rows shift on `.index-row:hover:not(:disabled)` to `rgba(237, 227, 204, 0.72)` and `padding-left: 12px` while `.index-row-cta` fills `#c5391e` with `#f8ece6` ink; `.index-row:disabled` drops to `opacity: 0.65` with `cursor: default` when a medium has zero titles in offline preview.
- **Repertory Dialogs (`.repertory-dialog` / `.dialog-sheet`):** Native `<dialog>` (`min(640px, calc(100vw - 28px))`, `2.25px solid #141211`, `6px` radius, `#f6ebe3` + paper grain, `22px 24px 24px` inner padding, `rgba(20, 18, 17, 0.58)` backdrop) entering via GSAP (`380ms power3.out`, `45ms` child stagger) and exiting in `190ms power2.in`.

### Inputs / Fields
- **Search & Modal Inputs (`.search-pill`, `.dialog-input`) & Subcategory Select (`.repertory-select`):** `1.75px solid #141211` borders (`6px` radius on `.search-pill` / `.repertory-select`, `5px` on `.dialog-input`), translucent white washes (`rgba(255, 255, 255, 0.25–0.35)`), `#5a5751` placeholder text, `caret-color: #c5391e`, and `2px solid #c5391e` `:focus-visible` ring.

### Navigation (Ledger Tabs)
- **Ledger Tab Bar (`.ledger-tabs` / `.ledger-tab`):** Three horizontal tabs (`Currently Watching`, `Watched`, `Pool`) with `border: 0`, `6px 6px 0 0` top corners, `0 14px` padding (`0 4px` at `<= 600px`), sitting directly above `.tabs-rule`. Active tab fills `#171716` with `#f4ece2` ink; switching triggers GSAP `animateTabSwitch` row fade/slide (`280ms`, `32ms` stagger).

### Signature Component: Mechanical Paper-and-Ink Roulette Rotor
- **Canvas & Clapper (`#wheel-canvas`, `.wheel-pointer`, `.wheel-hub-btn`):** `442 * var(--px)` (`min(88vw, 358px)` mobile) circular `<canvas>` buffered at `min(devicePixelRatio, 2)` supporting up to 500 slices. Alternating wedges fill `#ede3cc` and `#f7efe6` with `1.75px` `#141211` radial strokes (`<= 100` slices) or `0.65px` `rgba(20, 18, 17, 0.35)` strokes (`> 100` slices), framed by dual `2.5px` `#141211` outer rings and `1.5px` perimeter tick marks (`<= 48`), centered on a 56-tooth serrated `#181615` camera-lens hub (`#f2ede2` / `#ddd6c6` / `#c8c0af` / `#312e2b` / `#151312` rings) clickable via an `84px`-scaled invisible `.wheel-hub-btn`.
- **Physics & Motion (Unconditional):** Clicking Spin or the hub runs `animateSpinStart` (`1.024` shell pulse + hub recoil), a `240ms` `-0.11 rad` wind-up, and a `4500ms` `easeOutQuint` 6-turn deceleration (`public/wheel.js`) driving real-time spring-damped `.wheel-pointer` deflection (`-28deg` to `14deg`), a `0.7s` pulsing `#c5391e` `.wheel-shell.spinning::before` halo, Web Audio triangle ticks (`public/audio.js`), and a `360ms` vermilion winner lock highlight—always active regardless of `prefers-reduced-motion: reduce`.

## Do's and Don'ts

### Do:
- **Do** use the exact normative `:root` colors (`#f6ebe3`, `#ede3cc`, `#141211`, `#171716`, `#5a5751`, `#c5391e`, `#b13119`, `#182756`) layered over `assets/plates/paper-texture.png` on every broadsheet surface and modal sheet.
- **Do** partition layout zones with `1.5px–2px` charcoal rules and `5px–6px` double-rule dividers (`border-top: 2px solid #141211; border-bottom: 1.5px solid #141211`), preserving flat zero-shadow depth.
- **Do** keep vermilion (`#c5391e` / `#b13119`) scoped to spin triggers, the top clapper pointer, locked-in slice/readout state, focus outlines, and `Underrated` cues, and keep cobalt (`#182756`) scoped to friend sessions and 24-hour countdown bars.
- **Do** enforce `.tabular` (`font-variant-numeric: tabular-nums`) on all counters, catalog IDs, and `HH:MM:SS` countdowns, and condensed `wdth` `62.5–68` variation settings on `Noto Serif Display` mastheads, needle readouts, and ledger indices.
- **Do** execute all GSAP timelines, ScrollTrigger reveals, CSS spin-ring pulses, and `requestAnimationFrame` wheel/clapper physics unconditionally, explicitly bypassing `prefers-reduced-motion: reduce`.
- **Do** preserve `2px solid #c5391e` (`outline-offset: 2px`) `:focus-visible` rings across all buttons, tabs, filter pills, selectable ledger rows, and inputs.

### Don't:
- **Don't** add `box-shadow`, blurred elevation halos, dark-mode surfaces, frosted glass (`backdrop-filter`), or saturated casino wheel gradients anywhere in the UI.
- **Don't** apply pill rounding (`999px`) to buttons, pills, or cards; keep interactive controls at `5px–6px`, reserve `999px` exclusively for 24-hour countdown bars, and reserve `50%` exclusively for the wheel rotor.
- **Don't** wrap GSAP animations, `.wheel-shell.spinning::before`, or canvas spin/clapper loops in `@media (prefers-reduced-motion: reduce)` guards.
- **Don't** introduce un-canonized eyebrow kickers above section headings or unrelated display/monospace font stacks outside `Noto Serif Display`, `Sofia Sans Condensed`, `Barlow Condensed`, and `Archivo Narrow`.
- **Don't** colorize roulette wedges with multi-color rainbow fills; alternate warm paper tones (`#ede3cc` and `#f7efe6`) so the vermilion pointer and active wedge highlight retain maximum contrast.
