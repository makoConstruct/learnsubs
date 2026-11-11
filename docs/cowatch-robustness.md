# Cowatch mesh: robustness research

What was measured and tried in 2026-11 on the mesh's start speed and its behaviour under disturbance, how to repeat it, and
what is still open. The code is at `86cb611`. Numbers are from 8 peers (or 4 where said) on one Mac through
`web/scripts/cowatch-proxy`, a 640 MiB film at 6 Mbit/s with 2 MiB of meta, rtt 40 ms and a 100 ms queue unless given.

## Running it

In `web/`, with `C="node --import tsx scripts/cowatch-chaos.ts"` (written out in full in a shell that doesn't split it, as
zsh doesn't):

```bash
$C run <dir> <label> <seed> storm seekthin e50     # each in turn, to <dir>/<label>.<scenario>.<seed>.json and .log
$C compare <dir> <label> <label>                   # each case, run by run, label under label
$C card <dir>/<run>.json                           # one run on one line
$C run <dir> <label> 1 seekthin --frames           # every frame and ask too (about 1 GB), then:
$C waits <run>.json <run>.frames.json 60.5         # where each block's wait goes after a seek; the time is in the run's log
```

- **Scenarios:** `e50 f100 c20 tight asym loss` are the conventional cases: 8x50, 4x100, 8x20, 10 up 20 down, 8 up 50 down,
  and 8x20 with 1 % loss. `arrive arrivethin swing churn mixed thinsource seek lossyfar startswing blackout srcblip mass
  seekthin storm` are described in `cowatch-chaos.ts`. `args <scenario> [seed]` prints what a scenario gives the bench. Only
  `swing`, `startswing` and `storm` differ by seed; the rest repeat.
- **Comparing two builds:** a `git worktree` of the other commit, its `web/node_modules` linked, `.env.local` copied, and its
  `scripts/cowatch-bench.ts` replaced by this one's. Run them turn about.
- **A temporary switch:** `BENCH_OPT=name` in the environment is `window.benchOpt` in the pages. Read it where the behaviour
  changes, compare, and take it out again.
- **Bench options:** the head of `cowatch-bench.ts`. `--arrive`, `--swing` and `--seek` are the disturbances. The player in it
  is a simulated video that the session's own `Follower` (`src/lib/cowatch/follower.ts`) makes follow the room, so it
  joins, catches up and restarts as a viewer's page does. Since 2026-11-11: runs before then had the bench's own copy of
  the join, with no catching up, so their stalled seconds and lag don't compare with later runs'.
- **What interrupted a viewer** (2026-11-11; `cowatch-bench-lib.ts` `interruptions`, kept by the bench's player): from
  when its video first plays, each second the room plays is in one place: **watching** (its video moved), **stalled**
  (it should have played and had no data), **catching up** (paused while it came in again, having fallen 3 s behind or
  stuck with its data there) or **seeking** (paused while it came in after the room's seek or its own arrival, which is
  nobody's interruption; the `sync` times). A stall ends in one of two ways: the video goes on, that much behind, or at
  3 s behind it catches up and the film in between is never shown.
  - **Interrupted seconds** = stalled + catching up: the time the film played for the room and not for a viewer. `card`
    gives all viewers' together and the worst one's.
  - **In step** = watching / (watching + interrupted), over all viewers and for the worst one. It reads alike over
    runs of different lengths.
  - **Skipped film:** the seconds jumped over at a catch-up, from where the video had stopped to where the room was as
    it came in. Beside interrupted, not on top of it: mostly the same seconds, the ones never shown and not shown late.
  - A run from before this has its stalled seconds as its interruption (its viewers never caught up) and no share.
    `frozen`, the once-a-second count of viewers joining or stalled, is gone: the four places replace it.
  - The follower says why it comes in (`follower.ts` `JoinReason`), which is how a catch-up is told from a seek.
  - **Restarts:** a video that stops with its data here (a decoder gone wrong; `--stick` in the bench) is 3 s behind a
    playing room before the stall's own 4 s wait is over, so since viewers catch up the stuck report never fired at the
    room's speed. The follower now tells the two apart as it falls behind: still for 2 s with the film's next seconds
    here is stuck (reported, a restart), otherwise it is behind (a catch-up).
  - A catch-up the room's seek cuts short has its skipped film counted up to the seek, and its wait from there is
    seeking. One still going when the run ends has what it has skipped so far.
- **Scenarios that exercise each of these** (`cowatch-chaos.ts`): `stick` (restarts, nothing wrong on the links),
  `longout` (a viewer on a link enough for the film but not much more, 10 Mbit/s for 6, loses its path for longer than
  it holds: a long catch-up; until 2026-11-12 its link was 7 Mbit/s, which brought less than the film, below),
  `outseek` (the room seeks while it is still catching up), `fastout` (a fast link dark for a minute and a half just
  after a seek: how soon it is back in once the link is), and the older `seek` and `arrive` (seeking and sync times,
  no interruption). A viewer on a fast link holds a minute or more ahead within half a minute of starting, so `blackout`
  barely interrupts anyone: to see a catch-up the viewer has to be on a thin link.
- **How the ledger was checked** (2026-11-11, one run of each of those five): for every viewer, the four places add up
  to the seconds from its first play to the end (within the samples' second); seeking equals the sum of its sync times;
  and, in a run without a room seek, the film it advanced is watching + skipped and its final lag is stalled +
  catching up - skipped (skipped = stalled + catching up for one still catching up at the end). All held.
- **What those runs showed about the app, and what was done** (one seed each: leads, not measurements):
  - **A dead path was taken for a slow one** (fixed 2026-11-11, `aim.ts`). Each aim missed during an outage doubled how
    far ahead the next was, to 60 s, though nothing at all was arriving; when the link came back the video could play
    where it aimed within seconds and then waited for the room to get there. A join now keeps the lead it had before
    aims began to be missed on a dead path (nothing received for 8 s: `Swarm.received` standing still; a few seconds
    of nothing is a busy room, as when everyone seeks at once), and aims close to the room again, at twice that lead,
    as soon as something arrives. `fastout` (a fast link, dark for 85 s after a seek), without and with it: in 27 s
    after the link returned, and 8 s and 6 s (two runs). `longout` (a 7 Mbit/s link under a 6 Mbit/s film): not in 65 s
    after, and 19 s. `seek` and `arrive` sync as before (seek: 2.0-5.5 s with it, 2.5-7.0 s without, one run each).
  - **What was asked for at positions since left kept the top priority** (fixed 2026-11-11, `swarm.ts` `urgency`,
    `relax`). Every read a join's aim made was extra critical and stayed so, and a join in the dark takes many aims: when
    the path returned, 34 to 56 pieces were extra critical on the thin link (12 or 13 on a fast one) and the one the
    video waited on shared the link with them. The swarm now counts the reads waiting on each piece (`Swarm.read`'s
    `given` signal: the stream aborts it when the video cancels its request, the bench's player at a seek), and a piece
    that is extra critical with no read waiting, not at the playhead of a playing video, not the Cues, and not asked for
    by any neighbour goes back to the priority its place gives it; its blocks of which nothing has come are dropped
    where they were asked, unless its place still makes it critical. After the link's return one piece is extra
    critical while it comes in, sometimes two (nine runs). Two things learnt on the way:
    - While a video buffers to start, pieces behind the playhead are no longer raised by position (they were, within the
      start window's length): the video starts at the playhead and waits only on what it reads, and the last aims' pieces
      sat just there.
    - A piece is never let down while a neighbour has asked this peer for a block of it. The first version let down
      pieces a neighbour's video waited on (viewers pass the first pieces on to each other after a seek), and stopped
      fetches neighbours' start windows counted on.
  - **Pairs that failed during an outage weren't dialled for two minutes** (fixed 2026-11-11, `overlay.ts` `back`). A
    viewer whose path dies dials its neighbours again before it knows it is cut off, and they it; each failure marks
    the pair, on both sides and by gossip, as one that can't connect, and further neighbours were held back until the
    marks ran out (one `fastout` run: one neighbour for 40 s, 0.3 Mbit/s for the first 15 s). A peer whose entry comes
    again after 15 s with none (three exchanges: its path was out, or this peer's) has the marks of its pairs dropped,
    and a mark from before that isn't taken back from a neighbour that still has it. In the five `fastout` runs since,
    the viewer had three neighbours 1 to 2 s after its link's return and was in 4 to 10 s after it (8 s and 7 s
    before, so no sooner; one of the five stalled 2 s as it came in). The single neighbour hasn't come again, which
    five runs don't prove of something seen once in two: the unit tests are what show the marks go.
  - **A room seek is as quick with pieces let down as without** (`seek` cut to 62 s, four runs each in turn, `BENCH_OPT=norelax`
    for without): first syncs over 4 s in 9 of 27 viewers with, 8 of 27 without; in both, two runs where nearly all
    came in at the first aim (about 2 s) and two where half missed it (5 to 10 s). The viewers of a run make or miss
    the first aim together (the source's first second is shared by all of them), so single runs of a seek say little:
    the same code gave 0 of 7 and 7 of 7.
  - **Bench switches for these** (`BENCH_OPT`): `nogiven` (the player's reads can't be given up), `norelax` (no piece
    is let down), `noreceived` (the join can't tell a dead path).
  - **A browser test that fails now and then on either code**: `cowatch.spec.ts` "a room seek while the last piece of a
    film in a MOV with its moov last is on its way". The first piece the guest's video reads as it joins sometimes takes
    1 to 2 s (3 of 8 runs before these fixes, as often after, and nothing is let down before it); when that runs past
    the room's seek, a second later, the player opens its next request after the seek and the test counts a scan.
    2 of 19 runs failed with the fixes, 1 of 18 without. What holds that piece isn't known.
  - **A link that brings less than the film can't be brought back in step by priorities, and was the wrong test.**
    `longout` and `outseek` gave the viewer 7 Mbit/s under a 6 Mbit/s film (10 Mbit/s since 2026-11-12, the suite below); after the outage it receives 5.5 to 5.8 Mbit/s, of
    which 1 to 2 MB in every 20 s comes twice (hedges and reroutes of blocks whose lanes look stalled because the
    downlink is full, `hedge:start` in `dupBy`), and the start window's 21 pieces come side by side with the one the
    video waits on. It comes in 12 to 59 s after the link's return (20 to 53 s before), mostly with a second or two
    in hand to stall again, with or without these fixes. What would help is on the receiving side: not hedging when its own downlink is what is
    full, and asking for less beside the piece the video waits on. Both are their own piece of work.
- **Seeks and an outage where links are short but enough** (2026-11-12). Four scenarios, each with seeks at 50 s and
  90 s (`longout` an outage instead), a source and 7 viewers, a 6 Mbit/s film:
  `tightseek` (everyone 10 Mbit/s up, 20 down: after a seek only the source has what is played, 1.67 times the film),
  `lossyseek` (the source and four viewers on wifi, 0.5 % loss; three on LTE, 1 %, 10 Mbit/s up),
  `slowseek` (one viewer on 10 Mbit/s down, the rest clean), `longout` (that viewer and another dark 60 to 125 s).
  Three codes in turn: **old** (9bcaf89, before the fixes above, as a `git worktree` with this bench; 4 runs),
  **fixes** (c77d897; 3 runs), **now** (with the two changes below; 3 runs). Out of step is the viewer-seconds stalled,
  catching up or coming in after a seek, over all viewers; a sync over 4 s is slow. Most runs are marked invalid by a
  page's event-loop lag of 51 to 62 ms against the 50 ms rule: the figures are in seconds and stand.
  Run as `$C run <dir> <label> <seed> tightseek lossyseek slowseek longout` in each checkout in turn (about 2.6 min a
  seek scenario, 3.7 for `longout`; the seed only names the run, these plans have nothing random); read with the
  local `work/metrics/suite.py` (per run: each viewer's `player.syncs`, `stalled`, `catching`, `seeking` at the end).

  | | old | fixes | now |
  |---|---|---|---|
  | `slowseek`, the slow viewer's sync at a seek, mean | 22.5 s | 15.9 s | 12.4 s |
  | `slowseek`, the slow viewer out of step a run | 38-59 s (mean 50) | 42-49 (46) | 27-36 (31) |
  | `slowseek`, the room out of step a run | 78-98 (86) | 83-91 (86) | 58-78 (65) |
  | `slowseek`, the other six: slow syncs | 11 of 48 | 11 of 36 | 3 of 36 |
  | `longout`, in step after its link's return | 15-40 s | 20-24 s | 17-26 s |
  | `longout`, out of step again after that | 2-25 s | 1-21 s | 0, 0, 0 s |
  | `tightseek`, slow syncs; never in before the end | all; 12 of 56 | all; 4 of 42 | all; 3 of 42 |
  | `tightseek`, median sync | 20.0 s | 17.0 s | 16.1 s |
  | `tightseek`, out of step a run | 397-470 (432) | 402-444 (416) | 379-436 (409) |
  | `lossyseek`, slow syncs; never in | all; 17 of 56 | all; 7 of 42 | all; 5 of 42 |
  | `lossyseek`, median sync | 23.1 s | 15.6 s | 16.8 s |
  | `lossyseek`, out of step a run | 444-474 (456) | 420-440 (432) | 388-439 (419) |

  Starts are as they were (29, 47, 37 and 28 s in the four, either code).
  - **One slow viewer in a room that is otherwise well off is helped**, and so is its return from an outage: it is out
    of step two fifths less, and once in after an outage it stays in. It is still far from what its link allows: 8 of
    its 10 Mbit/s arrive, a second of film takes it three quarters of a second, and it needs 9 to 15 s at a seek.
  - **A tight or lossy room is not helped where it counts.** Every sync is still over 4 s, and the time out of step is
    5 to 8 % lower, inside the spread of the runs. Fewer viewers never come in and the median sync is shorter, but they
    stall more once in: the same total. This is the supply after a seek that the eight attempts below didn't move
    (`tightseek`: for 5 s after a seek no viewer has its first piece, the source sending 7 to 9 Mbit/s of a 22-piece
    start window to seven viewers side by side). Not tried again here.
  - **Two changes made for the slow viewer** (`picker.ts` `order`, `swarm.ts` `pump`), from its seconds after a seek:
    - While it buffers to start, the pieces another viewer already has whole come first, in film order. They were in
      the viewer's own random order, which is for sharing out what nobody has yet: in a room that held the window, the
      link filled with pieces far from where the video waited (24 pieces whole in 24 s, 3 of them in a row from it).
    - What was asked before it began to buffer to start, of film now held back until the window is whole, is dropped
      where nothing of it has come (`shed`), unless a neighbour has asked this peer for the piece. The rule that
      nothing past the window is asked meanwhile covered new asks only; the old ones took a third or more of the link.
  - **What still holds the slow viewer back** (one run read second by second): blocks from before the seek of which a
    frame had come go on to their end (they can't be asked for in part, so dropping them would waste what came); the
    piece the video waits on shares the link with the next pieces of the window, each neighbour sending what it was
    asked; and an aim that is missed moves 5 to 10 s on, past what was fetched for the last one. On a fast link none
    of this takes a second.
  - **Browser tests** (joins and seeks in each container, 22 tests): one or two fail in each run of the set on either
    code, a different one each time ("pieces read short of 100 s" in a fragmented MP4 or a MOV), and pass alone. "A
    guest gets the whole film while nobody plays it" failed in 2 of 5 runs of the set with these changes and in none of
    3 without, and passed alone 4 times of 4: not settled.
- **Control over room links in an outage** (bench, 2026-11-11): a publish by a peer whose path the bench has cut, or to
  one, is no longer expected to arrive (`ControlPublish.dark`): no room link can carry it, and counting those failed
  the check in every outage scenario. A peer whose path is back is expected to apply what comes from then on.
- **A run with an outage is still marked invalid** for timing: a page whose path is cut has about twice the others'
  event-loop lag (p99 100-110 ms against 30-50; its dialling again and again is the likely cause, not confirmed), and the rule (50 ms) is there for the
  control latency, which is in the same range. Its interruption figures are in seconds and stand.
- **Room links** (the room mesh, 2026-11): bench pages open them beside the swarm, and every 2 s while the room plays one peer
  in turn publishes a `playback` over them. `card` gives the worst peer's p95 from publish to applied and its n (`control
  p95`, `!` a FAIL: past 500 ms, `START_DELAY` and 250 ms of margin, or missing data; the bench has no Convex, so this is an
  absolute limit, not a comparison).
  `$C run <dir> rooms <seed> tight asym loss -- --seconds 180` for seeds 1-3, judged by `$C pool <dir> rooms` (each peer's
  samples pooled over the seeds; it fails on missing data too), is the budgeted check. `-- --chat g:300` after a run's scenarios
  times a newcomer's sync of 300 chat messages (`--chat`, the head of `cowatch-bench.ts`). A session's Convex calls are
  counted by `web/e2e/cowatch-calls.spec.ts` (its head). Timings for each: the local `docs/local-debugging/cowatch-bench.md`.

### Reading the results

- **Repeat everything.** One run of the same code varies by a third: main at 8x50 gave 14.3-23.5 s, a dark source stalled 35 s
  in one run of three and not at all in the others. A 16.3 s to 0 gain from single runs vanished when repeated. Three runs a
  case at least, turn about.
- A `*` after a start is an invalid run (the machine was loaded). A run takes 1.5-3 minutes.
- **Least buffer** only compares over the same playing time: a slow start leaves too little of a short run for it to fall.
- **Frozen** is viewer-seconds with the picture not moving, joining or stalled. It is the fairest single figure for seeks: sync
  time and stalled time trade against each other.

## What shipped

Against the main before it (`f8bc6d5`), same bench, turn about, 2-3 runs each:

| Case | Start before, s | Start after, s | Least buffer before, s | After, s |
|---|---|---|---|---|
| 8x50 | 14.3, 16.2, 14.9 | 16.4, 14.6, 14.8 | 10, 10, 9 | 27, 26, 29 |
| 4x100 | 6.6, 7.7, 7.0 | 5.6, 6.1, 6.4 | 40, 26, 39 | 24, 50, 29 |
| 8x20 | 32.9, 35.4 | 32.0, 28.9 | 7, 9 | 24, 25 |
| 8x20, 1 % loss | 30.1, 30.0 | 29.8, 33.0 | 8, 8 | 24, 21 |
| Tight | 48.6, 51.0 | 52.1, 49.4 | 6, 4 | 7, 8 |
| Asymmetric | 61.9, 60.2 | 61.4, 61.3 | 5, 11 | 14, 13 |

Under disturbance: with the source dark for 20 s, stalled 0, 35.4, 0 s became 0, 0, 0, and least buffer 17, 0, 23 s became 28, 27,
28 s. With its uplink collapsing, least buffer 6, 6, 10 s became 23, 15, 30 s. Churn: 8, 10, 7 s became 26, 10, 25 s. No change:
blackouts of 12-40 s (no stalls either way) and clean seeks. Mixed links start about 2 s later at the median (six runs each, 37.7-43.4
s against 38.8-43.7 s, no commit to blame). Arrivals on clean links sync in 2.1 s, which is the first lead.

Three changes did this:

1. **A block holds back what is less wanted only while it goes well**, for twice what its share of the uplink's best would take.
   Held for as long as it took, one block crawling at 1 Mbit/s on a lossy association idled the uplink.
2. **The further hold after an extra critical frame is gone.** It silenced the source for about 800 ms with asks waiting.
3. **A soon ask no longer waits for ever on a peer that is only fetching.** All seven viewers could hold a piece but for one
   block only the source had, each asking another (0 frames, reask after reask), until it came within the critical window: that
   was the buffer's sawtooth, and the block was lost if the source went.

## Room links, measured

At `df9fd2c` (branch `cowatch/room-mesh`), 2026-11-03, on the one Mac (10 cores, so the bench's load limit is 8.0). macOS kept
it busy (`photolibraryd` at about a core, Spotlight): 1-minute load 2.7-5.0 at the start of each run and 2.6-7.2 during the
valid ones. One control run (loss, seed 1) was INVALID (load 8.7) and rerun; it is left out below.

**Control over room links:** 8 peers, 180 s runs (not the scenarios' 90, for about 55 samples a peer a run), three seeds a case,
one `playback` every 2 s while playing, each peer's p95 from publish to applied pooled over the seeds against 500 ms. No
playback was missed.

| Case | Worst peer's p95, ms (n) | The other peers, ms | Each run's worst, ms | Load during, 1 min | Verdict |
|---|---|---|---|---|---|
| Tight | 205 (d, 171) | 180-203 | 214, 218, 251 | 2.6-6.0 | pass |
| Asymmetric | 207 (b, 155) | 171-205 | 229, 192, 231 | 3.7-5.7 | pass |
| 8x20, 1 % loss | 72 (a, 196) | 61-70 | 60, 70, 77 | 4.2-7.2 | pass |

Start, against the runs in "What shipped": tight 50.2, 51.0, 50.8 s (52.1, 49.4), asymmetric 60.3, 62.3, 60.1 s (61.4, 61.3),
loss 30.0, 30.3, 29.0 s (29.8, 33.0). All within what was seen before: room links don't slow the start. Least buffer over the
first 90 s, the length of those runs: tight 7, 6, 6 s (7, 8), asymmetric 9, 6, 4 s (14, 13), loss 12, 16, 7 s (24, 21). Lower on
asymmetric and loss, but against two runs each and under load, so not told apart from noise. Past 90 s, where those runs didn't
go: every asymmetric run stalled from 124-132 s on (184-193 viewer-seconds, lag up to 27 s), tight two of three (45 and 88
viewer-seconds, from 130-140 s), loss none.

**The same 180 s without room links:** main at `314e2ef` (its own bench and chaos scripts), the same scenarios and seeds,
2026-11-03, load 3.1-7.7 over the valid runs (tight seed 1 was INVALID once, load 15.3, and rerun). The stalls past 90 s
happen there too: asymmetric 3 of 3 (158, 211 and 146 viewer-seconds frozen, from 130, 106 and 138 s, against the
branch's 187, 182 and 184 from 128, 132 and 124 s), tight 1 of 3 (104 from 143 s, against the branch's 48 and 88 from
140 and 130 s). Room links aren't measurably worse. Starts match (tight 52.8, 51.4, 51.7 s; asymmetric 63.2, 59.9,
60.7 s). Least buffer over the first 90 s, main against the branch: tight 8, 11, 7 s against 7, 6, 6; asymmetric 9, 4,
9 s against 9, 6, 4. Lower with room links on every tight seed (by 1-5 s) and on one asymmetric seed (by 5 s; one the
same, one 2 s higher): a hint, not a difference these runs can show.

**A newcomer's chat sync:** 7 peers hold 300 messages (112 KiB of text, every fifth 500 CJK characters), then the eighth opens
its room links, before the film starts. From its first room link to holding all 300, and the app-level frames it received over
room links by then (every record kind, from every neighbour that sent them, so repeats included; no SCTP, DTLS, UDP or IP
overhead, and no signalling, which goes through the bench):

- Clean links: 0.03 s and 139 KiB, 0.04 s and 141 KiB. Both runs INVALID: page lag p99 75 and 108 ms in the first, load 9.3 in
  the second, as eight Chromes started in a 7 s run.
- Tight: 0.66 s and 237 KiB. VALID, load 4.1-5.1.

**Convex calls of one session:** 8 people in real Chrome against the local backend (`cowatch-calls.spec.ts`), 10 minutes, all
joined and play pressed at 15 s; load 4.9 at the start, 3.1 at the end. The session made 438 calls, 432 of them while people
joined: `signals` results 178, `signal` 91, `ack` 79, `clock` 60, `entries:byFile` results 8, `exists` results 7, `join` 7,
`create` 1, `attest` 1. After that only `door`, 6 in 9.7 minutes: the 3 door holders' refresh every 5-5.5 minutes. Projected to
2 hours: about 506 (the joins, and `door` about 74), against the design's 240 (about 20 per joiner; here about 54 per person)
and 3,840 for heartbeats alone before. The watch page's own calls, apart: `compatibility:status` 8.

The backend's log gives more executions than the clients send (`signal` 118 against 91): its completions include optimistic
concurrency attempts that are retried. Of the 118, 91 succeeded (91 request ids, as many as were sent) and 27 conflicted on
`cowatchSignals` and ran again (`willRetry`), with `ack`'s deletes (12) or another `signal`'s insert (15). The earlier smoke's 21
against 16 fits the same.

**Joining with fewer calls,** at `042b3df`, the same harness, 2026-11-03, load 3.2-3.9: a dial through Convex sends one
offer and one answer, each with its ICE candidates in its SDP, and no `ice` signals; signals aren't acknowledged (Convex kept
each until its sender's next to the same peer after a minute; since, each is deleted a minute after it came, below); `signal` reads only its own pair's rows; the clock is
sampled twice, and a first-time joiner no longer samples it before giving a name too. 126 calls in 10 minutes, 120 of them
while people joined (15 a person, against 54): `signals` results 44, `signal` 36, `clock` 16, `entries:byFile` results 8,
`exists` results 7, `join` 7, `door` 6, `create` 1, `attest` 1. Projected to 2 hours: about 194, against 506. The backend ran
`signal` 36 times, no retries; `signals` 50, the 6 more matching the 6 door refreshes, which patch the refresher's row and so
run its query again without changing the result.

Joining isn't slower to the first room link from the Join click: 250-257 ms (medians, two 1-minute runs and this one)
against 248 (two 1-minute runs at `de03923`), where the clock samples saved count. From the `join` call it is 199-208 against
193-200 ms (four runs before): each whole description waited for its srflx, then 10 ms with no new candidate (on this Mac the
srflx came 2-8 ms after the description was made, while gathering ended only at 120-200 ms, the slower STUN server answering
with nothing new); with room links left trickling the first opened at a median 187 ms. Against the cloud each saved clock
sample is a round trip to Convex, and a trickled candidate there waited out a 100 ms batch before its own Convex call. The
first film link came 30-40 ms later than before (medians 335-347 against 290-316 ms), though every film link here trickled
over room links as before (36 of 36 checked, and the same with room links trickling): not traced.

**Signals that expire,** in the commit after `4c72739`, the same harness, load 3.4-3.5: each signal is now deleted a minute after it
came by a scheduled `expireSignal` (before, rows waited for their sender's next signal to the same peer, so a peer many dial,
a door holder, kept every offer and past 200 stopped seeing new ones), and a whole description waits for an IPv4 srflx (with
relays, a relay's address, 5 s at most). 160 calls in 10 minutes: the 120 while people joined as before, and after them 34
more `signals` results (78 in all), one as each expiry changes its recipient's inbox, and the 6 `door`. The backend ran
`expireSignal` 48 times, 36 of them this session's (the rest most likely from two e2e tests run just before), and `signal` 36,
no retries. The harness projects 610 per 2 hours, counting the expiries after the joins as a steady rate; they come only a
minute after each join, so 2 hours is about 228 seen by the clients (120 + 34 + about 74 `door`), about 264 with the
scheduled expiries. First room link from the `join` call 206 ms, from the Join click 261, first film link 346 (medians).

## What is established

**The transport.** Bare channels flat out, no swarm (`--raw --pcs n`):

| Link | Queue | Associations | Mbit/s in all |
|---|---|---|---|
| 100 Mbit/s, rtt 60 | 100 ms | 1 | 0.3, 0.3, 0.4 |
| 100 Mbit/s, rtt 60 | 100 ms | 4 | 32 |
| 100 Mbit/s, rtt 60 | 500 ms | 1 | 92.6 |
| 50 Mbit/s | 100 ms | 1 | 7.2 |
| 20 Mbit/s | 100 ms | 1 | 17.2 |
| 100 Mbit/s, rtt 60, 0.5 % loss | 100 ms | 1, 4, 8 | 5.2, 16.6, 35 |

One association collapses once its window outgrows the queue, worse the faster the link, and stays there for over 20 s. Under
loss each carries about 4-5 Mbit/s, about 1 at rtt 120 and 1 % loss, and they add up.

**The swarm doesn't show that collapse.** Start barely changes with queue depth: 8x50 14.9 s at 30 ms, about 15 at 100, 15.6 at 300,
17.5 at 1000 (no drops, and slower); 4x100 about 6 s throughout. Removing loss doesn't speed it up, so pacing to stop overflow has
no case on this evidence, whatever known-rate pacing gained before.

**Start is 2-3 times the fluid bound at every speed,** and viewers use 30-40 % of their uplink. Not because of any one of: the
spread of a block's frames, the in-flight cap (1 and 2 MiB alike), the rate estimate (a known rate barely helps at 8x20), or loss. A
viewer holds about 3 asks at peers with up to 60 blocks available there, at about 1.3 s ask to whole. Cause open.

**After a thin seek a top-priority block waits 2.8 s:** 1.5 s until the viewer that brings it has it, 0.6 s queued there, 0.7 s in
transfer (about 3 Mbit/s, one lossy association). Over half are asked more than once. The source spends about two thirds of its
upload on repeats of what all viewers want next. Viewers' lanes mostly wait (60-70 of about 98): they lack what is asked of them.
Everyone wants the same next pieces at once.

**Frozen time on thin seeks barely moves:** 217-274 viewer-seconds now, 210-345 under every rule below. The scenario has 3 seeks, so
10-14 s a viewer a seek. Sync times cluster at about 2, 14.5 and 31-33 s, the doubling lead (2+4+8, then 16).

## What didn't work

Each was compared with `cowatch/robust` over seekthin, storm, seek and usually 8x50, 3 runs each, and taken out.

| Tried | Result |
|---|---|
| 8 or 12 blocks at once on every uplink | Lossy links gain (52.7 to 42.6 s), 8x50 loses (21.2, 24.9 s at 12), tight loses at 8 |
| 8 at the source alone | 8x50 22.7, 17.8, 19.7 s: the source sends more and viewers less, one nearly none |
| 8 extra critical at the source | Source 16 to 20 Mbit/s after a seek, frozen no less; clean seek stalls more |
| Asks parked at a fetching peer not counted in its room | Thin seek stalled 100.8 s against 44.8 |
| Nearest first among soon blocks at the source | No clear gain; the cause was the circle above |
| First copies ahead of repeats (repeats back after 1 s) | Slowest sync better, stalled worse: 58, 58, 34 s against 37, 22, 56 |
| The critical window in each viewer's own order while playing | No effect |
| Turns at the source by the block, 1.5-3 s patience | No effect: source asks fell only from 648 to 474. A simple simulator had said 5 s against 15.5 s |
| Keep the aim, come in behind the room, jump when it has it | Time to picture halves (storm 31 to 11 s), but up to 35 s behind and stalls double |
| ... bounded to 8 s past the aim and 15 s behind | Loses the storm gain, keeps the costs |
| The next lead from what the last aim fetched, not doubling | Thin seek median 9, 5.5, 4.3 s against 12, 11, 6.3, stalled 58, 104, 94 s against 37, 22, 56 |
| Catching up by itself at 10 s behind | Rarely fires: lag is 1-3 s on average while playing |
| 4 KiB frames, a measured uplink, packet trains, spreading (the research stack) | Modest on clean links (8x50 13.6 s, 4x100 6.2 s), 5-7 s slower on loss, tight and asymmetric |
| Strict priority removed altogether | Good under stress, but clean seek sync 2.7 to 9.4 s: hence the time limit |

Eight of these aimed at sync after a seek. On thin links the join rule only decides when the wait comes: sooner in means stalls and lag,
further ahead means a longer freeze. **Don't try another ask ranking, slot count or lead rule without a new measurement.**

The branches and run data behind these numbers have since been deleted: what remains is this table and what is above.

## Open

- **Sync after seeks on thin links** (up to about 30 s) **and the storm scenario** (stalled 26-65 s across viewers).
- **Why more source upload doesn't shrink frozen time.** It should; the 1.5 s for a block to reach its sender is the largest share.
- **Whether the bench's join is the real one.** It needs 3 MiB of keyframe lead and 1 s of film, and models the `<video>`. With 1 MiB
  of lead, frozen time is oddly worse (411-437 viewer-seconds against 217-296 at 0 or 3 MiB): long leads learnt carry across seeks, and
  viewers wait with the data in hand. A seek on a thin link in a real browser, with a real video, is the next useful measurement.
- **A relay structure after a seek,** rather than each viewer asking for itself, or a block split across associations. These are
  redesigns, not tweaks.
- **Viewers using 30-40 % of their uplink** in the start phase.
