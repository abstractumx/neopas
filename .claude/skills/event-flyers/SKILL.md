---
name: event-flyers
description: How to make flyers and posters for an event we sell: required facts, print and social formats, layout rules, the QR link, and the check-render-look loop with tools/flyer.py. Use when designing, reviewing or re-rendering any flyer, poster, locandina or event visual.
---
# Event flyers and posters

A flyer has one job: someone who sees it for three seconds knows **what, when, where**, and can
get a ticket by scanning. Beauty earns the three seconds; the facts do the selling.

Visual language comes from the `canvas-design` skill (installed from Anthropic's public skills):
write a short design philosophy, then express it. Its "minimal text" rule applies to decoration,
not to the facts block below, which must always be there and readable.

## Before designing
- Only events whose venue file says `reseller_agreement: yes` (the tool refuses others).
- Read `knowledge/events/<slug>.md`, the venue file, `knowledge/brand-voice.md` and the campaign
  brief `campaigns/<id>/brief.md`. The campaign id is the folder name.
- Facts come only from those files. No invented line-up, price, time or "special guest".

## The facts block (every format)
1. Event title, exactly as in the event file.
2. Day and date (and doors time if the file has one).
3. Venue name and city.
4. Minimum age printed as `18+` (or the event's own `min_age`, e.g. `21+`).
5. Optional: "from €X", where X is one of the event's ticket prices (the tool checks).
6. QR code (`{{qr}}`) and the short link (`{{link}}`) on print formats; NEOPAS small, never louder
   than the event.
Line-up names only if they are in the event file, in the file's order of importance.

## Never on a flyer
- Scarcity ("sold out", "last tickets", "selling fast"): a printed flyer cannot stay true.
- Drinking offers or imagery of excess (open bar, free shots, bottles as the hero).
- Anything aimed at minors: cartoon characters, toys, school imagery, kid-like styles.
- The venue's or an artist's logo, photos or artwork, unless the venue file lists assets we have
  the right to use; put them in `campaigns/<id>/flyers/assets/` with a `SOURCES.md` line each.
- Other people's poster designs. Original work only (canvas-design says the same).
- Remote files: fonts and images must be local (fonts are in
  `.claude/skills/canvas-design/canvas-fonts/`; copy the ones you use into `flyers/assets/`).

## Formats (`python3 tools/flyer.py formats`)
| Format | Size | Use |
|---|---|---|
| `a5` | 148 × 210 mm + 3 mm bleed | hand-out flyer |
| `a4`, `a3` | 210 × 297 / 297 × 420 mm + 3 mm bleed | posters in venues, shops, universities' notice boards where allowed |
| `post` | 1080 × 1350 px | Instagram/Facebook feed |
| `square` | 1080 × 1080 px | feeds, WhatsApp |
| `story` | 1080 × 1920 px | stories; keep the top 250 px and bottom 300 px free of text (app controls cover them) |

The tool sets the page size and these CSS variables: `--safe` (where text may go: 8 mm inside the
trim on print, 64 px on social), `--bleed`, `--page-w`, `--page-h`. Backgrounds run to the page
edge; text and the QR stay inside `--safe`.

## Readability
- Title: at least 36 pt on A5, 90 pt on A3; the facts block at least 9 pt on A5, 20 pt on A3,
  36 px on social.
- Contrast between text and background at least 4.5 : 1. No text over busy texture.
- QR: at least 25 mm on print (40 mm on A3), dark on white, a white margin of 3 mm around it,
  never distorted, never on a gradient.
- One family for the facts, at most one more for the title.

## The loop
1. Write `campaigns/<id>/flyers/philosophy.md` (canvas-design step 1, kept short: 1-2 paragraphs).
2. Write the design as `campaigns/<id>/flyers/<name>.html`: one self-contained HTML file, CSS only,
   shapes in SVG/CSS, fonts via `@font-face` from `flyers/assets/`.
3. `python3 tools/flyer.py check --campaign <id> --event <slug> --html <file>` until it passes.
4. `python3 tools/flyer.py render ... --format a5 a3 post story` (the formats the brief asks for).
5. Open every PNG and look at it (Read the file). Check: nothing cut or overlapping, text inside
   the safe area, QR crisp and large enough, the facts readable at a glance, the event's mood.
   Fix the HTML and render again; a second pass that removes is better than one that adds.
6. Write `campaigns/<id>/flyers/README.md`: files made, which format is for what, the link in
   the QR, fonts used (all OFL, licences next to the fonts in the canvas-design skill).
7. Ask compliance-guard to review before anything is printed or posted. Social captions are the
   copywriter's; posting is done by hand.

The PDF is RGB with 3 mm bleed; a print shop converts it for offset printing. If the owner names a
printer with other specs, follow theirs.
