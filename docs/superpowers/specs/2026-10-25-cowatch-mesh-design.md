# Cowatch as a mesh: peers trade pieces with each other, without the server coordinating

Branch `feat/cowatch-mesh`, after cowatch lanes went live (main `c3c7794`).

## Why

The film travels down a tree: each peer downloads from one parent, which passes it on to at most four children. The
tree is kept by Convex (`setParent`, `have`, the `MAX_KIDS` and cycle checks). Since lanes (eight peer connections per
parent and child), one link fills well even on lossy paths. What remains is the tree itself:
- a viewer can never get more than its parent's upload divided among the parent's children. Three viewers on a
  30 Mbit/s source upload get about 9 Mbit/s each (bench `share3`) and still stall at 6 Mbit/s;
- viewers' own uplinks are idle unless they happen to have children;
- Convex is the coordinator: every attach is a `setParent`, and every peer reports `have` on a 15 s timer and on each
  change of progress.

The owner wants a mesh, close to a torrent protocol but ephemeral, with peers finding routes and pieces through each
other.

## Goals and constraints

- Sessions of up to about 30 people.
- No more load on Convex than today; the aim is less. Convex signals a peer's first connection only.
- All peers are trusted: no piece hashing, choking, incentives or defences against lying peers.
- Ephemeral: swarm state lives only in the open tabs. The on-disk piece cache stays, so a reloaded tab keeps what it
  had.
- No TURN, now or later. Pairs that can't connect directly (typically two symmetric NATs) get the film through other
  peers.
- Large differences in upload bandwidth and connectivity are expected. The best-connected peers carry the most, and the
  source's upload is kept full.

## The design

### 1. Topology and reachability

**Neighbours.** Each peer keeps a set of neighbours, all linked the same way whoever dialled; there is no parent or
child. How many depends on what the peer can give: 4 for weak or symmetric peers, 8 normally, up to 16 for open peers
with high upload.

**Joining.**
- A new peer chooses from the Convex roster: online peers with this film on and not marked unreachable, the source
  first, the rest shuffled. It dials up to three at once with the existing `attach` race, including the reversed offer
  direction.
- That one connection is signalled through Convex. Through it the peer learns the mesh, and opens its other neighbours
  with signals relayed through the mesh.
- A peer that loses every neighbour bootstraps through Convex again, backing off from 2 s to 30 s.
- If every bootstrap fails, it calls `setUnreachable`, as now, and shows the existing message. Chat still works.

**Reachability classes.** Each peer works out its class from its own ICE candidates:
- `symmetric`: one local socket got two server-reflexive candidates (from the two STUN servers, Cloudflare and Google)
  with different public ports;
- `open`: a host candidate is its public address;
- `cone`: anything else with a server-reflexive candidate;
- `unknown`: no server-reflexive candidate (STUN unreachable, or no STUN servers configured, as in the bench).

Two `symmetric` peers are never dialled to each other. A pair that fails is remembered for 10 minutes and gossiped, so
nobody else tries it.

**Choosing neighbours.** A peer looking for a neighbour prefers, in order:
1. pairs likely to connect: not both `symmetric`, not a remembered failure;
2. peers with spare upload and high capacity, and open or cone peers;
3. peers that have pieces it lacks, and peers playing near the same position.

**Keeping the mesh fresh and safe.**
- A link that is a peer's only direct path to the rest of the mesh is never dropped to make room.
- Every 30 s, a peer at its neighbour limit drops its least useful neighbour, if a better candidate exists, and dials
  that one. Least useful means it gave the least in that time and still has nothing this peer lacks.
- A complete peer moves off the source when other holders exist, leaving room for peers that need what only the
  source has.

### 2. Wire protocol (channel label `film/3`)

**Links and lanes.**
- A link's first lane is ordered and carries control messages. Further lanes are unordered and carry data.
- Lanes per neighbour start at 2. A link adds one, up to 6, while that neighbour is the one most blocks wait on and
  its lanes are full. Further lanes are signalled over the first, as now.

**Handshake.** Each side sends `{t:'hello', id, film, sizes, video, nat, capacity, spare, have}`:
- `id` is the sender's roster id;
- `film`, `sizes` and `video` must match the other side's, as the welcome check does today;
- `have` is a bitmap, one bit per piece of each resource, base64;
- a peer with nothing yet is still a neighbour.

**Availability.** `{t:'have', pieces: [[r, i], ...]}` lists pieces completed since the last one, sent at most every
250 ms. Partial pieces aren't advertised.

**Requests and data.**
- As now: `{t:'req', r, i, b, p}`, `{t:'drop', r, i, b}`, and 32 KiB aligned frames carrying resource, piece and offset.
- A peer may ask for a block of a piece the neighbour doesn't have yet, if the neighbour has said it is fetching that
  piece: `{t:'fetching', pieces}`, sent with `have`. The block is sent as soon as it arrives (cut-through).
- `p` has four levels: 3 urgent, 2 critical, 1 soon, 0 later.

**Peer exchange.** `{t:'pex', peers: [{id, neighbours, share, nat, capacity, spare, want}], failed: [[a, b, at]]}`:
- `share` is the fraction of the film a peer has; `want` means it is asking for more neighbours;
- a full copy goes to a new neighbour; afterwards only changes, at most every 5 s;
- each peer passes on what it heard to its own neighbours, at most 4 hops from where it started. Each entry carries
  `hops` and the time it was made; newer replaces older.

**Relayed signalling.**
- `{t:'relay', to, from, ttl, s}`, where `s` is an offer, answer, candidates or cancel, as through Convex.
- A peer that is `to` handles it as it would a Convex signal. Otherwise it forwards it to the neighbour on the
  shortest known path to `to`, with `ttl` one less, and drops it if there is no path or `ttl` is 0.
- A lost relay is a dial that times out (30 s, as now); the next candidate is tried.

**Leaving.** A link closing is the signal. Neighbours drop the peer from their next `pex`.

**Older tabs.** A `film/2` peer fails at the channel label, as now; reloading fixes it.

### 3. Choosing pieces

All viewers play about the same moment, so the pieces just ahead of the playhead are wanted by everyone at once.

**Windows.**
- **Urgent:** what the video waits for.
- **Critical:** within 10 s of the playhead.
- **Soon:** the next 60 s of playback at the film's bitrate, at least 32 pieces. The bitrate is the film's size over
  its duration, which the session passes once the video's metadata is loaded.
  - If the continuous data ahead of the playhead falls below 30 s, the soon window doubles, up to 3 minutes, until it
    is back above 30 s.
- **Later:** the rest of the film.

**What a peer asks for:**
- urgent, critical and soon in playback order;
- later pieces rarest first, rarity being how many neighbours hold the piece. Ties are broken by a random order each
  peer draws once, so peers spread over different pieces.

**Whom it asks.** Of the neighbours holding the block (or fetching it, for cut-through), the one with the most weight.
- Weight is room, as now: about 1 s of what that neighbour's lanes deliver, less what is already asked of them.
- It is multiplied by 1.5 if the neighbour says it has spare upload, and by 0.5 if its last `pex` said it is
  saturated. This applies to everyone, the source included.
- Urgent and critical blocks are hedged on another holder when their lane goes quiet, with duplicates dropped part way
  (as lanes do now).

**What a peer sends first, across all its links:**
- by priority, urgent first; a lane whose association has stalled doesn't hold the others back (as now);
- within a priority, the piece the fewest of its neighbours hold. For the source this means it gives out pieces nobody
  has before copies that exist.

**Capacity and spare upload.**
- A peer's capacity is what its links delivered per second, smoothed over 10 s.
- It has spare upload when, over the last 2 s, its links' send queues were empty more than a quarter of the time while
  it had neighbours.
- A peer below 90% of its capacity for 5 s, with neighbours who still lack pieces it has, sets `want` and accepts more
  neighbours, up to its limit. Peers with room dial it. This is what keeps the source's upload full.

**Unchanged:** no upload caps. Peers without disk fetch at most 96 pieces ahead and so hold less to give.

### 4. Convex and the session

**Convex keeps:** room, roster (online, names, control, film, lag, joining), chat, playback control, the signal table
(bootstrap only) and `setUnreachable`.

**Convex loses:**
- `setParent`, the `parent` field, `depths`, `wouldCycle` and the server's `MAX_KIDS` check;
- the `have` mutation and the `have`, `seed` and `persistent` fields.

**The schema change**, in two deploys:
1. This change stops writing the fields and makes them optional. It adds an internal mutation that clears them from
   every peer row, run once after the deploy with `npx convex run --prod cowatch:clearTreeFields`.
2. A follow-up commit deletes them from the schema.

**In the browser:**
- `src/lib/cowatch/tree.ts` is deleted, along with the session's parent and seed logic (`attach`'s candidates,
  `advertise`, `restorePresence`, `independent`).
- The session keeps a smaller `attach` for bootstrap, reacts to `swarm.onisolated`, and passes the film's duration to
  the swarm.
- The roster's "cached N%" and seed marker come from peer exchange: `swarm.shares()` returns each known peer's share.
  "Via X" goes.

**Old tabs** still call `setParent` and `have`, which are gone. They show a connection failure until reloaded.

### 5. Code structure

| unit | does | depends on |
|---|---|---|
| `transport.ts` (exists) | one peer connection and its channel: frames, buffering, diagnostics | WebRTC |
| `neighbour.ts` | one neighbour: lanes, have-map, rate, room, prioritised send queue, `hello` | `transport.ts` |
| `overlay.ts` | the known graph, routes for relayed signals, failed pairs, classes and capacity, neighbour choice, when to add or drop one | nothing (pure) |
| `picker.ts` | which blocks to ask of whom, given have-maps, playhead, windows, buffer and weights | nothing (pure) |
| `swarm.ts` | ties them together: pending pieces, the store, `read()`, class detection, bootstrap hooks, the timer | all the above, `pieces.ts` |

`swarm.ts`'s public API stays close to today's (`read`, `piece`, `progress`, `complete`, `onpiece`, `close`), so
`stream.ts` and most of the session don't change. `attach` becomes a bootstrap, `parent` and `kids` become
`neighbours`, and `onparentlost` becomes `onisolated`.

### 6. Failures

- **A lane dies or goes quiet:** as now. Its blocks go to other lanes or holders, and it reopens, a limited number of
  times.
- **A neighbour leaves or fails:** its outstanding blocks go back to the picker for other holders. The overlay replaces
  it if it can.
- **The source leaves:** pieces only it had are gone until it returns. Peers keep trading the rest. Rarest-first and
  the source serving rare pieces first make this less likely the longer a session runs.
- **Isolated:** bootstrap through Convex with backoff, then `setUnreachable`.
- **Partitions:** two groups with every link between them failed. Their bootstraps through Convex reconnect them,
  because the roster lists both.
- **Malformed messages** close the link, as now.

## Testing

**Unit tests (vitest):**
- `overlay.ts`:
  - routes relayed signals, and drops them without a route or when `ttl` runs out;
  - never pairs two `symmetric` peers, and never drops a peer's only path;
  - scales neighbour limits with capacity, and expires failed pairs;
  - `want` draws dials to the source.
- `picker.ts`:
  - windows in order (urgent, critical, soon, later), with soon growing on a low buffer;
  - rarest first with per-peer tie order;
  - weights follow room and spare upload;
  - nothing asked of a neighbour without the piece, except cut-through.
- `neighbour.ts` and `transport.ts`: message validation (`hello`, `have`, `fetching`, `pex`, `relay`) and frames.
- `convex/backend.spec.ts`: the `setParent` and `have` tests go; bootstrap signalling still works.

**Bench (`web/scripts/cowatch-bench.ts`), extended for the mesh:**
- Peers are given as `name@machine[up=…,down=…,rtt=…,nat=…]`, without parents; the first listed has the file.
- `nat=symmetric` forces the class through a test hook, and the proxy drops every packet between two symmetric peers.
- The bench counts signals sent through its stand-in for Convex separately from relayed ones, and reports per peer:
  rate, completion, stalls, duplicates and upload use.

| scenario | target |
|---|---|
| `share3`: source up 30, viewers up 30, film 6 Mbit/s | each viewer ≥ 20 Mbit/s (today 9); no stalls |
| uneven uplinks: source up 10, a viewer up 100, four viewers up 2, film 6 Mbit/s | no stalls; source upload ≥ 90% used |
| reachability: source, a cone viewer, two symmetric viewers | the symmetric viewers get the film; no link tried between them |
| 30 peers, 15 on jmzmac and 15 on jmzbook, 60 ms, uneven uplinks | everyone completes; ≤ 1 Convex bootstrap per join |
| churn: source leaves at 50%; a viewer leaves and rejoins | the rest keep trading; the rejoiner bootstraps once and keeps its cache |
| today's matrix: clean LAN, 0.2% loss, bottleneck, relay chain | no worse than today |

**End to end:**
- `e2e/peer-relay.spec.ts` is rewritten for the mesh: exact bytes, cut-through, recovery from cache, and an incomplete
  cache never claiming to be complete.
- In `e2e/cowatch.spec.ts`, "no peer passes a film to more than four others" becomes "everyone gets the film when some
  pairs can't connect". The rest should pass unchanged, apart from the four tests that already fail on this machine.

## Out of scope

- TURN.
- Defences against untrusted peers.
- Any server-side tracker or swarm state.
- Sessions much beyond 30 people.
