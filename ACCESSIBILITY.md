# Accessibility

Workingtitle3D is built for people who see color differently or not at all.

## What it does now

- No state is shown by hue alone. Selected, hole, locked, open, pressed, and checked are always shown in words, marks, dashes, or lightness as well.
- Errors show the word `ERROR` in a high-contrast error color tuned to each preset.
- **Five color-blindness presets** (plus Classic green) in the `View` menu, and the Theme builder for any custom palette:
  1. **Monochrome (Achromatopsia)** — default. White and stepped grays only, lifted borders and 3D grid lines to avoid dark-on-dark crush.
  2. **Yellow-cone (Stepped contrast)** — designed for yellow-cone deficiency where shades of one hue and dark-on-dark blur together. Zero yellow reliance (rose-magenta `ERROR`s), wide luminance staircase across panels/controls/borders/grid, deep teal active fill with ice-cyan highlights, and violet guide lines.
  3. **Protanopia (Red-blind)** — Azure sky blue and warm gold on stepped cool-charcoal panels and grid.
  4. **Deuteranopia (Green-blind)** — Cobalt blue and crisp amber on stepped navy-slate panels and grid.
  5. **Tritanopia (Blue-yellow)** — Turquoise-teal and high-contrast coral-rose errors on stepped warm-slate panels and grid.
  - **Classic green** — preserved original green theme with lifted borders and clearer grid lines.
- All built-in presets maintain WCAG AAA text contrast (7:1+) and clear dark-layer separation between background, panels, buttons, borders, and 3D grid lines.
- Overhangs show as stripes, a pattern rather than a color. The printer bed outline is dashed, and whether a part fits the bed is stated in words.
- Tooltips in the View menu explain each control on hover and explain why a greyed-out control is unavailable (off by default).
- Every action has a menu item, and most have a keyboard shortcut.

## Offline and account-free

It works with no network at all and asks for no account.

## Known gaps

- The 3D view is not usable with a screen reader.
- Part colors you pick yourself use a standard filament palette and do not change with the scheme.

## Report a problem

Open an issue describing what you could not do and what you use (screen reader, color vision type, keyboard only). Accessibility problems are treated as bugs.
