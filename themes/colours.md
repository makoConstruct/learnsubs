# Theme colours

The colours in `default.json` are sRGB hex (`#RRGGBB`): `Subtitles.svelte` and `ass.ts` parse them as such and blend
them in sRGB. They are designed in OKLCH (L lightness 0–1, C chroma, h hue in degrees), which says how light and how
vivid a colour looks, and stored as the hex it gives.

## `pause_colors` and `pause_colors_p3`

The study look (paused, or playing with Advanced view) draws each set of matching words in a colour: set `n`, numbered
by its first spoken word (`web/src/lib/render/sets.ts`), takes colour `n mod 8`. A word in no set is in `idle_color`,
`#d0d0d0` (L 0.86, C 0). Where the browser and screen show Display P3 (`(color-gamut: p3)`), `Subtitles.svelte` draws
the sets in `pause_colors_p3`, otherwise in `pause_colors`. Over a black outline, in this order:

| Set | Colour   | sRGB      | L     | h   | C sRGB | C P3  | P3                                   |
|-----|----------|-----------|-------|-----|--------|-------|--------------------------------------|
| 0   | sky      | `#70D3FF` | 0.823 | 229 | 0.112  | 0.121 | `color(display-p3 0.5126 0.8209 0.9989)` |
| 1   | green    | `#09F43B` | 0.840 | 144 | 0.269  | 0.350 | `color(display-p3 0.2374 0.9765 0.0268)` |
| 2   | pink     | `#FF9EC4` | 0.808 | 355 | 0.123  | 0.161 | `color(display-p3 0.9989 0.5944 0.7670)` |
| 3   | lavender | `#AB8CFF` | 0.717 | 294 | 0.164  | 0.178 | `color(display-p3 0.6528 0.5430 0.9983)` |
| 4   | coral    | `#FF8A5C` | 0.753 | 42  | 0.155  | 0.196 | `color(display-p3 0.9986 0.5188 0.3037)` |
| 5   | yellow   | `#F8E809` | 0.915 | 105 | 0.193  | 0.223 | `color(display-p3 0.9744 0.9118 0.0330)` |
| 6   | aqua     | `#09EAC0` | 0.836 | 173 | 0.159  | 0.217 | `color(display-p3 0.0348 0.9397 0.7505)` |
| 7   | amber    | `#FDBB07` | 0.831 | 83  | 0.170  | 0.196 | `color(display-p3 0.9778 0.7337 0.0244)` |

A colour's two versions share its L and h; each is at 99.5% of the most C its gamut allows there. So the hex is the P3
colour brought into sRGB by lowering only its chroma, and either list can be worked out from the other's L and h.
Change both together. (A browser that meets a P3 colour on an sRGB screen may clip each channel instead, shifting
hue and lightness, so the sRGB list is kept rather than left to the browser.)

How they were chosen (2026-11-23):

- **Most chroma for the lightness and hue.** As vivid as each colour can be at its lightness. Five of the first
  palette's eight already were in sRGB; green, yellow and aqua were raised, which also took green and aqua, the closest
  pair, apart. P3 adds most to aqua, green, pink and coral (+26–36%) and least to sky and lavender (+8%).
- **The first palette's lightness.** Light colours (L 0.72–0.92) read over film inside the black outline and stay near
  the idle grey's brightness; the darkest is about 8:1 against the outline. Alternating light and dark sets (L 0.72 /
  0.90) separated sets more but was louder and dimmer than the owner wanted.
- **A small lightness step where two looked alike.** Lavender went from L 0.77 to 0.72, away from sky, and amber from
  0.86 to 0.83, away from yellow. Both were lowered rather than their neighbours raised: below these hues' most vivid
  lightness a lower L allows more C, so both also got more vivid, where lightening sky would have paled it.
- **The order.** Amber is last, the owner's choice; so the first sets, which most lines use, are sky, green, pink and
  lavender. Green and aqua (sets 1 and 6) meet only on lines of seven sets or more.

## Changing a colour

- Judge by eye: render the real `Subtitles.svelte` over film frames at a real player's size, the old and new side by
  side, and let the owner choose. The owner is partially colour blind and is the test; don't add colour-blindness
  simulations. A P3 comparison has to be looked at in a browser on a P3 screen: a screenshot clips it to sRGB.
- Keep each colour at the most C its gamut allows for its L and h. Separate two that look alike with a small L step, the
  one whose C rises when it moves, rather than by spreading the whole palette's lightness.
- ASS output (`ass.ts`) is sRGB only.
