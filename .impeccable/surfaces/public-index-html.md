---
version: 1
slug: "public-index-html"
primary_target: "public/index.html"
related_targets: []
---

# Surface Brief — Cinema Roulette (`public/index.html`)

- **Visitor Mode:** `experience`
- **Approved Comp:** `.impeccable/mocks/decision/pick.png`
- **Audience & Job:** Solo viewers and friend groups picking what to watch from 750 curated films, shows, anime, and docs across desktop and mobile browsers, with independent per-browser friend sessions tracking `Currently Watching` (24h active countdown) and `Watched` history in `localStorage` while keeping existing Node server routes intact.
- **Constraints:** Preserve `Cinema Roulette` brand, 750-title read-only `underrated_recommendations.txt`, all filters (pools, tiers, subcategory, search, full/24-sample + reshuffle), Web Audio tick/win sound + mute, zero-dependency Node server routes & `public/` asset files tested by `npm test`, and **explicitly ignore `prefers-reduced-motion: reduce`** so all GSAP choreography, wheel inertia, clapper spring physics, and reveal animations run unconditionally.
- **Signature Interaction & Motion Grammar:** Tactile mechanical paper-and-ink roulette wheel with spring-damped vermilion clapper pointer, GSAP ScrollTrigger + timeline entrance choreography, crisp ink-rule tab flips, live 24h countdown progress bars, and dramatic screening-program reveal card on spin lock.

## Direction contract

- **THESIS:** Cinema Roulette is a tactile repertory screening broadsheet printed on warm archival bone paper in two-color risograph ink, turning a random watchlist draw into tonight's featured film bill — refusing generic dark-mode SaaS dashboard cards and Vegas casino gradients.
- **OWN-WORLD:** Warm archival bone paper stock (`#f2ede2`) with subtle paper texture, deep charcoal ink (`#181818`), vermilion spot ink (`#d83822`) reserved for primary spin actions, pointer, and active highlights, and deep repertory cobalt (`#172b5e`) for session badges and 24h countdown timer bars; condensed editorial serif display headings paired with crisp grotesque labels, tabular index numerals (`01`, `02`, `001`), hairline ink dividers, and sharp bordered pill controls.
- **STORY:** A viewer opens the sheet, filters by media pool, tier, category, or search across 750 curated titles, picks or creates their friend session, spins the oversized mechanical wheel right in the first viewport, and tracks their `Currently Watching` 24h timer or `Watched` log with instant restore and full visual motion.
- **FIRST VIEWPORT:** Full-width printed masthead (`CINEMA ROULETTE — TONIGHT'S SCREENING WHEEL`, `750 Curated Titles`, cobalt `Session: Alex` switcher, `Sound On`) over a single horizontal pill-filter index (`All Pools`, `Movies`, `TV Shows`, `Anime Series`, `Anime Movies`, `Docs & More`, `Underrated / Essentials`, category/search), splitting cleanly into two columns below: left stage dominated by the large paper-and-ink mechanical rotor wheel under a vermilion top pointer above the full-width vermilion `SPIN WHEEL` CTA and framed `001 · Beyond the Infinite Two Minutes (2020)` readout; right numbered repertory ledger showing `Currently Watching` / `Watched` / `Pool` tabs, `01` & `02` active countdown rows with cobalt progress bars and `Restore` / `Mark Watched` actions, plus `SELECTED PROGRAM NOTE · 001` and `Reshuffle 24-Title Sample` below a hairline divider.
- **FORM:** Candidate 1 (`Cinematheque Repertory Program`, top-ranked grounded candidate on the 7-candidate list) · `seed:0b2e96b00e902466`
- **FINISH:** unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
