# Subtitle hold

## Why

More time to read. Wherever the screen would be empty between lines, a line can stay up (or come up early) for
reference, for viewers who want it.

## What

A toggle in the player's control row, **off by default**. On, each subtitle line is shown up to **1 s before** its
start and up to **3 s after** its end, only into time when no other line is on screen, so a line never overlaps another:
it abuts it.

Gap rule: between one line's end and the next one's start, a gap of `g` seconds gives the next line `min(1, g)` s of
advance first, and the line before holds for `min(3, g − advance)` s. So a gap under 1 s goes entirely to the advance;
a 2 s gap is 1 s advance + 1 s hold; a gap of 4 s or more is 1 s + 3 s. Before the first line, only the advance applies.

## Constraints

- Player only. The generation and planning routines (`plan.ts`, `pagination.ts`, `learnsubs/`) are not touched: no
  change to how lines are timed, paged or stacked, and the `.ass` download is unchanged.
- Display only. Back, forward and repeat step by the lines' own times, not the held ones.
- Per viewer: nothing goes over a watch-together session.

## Approaches

1. Extend the planned blocks' times in a post-pass before they reach the player's views and navigation.
2. Raise the planner's `lead_in`/`lead_out` padding (would re-page long lines and let lines overlap).
3. **Chosen:** apply the hold where the player draws the lines, leaving the planned blocks as they are. The user wants
   the logic inside the player only.

## Design

- A pure function in the player's code (`web/src/lib/render/hold.ts`) takes a layer's lines (start, end) and returns
  each one's shown range under the gap rule. Gaps are the empty stretches of the union of the layer's lines; only the
  lines ending where a gap starts hold, and only those starting where it ends advance. Unit tested.
- `Player.svelte` hands `Subtitles.svelte` blocks with their shown range when hold is on: the lower layer, the upper
  translation's layer when both are shown, playing or paused. Each layer is held by its own lines. Slots and margins
  stay as planned: nothing new shares the screen, so the stacking holds.
- Plain subtitle tracks (a film without a learnsub) are held the same way.
- During the added time the spoken words are at rest, as before a line's first word.
- The setting is kept in this browser (`localStorage` `player-hold`), as Tight display and Advanced view are.
- The button sits beside Tight display and Advanced view, `aria-pressed` showing its state, with a new icon. One new
  message, `watch.player.hold`: "Subtitle hold", as label and title; English only until a translation batch is asked for.

## Left to the builder

The icon's drawing; whether the hold function maps blocks or plain ranges, as long as the planned blocks the rest of
the player uses are unchanged.
