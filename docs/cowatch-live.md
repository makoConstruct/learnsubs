# The live cowatch test: simulated peers in a real session

`web/scripts/cowatch-live.ts` puts simulated peers, "Sim 1" to "Sim n", into a real watch-together session: prod, or any
deployment. Each runs in its own Chromium with its WebRTC traffic shaped to one link by the bench's proxy
(`scripts/cowatch-proxy`). The run is watched three ways: through the tap (`docs/cowatch-tap.md`), through the pages'
own counters, and through the proxy's counts. The bench (`cowatch-bench.ts`) measures the protocol between pages it
builds itself. This tests the real thing with the people already in a session: their browsers, the deployed site and
Convex, and the network between.

**It joins visibly.** The sims show in everyone's roster under their names and fetch the film from whoever has it. Run
it only when the session's owner asks, with the link they gave.

## Running it

In `web/`:

    node --import tsx scripts/cowatch-live.ts '<session url>' [--n 4] [--minutes 5] [--link e50] [--chat] [--out dir]

- `--n 4`: the number of sims, joining 4 s apart (`--stagger`).
- `--minutes 5`: at most this long. A run ends sooner once every sim is a full seed and 2 more minutes have passed
  (`--after`).
- `--link e50`: each sim's link. Either a scenario of `cowatch-chaos.ts` (e50 is 50/50 Mbit/s, rtt 40; c20, tight, ...)
  or a link as the bench's `--net` gives one (`up=20,down=20,rtt=40`). Everyone else in the session is unlimited.
- `--chat`: Sim 1 says once in the chat that it is one of n simulated test peers. Without it the sims say nothing.
- `--seeks 0`: seeks the sims make, spread evenly over `--minutes`, each by the first sim that has control (the
  session's owner must grant it, or turn on "everyone"; without it a seek is skipped and `events.jsonl` says why). They
  go in turn to a random place in what that sim holds from where it plays (its tap's latest telemetry), and past that
  by more than its player reads ahead and what can have come since that telemetry; once it holds the whole film,
  anywhere. Until the tap has said what it holds, it doesn't seek. A run with seeks doesn't end before they're made.
  Speed and film changes, and changes a sim knew too near the run's end to apply, aren't counted as applied or not.
- `--out dir`: where the data goes. The default is `work/cowatch-live/<time>/` at the repo's root.
- `--unshaped`: no proxy. Use `--force` to run even when the machine is already loaded past the bench's limit (it
  refuses otherwise).

The script starts and stops its own tap collector and proxy. Ctrl-C (or SIGTERM) ends a run softly, as its end does:
the script takes a last sample, then the sims leave one by one, with their pages closed so their goodbyes go out. While
they leave, the others are watched for how soon each departure drops from their rosters. Then everything stops and the
data is kept. A second Ctrl-C stops at once.

## What it gives

`summary.json` (also printed) has:

- Per sim: when it had its first room link and film link, when its video was ready, and when it was a full seed (or
  the share it reached).
- Per sim: its bytes in and out, counted both at the proxy (UDP payload) and by its own WebRTC stats.
- Per sim: the p95 and worst round trip of its connections, its Convex calls by name, and any notices and errors.
- The room's playback changes (plays, pauses, seeks, and speeds and films) as each sim's session told its tap
  (`playback` messages): who made each, when, and where to, and for a sim's own seek whether it was in what it held.
  For each sim, in ms from when the change was made (its statement's time, on the room's clock, which each page's
  message gives): when it knew it, and when its video applied it there. For a seek, its video's `seeked` (in a playing
  room at or past where the room is, as a joining peer aims ahead), when it could play there (readyState 3 or more), and
  `playing` in step with the room if the room plays; for a play, `playing` in step with the room; for a pause, `pause`
  at the pause point (or `alreadyPaused`). A sim that knew the next change first is `superseded`; one that didn't
  apply it within 60 s, `notApplied`. What each page knew and its video's events are kept in `playback.json`.
- Leave times as seen by the others.
- Load, and whether the run was valid.

Validity is the bench's (`invalid()` in `cowatch-bench-lib.ts`): a 1-minute load past 0.8 × cores, or proxy lateness
p99 past 5 ms, makes the run INVALID. Its times then say more about the machine than the protocol.

Also kept: `samples.jsonl` (every 10 s per sim), `events.jsonl` (the sims' seeks among them), `proxy.jsonl`,
`candidates.jsonl` (types and owners only, with no outside peer's address), `playback.json` and `tap/tap.jsonl`.

## How the shaping reaches real peers

Each candidate a sim gathers leaves its page as an unreachable stand-in (TEST-NET) that only the script maps back to its
owner. Each candidate a sim receives, whether whole in a description or trickled, is replaced by a proxy port standing
for it. Sims therefore reach each other only through the proxy, shaped by both links.

An outside peer (a person's browser) can't be reached through a proxy port it never sent to, because its NAT filters
the port, or its router doesn't hairpin IPv4 back to this machine. So each sim peer connection also offers a *gate*: a
socket here with a public face, which is its IPv4 mapping (learnt by STUN) and/or the interface's IPv6 address. The
gate punches toward the outside peer's candidates and passes what comes in on into the proxy.

The interface, its addresses and the STUN server are detected, and `--iface`, `--proxy-ip`, `--v6 <addr>|none` and
`--stun <host:port>|none` override them. With no gate face, the sims could reach only each other. The script then runs
unshaped and says so in its first line and in the summary.

TURN is stripped from every peer connection, so no relay is ever used.

## What it costs

- **This machine.** Each sim is a Chromium fetching the film. Four sims at e50 keep a 10-core Mac near load 4; eight
  pushed it past 20, and the run was then invalid.
- **The source's uplink.** The person with the film uploads it to the sims at first, at up to each sim's link. The sims
  then share it among themselves.
- **Convex.** A handful of calls per sim: a join, the clock, a few signals and a door.
- **Disk.** Each sim caches the film in its browser profile, which Playwright deletes when the browser closes.
- **No relays.** TURN is never used.
