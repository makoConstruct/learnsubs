---
name: cowatch-live-test
description: Use when asked to run the live cowatch test, or to join a prod (or any deployed) watch-together session with simulated peers, to see how real sessions behave with shaped clients.
---

# The live cowatch test

`web/scripts/cowatch-live.ts` puts simulated peers ("Sim 1" to "Sim n") into a real session, each in its own Chromium,
shaped by the bench's proxy and watched through the tap. `docs/cowatch-live.md` says what it does and how.

## Before running

- You need the session's link (`https://…/watch?cowatch=…`). If you weren't given one, ask for it. Never pick a session
  yourself: the sims join visibly, so run only when the session's owner asks.
- Run `uptime`. The script refuses when the 1-minute load is past 0.8 × cores. Don't add `--force` unless the user says
  so: a run on a loaded machine is marked INVALID.
- A default run takes about 6 minutes (5 of running, then the leaving). Say so before you start.

## Running

In `web/`, in the background (`run_in_background`), with the defaults unless asked otherwise:

    node --import tsx scripts/cowatch-live.ts '<session url>'

- Defaults: 4 sims, 4 s apart; the e50 link (50/50 Mbit/s, rtt 40); at most 5 minutes, or until every sim is a full
  seed and 2 minutes more; no chat.
- Options: `--n`, `--minutes`, `--link` (e50, c20, tight, ..., or `up=…,down=…,rtt=…`), `--chat` (one line from
  Sim 1), `--seeks N` (N seeks over the run by a sim with control, inside and past what it holds in turn: only when
  asked, and the owner must grant a sim control or turn on "everyone"), `--out`.
- Output goes to `work/cowatch-live/<time>/` by default.
- To stop early, send SIGINT to the script: `kill -INT` with the pid from `pgrep -f scripts/cowatch-live.ts`
  (TaskStop may kill it outright). That ends the run softly, so the sims leave and the data is kept. Never kill its
  browsers or proxy one by one.

If its first line says UNSHAPED, the gate couldn't be set up (no STUN mapping and no IPv6): the numbers aren't shaped.
Say so.

## What to report

Report from `summary.json` (the script also prints it), in a few lines:

- Whether it was shaped and valid (load, proxy lateness), and how it ended.
- Per sim: first room link, film link, video ready, full seed (or the % reached), bytes in/out at the proxy, and rtt
  p95 and worst.
- Convex calls per sim, by name.
- The playback changes (who, what, where; for a sim's seek, inside or past what it held) and how long the sims took to
  know and apply each, from when it was made; which were superseded or never applied.
- How fast each leaver dropped from the others' rosters.
- Who else was in the session.
- Any notices or errors, with the evidence.
- Where the data is.

What a sim saw of the real participants is all it can see. Their own view isn't recorded unless they tap their own
browser.
