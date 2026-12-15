# SLOP CULT dashboard

The opening header shows the current model and thinking level, workspace, local Git status, last commit and up to three recent sessions. Git runs asynchronously with a two-second timeout and a 1 MiB output limit per command; unavailable information is labeled rather than assumed clean. Divergence is omitted when upstream information is unavailable. Repository data is a startup snapshot, not a live monitor. Session titles and other external text are stripped of terminal controls.

A random artwork is selected by default, including the original mascot. Review the full and compact previews to choose a fixed artwork if preferred. Braille and block glyph appearance depends on the terminal font. The artwork is selected once per session, so resizing changes its size but not its identity. The header reserves six terminal rows for the rest of Pi: full artwork is shown only at 40 rows or more when the complete dashboard fits, otherwise the layout progressively reduces artwork and details. Configure these environment variables before starting Pi:

- `SLOP_CULT_ART_MODE=random`: select a random artwork (the default).
- `SLOP_CULT_ART_MODE=daily`: choose by UTC calendar day.
- `SLOP_CULT_ART_MODE=fixed` and `SLOP_CULT_ART=<id>`: choose an artwork; unknown IDs fall back to `horned-oracle`.
- `SLOP_CULT_ART_MODE=disabled`: show no artwork.

Without a mode, an artwork is selected randomly. An unrecognized mode falls back to the original `horned-oracle` mascot.

IDs: `horned-oracle`, `doom-cathedral`, `occult-monolith`, `electric-wizard`, `reaper`, `void`, `ancient-sigil`, `cultist`, `horned-skull`, `skeleton`, `cursed-mountains`, `ritual-altar`. See [all artwork previews](doom-welcome-art.md). No artwork is downloaded. On narrow terminals the header progressively reduces detail to fit.

## Artwork guidance for future changes

The desired direction is **occult cult / doom metal**: gothic cathedrals, ritual spaces, monoliths, shadowed figures, skulls and ominous landscapes, reminiscent of underground album art and woodcut engravings. Preserve the legacy mascot. Desert-amplifier and video-game directions were explored but declined; do not assume they are wanted.

- Start with a recognizable silhouette. Layer shadows and carved negative space; use Braille, blocks and ASCII only where they improve the image. Avoid cartoon faces, isolated novelty glyphs, barcode-like teeth, detached weapons and simple geometric icons.
- The cathedral prototype was approved after its positioning was fixed. The earlier cultist, cathedral and horned-skull sketches were rejected as cartoonish or simplistic. A revised Reaper has been added but has **not** yet been visually approved; its scythe must read as connected to the figure.
- Artwork definitions live in `doom-welcome/artworks.ts`; update the corresponding full and compact previews in `doom-welcome-art.md` whenever a definition changes. Keep IDs stable for existing fixed selections. Each piece has an ID, name, motto, `minWidth`, and full and compact variants.
- **Size and formatting:** keep full artwork at most 15 rows and compact artwork at most four. Aim for a cohesive canvas around 30–40 terminal columns wide; set `minWidth` at least as wide as the widest full or compact line, measured with Pi's `visibleWidth` (not JavaScript string length). Narrower terminals may omit the art. Compose the compact version deliberately rather than mechanically shrinking the full version.
- Store one terminal row per string in the artwork array. Use spaces, not tabs; preserve intentional indentation and internal gaps, and avoid trailing whitespace. Align features on a shared imaginary canvas. The renderer centers **the whole artwork block** using its widest line; never center or trim individual lines. Prefer a readable silhouette and consistent visual weight over filling every cell. Check the result in the target font: glyph shape and perceived spacing can differ even when measured widths pass.
- Preserve the permanent `SLOP CULT` title and `BURN TOKENS · SUMMON BUGS` slogan outside the artwork. Apply existing semantic theme tokens in the renderer; do not embed terminal escape sequences or hardcoded colors.
- Preview in Ghostty with the configured **Iosevka Nerd Font** at normal size. For example, run `SLOP_CULT_ART_MODE=fixed SLOP_CULT_ART=reaper pi`; use a terminal at least 40 rows high for the full artwork when the dashboard fits. Check compact and narrow layouts too. Glyph coverage, spacing and visual quality cannot be established by a width test alone.
- Present prototypes and get the user's visual approval before treating a new style or large batch as finished. Width tests prove bounds and alignment, not artistic quality.
- **Maintenance rule:** whenever artwork, its dimensions, renderer behavior, selection, or preview workflow changes, update this guidance and `doom-welcome-art.md` in the same change. Record newly approved or rejected visual directions here; do not label unreviewed art approved. Run both checks below before handing off.

Validation after artwork changes:

```sh
node --test scripts/doom-welcome.test.mjs
pi --offline --no-extensions --no-mcp --no-skills --no-prompt-templates --no-session -e ./pi/tests/doom-welcome.ts -p test
```

The first check keeps the gallery in sync with the definitions; the Pi-hosted check uses actual terminal-width utilities.
