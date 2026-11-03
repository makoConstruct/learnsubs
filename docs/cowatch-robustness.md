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
  follows the session's reconcile (`session.svelte.ts`): change one and the other.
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
