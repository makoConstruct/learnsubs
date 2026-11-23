# Theme colours

The colours in `default.json` are sRGB hex (`#RRGGBB`): `Subtitles.svelte` and `ass.ts` parse them as such and blend
them in sRGB. They are designed in OKLCH (L lightness 0–1, C chroma, h hue in degrees), which says how light and how
vivid a colour looks, and stored as the hex it gives.

## `pause_colors`

The study look (paused, or playing with Advanced view) draws each set of matching words in a colour: set `n`, numbered
by its first spoken word (`web/src/lib/render/sets.ts`), takes `pause_colors[n mod 8]`. A word in no set is in
`idle_color`, `#d0d0d0` (L 0.86, C 0). Over a black outline, in this order:

| Set | Colour   | Hex       | L     | C     | h   |
|-----|----------|-----------|-------|-------|-----|
| 0   | amber    | `#FDBB07` | 0.831 | 0.170 | 83  |
| 1   | sky      | `#70D3FF` | 0.823 | 0.112 | 229 |
| 2   | green    | `#09F43B` | 0.840 | 0.269 | 144 |
| 3   | pink     | `#FF9EC4` | 0.808 | 0.123 | 355 |
| 4   | lavender | `#AB8CFF` | 0.717 | 0.164 | 294 |
| 5   | coral    | `#FF8A5C` | 0.753 | 0.155 | 42  |
| 6   | yellow   | `#F8E809` | 0.915 | 0.193 | 105 |
| 7   | aqua     | `#09EAC0` | 0.836 | 0.159 | 173 |

How they were chosen (2026-11-23):

- **Most chroma for the lightness and hue.** Each colour is at the edge of sRGB for its L and h (99.5% of the most C
  there), so it is as vivid as it can be at that lightness. Five of the first palette's eight already were; green,
  yellow and aqua were raised, which also took green and aqua, the closest pair, apart.
- **The first palette's lightness.** Light colours (L 0.72–0.92) read over film inside the black outline and stay near
  the idle grey's brightness; the darkest is about 8:1 against the outline. Alternating light and dark sets (L 0.72 /
  0.90) separated sets more but was louder and dimmer than the owner wanted.
- **A small lightness step where two looked alike.** Lavender went from L 0.77 to 0.72, away from sky, and amber from
  0.86 to 0.83, away from yellow. Both were lowered rather than their neighbours raised: below these hues' most vivid
  lightness a lower L allows more C, so both also got more vivid, where lightening sky would have paled it.
- **Close hues apart in the order.** Amber and yellow are sets 0 and 6, green and aqua 2 and 7: most lines have fewer
  sets than that, so they rarely meet.

## Changing a colour

- Judge by eye: render the real `Subtitles.svelte` over film frames at a real player's size, the old and new side by
  side, and let the owner choose. The owner is partially colour blind and is the test; don't add colour-blindness
  simulations.
- Keep each colour at the most C sRGB allows for its L and h. Separate two that look alike with a small L step, the
  one whose C rises when it moves, rather than by spreading the whole palette's lightness.
- Wide-gamut colours (Display P3, CSS `oklch()`) aren't supported: the theme is hex, and ASS output is sRGB.
