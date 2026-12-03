# Accessibility

Workingtitle3D is built by someone with a rare form of color blindness, for everyone who sees
color differently or not at all.

## What it does now

- No state is shown by hue alone. Selected, hole, locked, open and checked are said in
  words, marks or lightness as well.
- Errors use one bright yellow with the word ERROR, readable in grayscale.
- Three color schemes in the View menu: High contrast (default, white and grays only), Green,
  and Blue (for red-green color blindness). The Theme builder makes any other.
- Text contrast on the default scheme works out at 8.8:1 to 19.8:1 against the panels
  (WCAG ratio, from its color values).
- Overhangs show as stripes, a pattern rather than a color. The printer bed outline is dashed,
  and whether a part fits the bed is said in words.
- Tooltips in the View menu explain each control on hover, and say why a greyed-out one is
  unavailable. They are off by default.
- Every action has a menu item, and most have a key.

## Offline and account-free

It works with no network at all and asks for no account. Many free modellers demand a login
even when they run on your own machine. This one does not, and will not. Being able to use a
tool without handing over an identity is part of being able to use it at all.

## Known gaps

- The 3D view is not usable with a screen reader.
- Part colors you pick yourself use a standard palette and do not change with the scheme.
- Keyboard focus is not yet shown clearly on every control.

## Report a problem

Open an issue describing what you could not do and what you use (screen reader, color
vision type, keyboard only). Accessibility problems are treated as bugs.
