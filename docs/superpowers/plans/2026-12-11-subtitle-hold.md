# Subtitle Hold Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A player toggle, off by default, that shows each subtitle line up to 1 s early and up to 3 s late into empty
screen time, the advance taking a short gap first.

**Architecture:** A pure function (`web/src/lib/render/hold.ts`) maps a layer's display ranges to held ranges.
`Player.svelte` applies it only to what it hands the renderer (`Subtitles.svelte` blocks, the plain cues it draws);
planning, paging, navigation frames and the `.ass` download keep the planned times.

**Tech Stack:** Svelte 5, TypeScript, vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-subtitle-hold-design.md`

## Global Constraints

- No change to `plan.ts`, `pagination.ts`, `study-view.ts` or `learnsubs/`.
- Advance at most **1 s**, hold at most **3 s**; gap `g`: advance `min(1, g)`, hold `min(3, g − advance)`.
- Off by default; kept in `localStorage` key `player-hold` (`'1'`/`'0'`), as `player-advanced` is.
- One new message only: `watch.player.hold` = `Subtitle hold`, in `messages/en/watch.json`; no other catalogue touched.
- Back, forward and repeat use the planned ranges (`frames`).

## Review Focus

1. Lines that overlap (two speakers): a line ending while another is still shown gets no hold — gaps are the empty
   stretches of the layer's union.
2. Unsorted input (plain cues as the file lists them): output is in input order and the gaps are still right.
3. A gap under 1 s: all advance, no hold; a gap of 0 (pages that abut): nothing changes.
4. The first line: advance is clamped at 0 s (no negative start).
5. Repeat pressed during a hold: the line on screen is repeated over its own planned range (not disabled because no
   planned frame covers the time).

---

### Task 1: The hold function

**Files:**
- Create: `web/src/lib/render/hold.ts`
- Test: `web/src/lib/render/hold.spec.ts`

**Interfaces:**
- Produces: `export const HOLD_BEFORE = 1, HOLD_AFTER = 3;` and
  `export function held(ranges: readonly { start: number; end: number }[], before = HOLD_BEFORE, after = HOLD_AFTER): { start: number; end: number }[]`
  — same length and order as `ranges`; units are whatever the input's are (plain cues pass ms with `before * 1000`).

- [ ] **Step 1: Commit the spec and plan** (`git add docs/superpowers && git commit -m "Subtitle hold: design and plan"`)
- [ ] **Step 2: Write the failing tests** in `hold.spec.ts`, each `expect(held(input)).toEqual(output)`:
  - `[{0.5,2},{10,12}]` → `[{0,5},{9,15}]` (first advance clamped to 0; 8 s gap: 3 s hold, 1 s advance; last holds 3 s)
  - gap 2 s: `[{2,3},{5,6}]` → `[{1,4},{4,9}]` (advance 1, hold 1)
  - gap 0.6 s: `[{2,3},{3.6,5}]` → `[{1,3},{3,8}]` (all advance, no hold)
  - abutting: `[{2,3},{3,4}]` → `[{1,3},{3,7}]`
  - overlap: `[{2,6},{3,4}]` → `[{1,9},{3,4}]` (the inner line ends while the other shows: no hold, no advance)
  - two ending together: `[{2,5},{3,5},{9,10}]` → `[{1,8},{3,8},{8,13}]`
  - unsorted: `[{10,12},{0.5,2}]` → `[{9,15},{0,5}]`
  - custom units: `held([{2000,3000}], 1000, 3000)` → `[{1000,6000}]`
  - empty: `held([])` → `[]`
- [ ] **Step 3: Run** `npx vitest run src/lib/render/hold.spec.ts` — FAIL (module not found).
- [ ] **Step 4: Implement `held`.** Sort indices by start; sweep keeping the union's running end. At each gap between the
  running end `e` and the next start `s`, advance = `min(before, s − e)`, hold = `min(after, s − e − advance)`; the lines
  whose end equals `e` get `end + hold`, those whose start equals `s` get `start − advance`. Before the first line the
  gap runs from 0; after the last, hold is `after`.
- [ ] **Step 5: Run** the spec — PASS; `npm run check` — 0 errors.
- [ ] **Step 6: Commit** `hold.ts`, `hold.spec.ts`.

### Task 2: The toggle in the player

**Files:**
- Modify: `web/src/lib/render/Player.svelte` (state near `advanced` ~:203; blocks ~:209-223; plain cues ~:582;
  buttons ~:653-659)
- Modify: `web/src/lib/render/PlayerIcon.svelte` (add `hold` to the name union and `paths`)
- Modify: `web/src/lib/i18n/messages/en/watch.json` (add `"watch.player.hold": "Subtitle hold"` after
  `watch.player.advanced`)

**Interfaces:**
- Consumes: `held`, `HOLD_BEFORE`, `HOLD_AFTER` from Task 1.

- [ ] **Step 1: State.** `let hold = $state(...)` read from `localStorage` `player-hold` (`'1'` → true, default false) and
  saved by an `$effect`, copying `advanced`'s two lines.
- [ ] **Step 2: Held blocks for drawing only.** A helper in Player:
  `const holding = (bs: Block[]) => hold ? held(bs.map((b) => ({ start: b.t0, end: b.t1 }))).map((r, k) => ({ ...bs[k], t0: r.start, t1: r.end })) : bs;`
  pass `holding(shownBlocks)` and `holding(topBlocks)` to the two `<Subtitles>`; `blocks`, `frames`, `saveSubs` unchanged.
- [ ] **Step 3: Plain cues.** Derive `heldCues` = the track's cues with `held(cues, HOLD_BEFORE * 1000, HOLD_AFTER * 1000)`
  ranges when `hold`, and filter `heldCues` instead of `subtitleTrack.cues` in the `.plain-subtitles` line.
- [ ] **Step 4: Repeat during a hold.** `selected` falls back, when `hold` and `currentCue(frames, time)` is null, to the
  frame whose held range (`held(frames)`, index-aligned) covers `time`, latest start winning — so `repeatRange` is that
  line's own planned range.
- [ ] **Step 5: Button** after the Advanced view button, same markup: `aria-label`/`title` `t('watch.player.hold')`,
  `aria-pressed={hold}`, `onclick={() => (hold = !hold)}`, `<PlayerIcon name="hold" />`. Icon path (a line with a
  trailing extent): `'M3 8h11M3 12h11M17 8v8M17 12h4M21 9v6'` or similar, at the other icons' 24-unit scale.
- [ ] **Step 6: Verify.** `npm run check` 0 errors; `npm test` passes;
  `node --import tsx scripts/check-catalogue.ts <any code>` reports 0 problems (the new message counts as behind).
  Screenshot the player with hold on, paused in a gap just after a line (the line still shown) and the button pressed.
- [ ] **Step 7: Commit** the three files.
