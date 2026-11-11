# Cowatch room mesh: moving a session's state off Convex

## Goal

Cut the Convex calls a cowatch session makes to the bare minimum needed to get connected. Chat, presence, status, the
film on, playback and who has control all move to a peer-to-peer mesh, in a packed binary format, signed by their authors.
Convex keeps only what a peer can't get without already being connected, and what must stay secret or outlive a session.

Success: an 8-peer, 2-hour session makes about 240 Convex calls (assuming about 20 per joiner), against 3,840 for
heartbeats alone today, with chat, control and presence still working, with or without a film on. The tree mode is
already removed; this design covers the mesh only.

## What gets worse, accepted

- A peer that can make no WebRTC link, with no relay brought, sees only the can't-connect screen. Today it can still chat
  and see the room.
- Two halves of a split mesh can disagree until it heals, then merge by the rules below.
- A newcomer sees only the chat its neighbours still hold, and nobody new arriving at an empty room finds anything on.
- A revoked controller on a modified client can backdate a statement and have it accepted, even revoking whoever revoked
  them. So can anyone who had control while `everyone` was on, once it's off. Closing that would need a hash-chained log,
  which is left out.
- A modified client can make browsers keep different chat by sending messages under the limit. The limit needs one browser's
  arrival order to apply, and removing a shown message to fix that isn't worth it.
- Peers refuse to pass floods on, but can't stop a peer sending them. Names stay free text, and anyone with the link can
  still join.

## Identity

Each browser makes an Ed25519 key per session, non-extractable, in IndexedDB, and keeps it across reloads. The raw 32-byte
public key is the peer's id on the wire; in code it's that key as base64url, where a `PeerId` is today. Without IndexedDB
(a private window) the key lasts as long as the tab.

The Convex `secret` stays, only to authorise that peer's own remaining Convex calls.

A second tab of the same browser is found with Web Locks on the session's key, not presence.

## Authority

Convex holds one signing key for the deployment, as a JWK in the env var `COWATCH_SIGNING_JWK`. `create` and `join` return
its public half (`root`), and whether Convex considers this person a controller: the starter, or someone the starter
trusted before (`trusted()`, as now). Mutations can't sign (the runtime refuses cryptographic randomness there, tested
2026-11-03), so a peer told it qualifies calls the action `attest`, which checks again and returns a grant signed with the
deployment key, for that peer's key and that room. Nobody else makes this call.

Everything else about control is a signed statement in the grant log: a controller grants or revokes control, or turns
`everyone` on or off. Each browser keeps the whole log (see State for its limits) and replays it in a fixed order, by timestamp,
then signer key, then sequence, so all reach the same answer:

- A deployment-signed grant always counts.
- Any other statement counts only if its signer had control at that point in the replay, or `everyone` was on.
- A statement under 1 s after its author's previous counted one doesn't count.
- A revocation that would leave nobody with control is ignored. This no longer looks at who is online.
- `everyone` turned off leaves its signer with control, as now.

A starter whose account has `cowatchEveryone` set signs the first statement turning `everyone` on, from what `create`
returns. Saving trust (`cowatchTrusted`) and the `cowatchEveryone` setting stay Convex writes, made only when they change,
and only by the starter as now.

## Room links

Each peer keeps about 3 room neighbours, chosen at random, each on its own WebRTC connection using the existing `Link`
(transport.ts). These carry no film, so a stalled film lane can't hold up a pause, and they stay up across film changes.
A room link shares the physical uplink with the film but not its SCTP association.

The film swarm stays as it is, except:

- Its `SignalFn` (session.svelte.ts) routes over room links instead of Convex, so film dials make no Convex calls.
- Its roster, source and expected details come from room state instead of the `room` query.
- Hard cutover: the film protocol becomes `film/8`, with no compatibility path.

Since 2026-11-11 the room's links, the film's and its lanes are all made by one dialler, the swarm's own relay of
signals is gone, and a film link mends a split room: `2026-11-11-cowatch-dialler-design.md` (`film/10`).

Every signal over a room link is relayed along the known graph, not flooded, and signed by its sender. An offer or answer
carries the connection's DTLS fingerprint, so signing it stops a relaying peer placing itself in the middle and ties the
connection to the peer's key. A signal sent through Convex is signed too.

### Getting in

`join` and `rejoin` return up to 16 peers from the door list. The joiner dials up to 3 through Convex signals; it finds
further neighbours over the mesh. Every peer keeps its signal inbox subscription, which reruns only when someone signals
it.

### The door list

A peer's `seen` on its row marks it as dialable. Only door holders refresh theirs: the 3 lowest keys among the peers this
peer knows are present. A door holder refreshes every 5 minutes, with 30 s of jitter, and at once on becoming one. The
refresh returns the current list; a door holder dials any peer on it that it doesn't know, with backoff per peer. The list
holds rows seen in the last 12.5 minutes (including just-joined peers), newest first. `leaveBeacon` removes the peer from
the list.

### Keeping the mesh whole

Each status record lists its author's room neighbours, so every browser knows the graph.

- **Before a split:** each browser looks for any single peer or link whose loss would split the graph. If there is one, the
  lowest key on the smaller side of it dials the lowest key on the other side that it hasn't itself failed with. Others stay out, so both sides don't dial at once.
- **After one:** a peer with no neighbours left, or that sees at least 2 and at least a quarter of the peers it knows go
  silent within 40 s, without saying goodbye, refreshes the door list at once, with backoff. It may refresh even if it isn't
  a door holder. Otherwise a split heals at the next door-holder refresh, within about 5 minutes.
- Neighbours beyond about 3 are dropped by the peer with more of them, when both ends stay in one 2-connected block without that link.

## State

Records flood over room links, skipping the link they came on, with duplicates dropped, as `Cards` does.

| State | Merge | Kept |
|---|---|---|
| Chat | author and per-author sequence | latest 300, and at most 150 from one author |
| Status (every 15 s, and on change, at most 1 per s) | newest per author | gone after 40 s of silence (`STALE_MS`); a goodbye removes it at once |
| Look | newest per author | while any message shown by them is kept, and for 3 x `STALE_MS` after they go |
| Grant log | replay, above | everything that counted in the replay, up to the latest 256 beside root grants; and the latest 64 that didn't |
| Film, playback | latest timestamp, then signer, whose author had control at its timestamp | the last 2 per author and 8 overall of each, re-picked as the log grows |

When a link opens, each side sends what it holds of status, look, film, playback and the grant log, and a vector of the
highest chat sequence per author; the other side then sends the chat that's missing.

- **Time:** all timestamps are on the Convex clock. `clock` is sampled twice at join (the lower round trip's counts), with
  no periodic resync; drift is accepted for now.
- **Playback:** the author sets `at`, `START_DELAY` ahead on a play, as Convex does now. A film, playback or grant stamped further than
  `FUTURE_MS` ahead of the receiver's clock is held until its time. Any record over 30 s ahead is dropped. `epoch` becomes the timestamp of the latest seek or film change.
- **Chat order:** messages show in arrival order, because `cycle.ts` assumes new ones append. Only a sync sorts older ones
  into place.
- **In the browser:** every 5 s, each browser saves room state and chat in IndexedDB, for the last `KEEP_SESSIONS` sessions, and merges
  them when it returns. Failing to save costs only the history. On `pagehide`, where an IndexedDB transaction wouldn't
  finish, it stashes them in `sessionStorage` too, so a reload alone in the room keeps what came since the last save.

## Wire format

Room links carry binary only. Each record is:

`type | author | sequence | timestamp | body | signature (64 B)`

- A full key crosses a link once; after that it's a varint index for that link. Links are ordered and reliable, so this is
  safe.
- The signature covers the type, full author key, sequence, timestamp, body and a room hash (SHA-256 of a fixed label and
  the room's token), so a record can't be replayed in another room. The room hash isn't sent.
- Numbers are varints, with times as differences, as in `pack` (protocol.ts).

| Record | Body | Estimated size |
|---|---|---|
| Chat, 40 characters | film reference, film time, text (at most 500 characters) | ~115 B |
| Status | flags, lag, wait, film reference, neighbours | ~80 B |
| Playback | paused, position, rate, seek, start time | ~80 B |
| Look | name, hue, angle | ~100 B |
| Film | id, title, name, size, type, `fp`, duration, source | ~200 B and the file name |
| Grant | subject or `everyone`, on or off | ~75 B |
| Signal | recipient, offer, answer or ICE | ~1-2 KB, relayed; dropped on second sight or past 30 s old |
| Sync | highest chat sequence per author | once per link opened |

Telemetry cards, pex and everything else on film links are unsigned and don't change.

### Bad input

A bad signature, unknown type or broken record is dropped, without closing the link. Each author's records are limited
before they're applied or forwarded: chat at least 500 ms apart, status 1 per second. Grants are limited inside the replay.
Film and playback keep only their last 8, and their rates are limited on the link. Each link also has a byte budget; a neighbour that keeps going over it is disconnected and not redialled
for 10 minutes. These limits are checks every browser applies, so a modified client can ignore them for itself but not for
others.

## Convex

**Tables:**
- `cowatchRooms`: the token, `starter` and when last used.
- `cowatchPeers`: room, key, secret, user, relay, seen, and when its page joined (a leave beacon from the page before a
  reload doesn't count); it replaces `cowatchPresence`.
- `cowatchSignals`: offers and answers only, each whole (its ICE candidates in its SDP; links over the mesh still
  trickle). Never acknowledged: each is deleted a minute after it came (a scheduled `expireSignal`), at most 32 waiting
  per pair; the recipient drops one over 30 s old by its signed time, a film's as a room link's.
- `cowatchTrusted`: as it is.
- `cowatchChat` and `cowatchPresence`: gone.

**Functions:**
- Kept: `create`, `join`, `rejoin`, `leaveBeacon`, `signal`, `signals`, `clock`, `bring`, `relays`, and the writes
  saving trust and `cowatchEveryone`. `tidy` and `dropRoom` stay, simpler. `ack` went later (2026-11-03): the join cost.
- Added: the door-list refresh, `attest`, and a small query for whether a room exists.
- Removed: `room`, `chat`, `say`, `heartbeat`, `status`, `control`, `putOn`, `watching`, `setUnreachable`, `rename`,
  `trimChat`, `sweep`.

`people.ts` follows the tables where it reads them. A session idle for `KEEP_MS` is deleted, as now.

**Relays:** credentials stay on accounts and stay out of gossip. Convex no longer knows who has control, so `bring` can no
longer be limited to controllers; the interface limits it instead. A modified client can only offer its own account's relay,
so nobody else's spend is at risk. A peer that loses control stops bringing, in its own client. `relays` lists what peers with
a recent `seen` bring. Because only door holders refresh `seen`, a bringer also refreshes its row on the door-holder schedule.

**The join page:** it always shows the existing "invited" message instead of naming who's here, using the room-exists query.

**Existing data:** cowatch rows are wiped at deploy, with no migration (pre-economic rule). Sessions running then end.

**To do by hand before the first deploy:** generate the key and set it with `npx convex env set --prod COWATCH_SIGNING_JWK`.
The plan gives the exact commands, and for wiping prod's cowatch rows, as a schema change can be refused while old rows hold
removed fields.

## Client structure

- `room/state.ts`: pure. Merges records, replays the grant log, ages out presence, says which links the graph needs.
- `room/wire.ts`: pure. Packs and unpacks records, signs and verifies.
- `room/links.ts`: room neighbours on `Link`, flooding, sync, relayed signals, the door list.
- `room/store.ts`: keys and saved state in IndexedDB.
- `session.svelte.ts`: builds the `Room` and chat its components already read from room state, so `Chat.svelte`,
  `SessionBar.svelte` and the rest change little. Its calls to Convex become records. `cardSelf` and `MeshNetwork` read that
  same view.

Translatable text: no new messages are expected. If one turns out to be needed, the exact English goes to the user first.

## Testing

- **Unit (vitest):**
  - Every record packs and unpacks; signatures reject altered records and other rooms.
  - Grant replay gives the same result in every arrival order, including revocation and `everyone`.
  - The graph check finds single points of failure, and only one side dials.
  - Sync fills gaps; presence ages out; author limits drop what's over.
- **Convex:** the kept functions, `attest` refusing non-controllers, the door list. `backend.spec.ts` loses the cases for what's gone.
- **e2e:** existing cowatch specs keep their behaviour. New cases: chat with no film on, control across a film change, a split
  that heals, a forged message rejected. The slow specs run one at a time, as `CLAUDE.md` says.
- **Bench:** `cowatch-bench.ts` and `cowatch-chaos.ts` follow the session's changes. Pause-to-everyone latency on a saturated
  uplink is the test of the separate links. The bench has no Convex and its proxy shapes only WebRTC's UDP, so the Convex path
  can't be compared under the same conditions; the limit is absolute. Budget: 3 runs a case on the `tight`, `asym` and `loss`
  scenarios. It passes if the worst viewer's p95 is at most 500 ms (250 ms of `START_DELAY` and 250 ms of margin). Otherwise
  stop and report, rather than repeat.
- **Calls:** count Convex function calls in one 8-peer bench run against the success figure above.

## To confirm first

Two assumptions about Convex, checked at the start of the plan:

- **Idle subscriptions cost no calls until their data changes.** If they do, only door holders and peers with no neighbours
  keep a signal inbox open.
- **What deploys when tables shrink.** If removing fields or tables is refused while rows hold them, the wipe goes first, in
  its own deploy.
