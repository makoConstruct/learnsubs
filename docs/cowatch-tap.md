# Watching a live cowatch session from Claude Code

The tap streams one browser tab's cowatch session to a collector on the same machine: telemetry, connection reports,
stalls and the video's events. Design: `docs/superpowers/specs/2026-11-01-cowatch-tap-design.md`.

## Set up, on the machine in the session

1. Clone the repo, and in `web/` run `npm ci`.
2. Start Claude Code there, and have it run the collector in the background from `web/`:

       node --import tsx scripts/cowatch-tap.ts [--port 5290] [--out dir]

   It prints where it collects (`~/.cowatch-tap/<time>/tap.jsonl` by default), and the lines used below. The token is
   kept in `~/.cowatch-tap/token`, so a browser stays set up across restarts.
3. In the session's tab, in the console, paste the `localStorage.setItem(...)` line it printed. The page reloads and
   connects. Chrome needs the site's "local network access" permission for this: allow it when asked. If it doesn't ask,
   and `/state` shows no client, set it to Allow in the site's settings (the icon left of the address), then reload.

To turn it off, paste the `removeItem` line it printed. With no setting, the page doesn't load the tap at all. A tab
connects as it joins a session; one already in the session connects on the reload.

## Using it

Follow the file (one JSON message a line: `client`, `kind`, `at`, `data`), with `tail -f` or Monitor. Over HTTP on
`localhost`, with the header `x-tap-token: <token>`:

- `GET /state`: who is connected, and how many messages of each kind
- `GET /last?kind=snapshot`: each tab's latest message of a kind
- `POST /cmd` with one of:
  - `{"cmd":"snapshot"}`: everything now
  - `{"cmd":"interval","ms":500}`: how often it samples, 250 to 60000 ms
  - `{"cmd":"kinds","off":["media"]}`: the kinds to leave out; `[]` for none
  - `{"cmd":"measure"}`: measure every link's path again

Kinds: `hello`, `sample`, `snapshot`, `playback` (the room's film and playback each time this tab comes to know a change:
`acted` is who last acted, `now` the room's clock), `diagnostic` (`data.peer` is who the link was with), `stall`,
`media`, `log`, `ack`.
The collector adds `connect`, `disconnect` and `command`.

What it doesn't carry: the session's token, secret and link, or the chat. Lanes have no reports of their own: `telemetry`
counts them per neighbour.

## Simulated peers in a live session

`web/scripts/cowatch-live.ts` joins a real session with simulated peers, all tapped into the collector it runs, over shaped
links: see `docs/cowatch-live.md`.

## On the bench

`scripts/cowatch-bench.ts` taps every peer of a run, into `<--json without .json>.tap/tap.jsonl` (or `--tap-out`, or
`--no-tap`), for comparing with a live session's file. The messages are the same with these differences:

- The tap reaches the bench through the page (CDP), not over a socket, so it doesn't load the shaped links, and there's
  no `/state`, `/last` or `/cmd`.
- `video` is the bench's simulated player, `room` is the start it gave, and a sample has its `player` counters. `media`
  has only `playing` and `waiting`. `hello.bench` is true, and `connect` names the peer.
- The collector's `room` message says when everyone starts.
- Every clock is the one machine's, except on a `--remote` peer.
