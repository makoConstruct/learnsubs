# Cowatch mesh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the cowatch tree (one parent per peer, kept by Convex) with a mesh of neighbours who trade pieces, find
each other through peer exchange and relay each other's signalling, so Convex only signals a peer's first connection.

**Architecture:** Two pure modules decide (`overlay.ts`: the known graph, routing, neighbour choice, NAT class;
`picker.ts`: which blocks to ask of whom). `neighbour.ts` is one neighbour: its lanes, have-map and prioritised send
queue. `swarm.ts` ties them to the piece store, the video's reads and bootstrap. Convex loses `setParent`, `have` and
the tree rules and gains a once-per-film `watching`.

**Tech Stack:** TypeScript, Svelte 5, WebRTC data channels, Convex, vitest, Playwright, the bench
(`web/scripts/cowatch-bench.ts`).

**Spec:** `docs/superpowers/specs/2026-10-25-cowatch-mesh-design.md`

## Global Constraints

- Channel label `film/3` (`CHANNEL` in `transport.ts`); `film/2` peers fail at the label.
- Neighbour limits: 4 for `symmetric` peers or capacity below 250 000 B/s; 16 for `open` peers with capacity at least
  2 500 000 B/s; 8 otherwise (and while capacity is still 0).
- Lanes per neighbour: start at 2, at most 6. A parent-side cap of 6 lanes per neighbour replaces `MAX_LANES = 12`.
- Never dial two `symmetric` peers to each other. Failed pairs are remembered 10 minutes and gossiped.
- `have` batches at most every 250 ms. `pex` changes at most every 5 s; entries travel at most 4 hops. Relay `ttl`
  starts at 4.
- Windows: critical 10 s; soon 60 s at the film's bitrate, at least 32 pieces; soon doubles while the contiguous
  buffer is below 30 s, up to 180 s.
- Priorities: 3 urgent, 2 critical, 1 soon, 0 later.
- Holder weight = room × 1.5 if it reports spare upload, × 0.5 if it reports saturated, × 1 otherwise.
- Spare: send queues empty over 25% of the last 2 s while having neighbours. Capacity: highest 10 s average upload
  seen. `want`: upload below 90% of capacity for 5 s while a known peer lacks pieces this one has.
- Neighbour refresh every 30 s; a peer's only path is never dropped.
- Bootstrap: up to 3 parallel Convex-signalled dials; source first, others shuffled; backoff 2 s doubling to 30 s.
- No TURN. No new user-visible strings (reuse existing ones; deleted keys go from every catalogue and source).
- Claude does not push or deploy (CLAUDE.md); say when it's ready.

## Review Focus

1. **Several peers join at once** and all dial the source: the source answers `full` past its limit, and each joiner
   goes on to its next candidate instead of failing. Test in Task 5.
2. **A memory-only peer (private window) evicted a piece it announced:** a neighbour's request for it is still served
   (fetched again through the mesh), not stalled or failed. Test in Task 5.
3. **Stale routes:** a relayed signal is never sent back to the neighbour it came from, and dies at `ttl` 0, so stale
   graphs can't loop it. Test in Task 1.
4. **A seek far ahead:** windows move to the new playhead and urgent blocks there go out before the outstanding bulk
   asks near the old one. Test in Task 2.
5. **Two peers dial each other at the same moment:** exactly one link survives (the one dialled by the smaller id).
   Test in Task 5.

---

### Task 1: `overlay.ts`, the known graph and neighbour choice (pure)

**Files:**
- Create: `web/src/lib/cowatch/overlay.ts`
- Test: `web/src/lib/cowatch/overlay.spec.ts`

**Interfaces:**
- Produces:
  - `type Nat = 'open' | 'cone' | 'symmetric' | 'unknown'`
  - `type PeerInfo = { id: string; neighbours: string[]; share: number; nat: Nat; capacity: number; spare: boolean;
    saturated: boolean; want: boolean; hops: number; at: number }`
  - `natClass(candidates: string[]): Nat`, from `a=candidate`-style strings: `symmetric` when two `srflx` candidates
    share `raddr`/`rport` but differ in port; `open` when a `host` address equals an `srflx` address; `cone` for
    any other `srflx`; else `unknown`.
  - `neighbourLimit(capacity: number, nat: Nat): 4 | 8 | 16`
  - `class Overlay { constructor(me: string, now?: () => number) }` with:
    - `self(info: Omit<PeerInfo, 'id' | 'hops' | 'at'>): void`
    - `merge(entries: PeerInfo[], failed: [string, string, number][]): void`: keeps the newer `at` per id, stores
      `hops + 1`
    - `digest(full: boolean): { peers: PeerInfo[]; failed: [string, string, number][] }`: entries with `hops < 4`;
      unless `full`, only those changed since the last digest
    - `forget(id: string): void`
    - `get(id: string): PeerInfo | undefined`, `known(): PeerInfo[]`
    - `fail(a: string, b: string): void`, `failed(a: string, b: string): boolean` (10 minutes)
    - `route(to: string, neighbours: ReadonlySet<string>, from?: string): string | null`: the neighbour on the
      shortest known path (breadth-first over `neighbours` lists), never `from`
    - `candidates(roster: { id: string; lag: number }[], neighbours: ReadonlySet<string>, mine: { nat: Nat; share: number; lag: number }): string[]`:
      who to dial, best first. Excludes self, neighbours, failed pairs, and symmetric×symmetric. Ranked by `want`, then
      spare, then capacity, then open/cone before others, then `share > mine.share`, then nearest lag.
    - `onlyPath(neighbour: string, neighbours: ReadonlySet<string>): boolean`: true if no other neighbour reaches it, or
      the peers only it reaches

- [ ] **Step 1: Write the failing tests** in `overlay.spec.ts`:
  - `natClass`: `symmetric` for two srflx with the same raddr/rport and ports 50000/50001; `cone` for one srflx; `open` for
    host 203.0.113.5 plus srflx 203.0.113.5; `unknown` for host only.
  - `neighbourLimit(0, 'unknown') === 8`, `neighbourLimit(3e6, 'open') === 16`, `neighbourLimit(3e6, 'cone') === 8`,
    `neighbourLimit(1e5, 'open') === 4`, `neighbourLimit(5e6, 'symmetric') === 4`.
  - `merge` keeps the newer of two entries for one id; `digest(false)` after `digest(true)` with no change is empty;
    an entry received with `hops: 3` is not in the digest.
  - `route`: in the graph `me–a–b–c`, `route('c', {a}) === 'a'`; `route('c', {a}, 'a') === null`; no path gives null.
  - `candidates` never includes a symmetric peer when `mine.nat` is symmetric, nor a pair failed 5 minutes ago, but
    includes it after 11 minutes (fake `now`). A peer flagged `want` ranks first, then a spare high-capacity open peer.
  - `onlyPath`: true for the single neighbour linking `me` to a cluster, false when two neighbours both reach it.
- [ ] **Step 2: Run them and see them fail.** `cd web && npx vitest run src/lib/cowatch/overlay.spec.ts`, expecting
  FAIL (module not found).
- [ ] **Step 3: Implement `overlay.ts`** to the interfaces above, with no imports from other cowatch modules.
- [ ] **Step 4: Run them and see them pass.** Same command, expecting PASS.
- [ ] **Step 5: Commit.** `git add web/src/lib/cowatch/overlay.* && git commit -m "Cowatch: the overlay a mesh peer keeps of the others, pure"`

### Task 2: `picker.ts`, which blocks to ask of whom (pure)

**Files:**
- Create: `web/src/lib/cowatch/picker.ts`
- Test: `web/src/lib/cowatch/picker.spec.ts`

**Interfaces:**
- Produces:
  - `const URGENT = 3, CRITICAL = 2, SOON = 1, LATER = 0`; `type Priority = 0 | 1 | 2 | 3`
  - `windows(o: { bitrate: number; buffered: number }): { critical: number; soon: number }`, in pieces of
    `PIECE = 1 << 20`. `bitrate` is in bytes/s (0 if unknown: critical 4, soon 32). Critical covers 10 s; soon covers
    60 s, at least 32 pieces, doubling while `buffered` (seconds) < 30, up to 180 s.
  - `type Holder = { id: string; weight: number; has(r: number, i: number): boolean; fetching(r: number, i: number): boolean }`
  - `weight(room: number, spare: boolean, saturated: boolean): number`
  - `order(o: { n: number; at: number; critical: number; soon: number; reach: number; urgent: ReadonlySet<number>; meta: number[]; lacks: (i: number) => boolean; holders: readonly Holder[]; tie: Uint32Array }): Generator<{ r: number; i: number; p: Priority }>`.
    It yields, in this order:
    1. `meta` pieces at SOON, or URGENT if urgent;
    2. urgent video pieces;
    3. `at` up to `at + critical` at CRITICAL, and on to `at + soon` at SOON, wrapping at `n`;
    4. the rest within `reach`, at LATER, by ascending count of holders having it, then ascending `tie[i]`.
    It only yields pieces `lacks(i)` is true for.
  - `choose(r: number, i: number, holders: readonly Holder[]): Holder | null`: the highest weight among holders that have
    the piece or are fetching it, with weight > 0.

- [ ] **Step 1: Write the failing tests** in `picker.spec.ts`:
  - `windows({ bitrate: 1e6, buffered: 60 })` → `{ critical: 10, soon: 60 }`; `buffered: 10` → soon 120; `bitrate: 1e5` → soon 32;
    the cap at 180 s.
  - `order`: with `at: 5`, urgent `{40}`, critical 2, soon 4, the first video items are `40(p3), 5(p2), 6(p2), 7(p1), 8(p1)`;
    later pieces come rarest first, and two peers with different `tie` arrays order equally rare pieces differently.
  - Review Focus 4: after `at` moves from 5 to 900 with pieces 6–9 not yet had, the first yields are 900 onwards, not 6.
  - `choose` picks a fetching holder only when no complete holder has more weight; it returns null when none has the
    piece; a spare holder at room 2 beats a saturated one at room 3 (`weight(2, true, false) = 3 > weight(3, false, true) = 1.5`).
- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/lib/cowatch/picker.spec.ts`, expecting FAIL.
- [ ] **Step 3: Implement `picker.ts`.** Export `PIECE` from here and import it in `swarm.ts` (later tasks).
- [ ] **Step 4: Run them and see them pass.** Expect PASS.
- [ ] **Step 5: Commit.** `git commit -m "Cowatch: the mesh's piece picker, pure"`

### Task 3: Protocol messages for `film/3`

**Files:**
- Create: `web/src/lib/cowatch/protocol.ts`, moving `message()`, `Welcome` (now replaced by `Hello`), `matches()`,
  `Expected`, `META`/`VIDEO` and `blockKey` out of `swarm.ts`
- Modify: `web/src/lib/cowatch/transport.ts`: `CHANNEL = 'film/3'`
- Test: `web/src/lib/cowatch/protocol.spec.ts`; update `transport.spec.ts` for the label

**Interfaces:**
- Consumes: `Nat`, `PeerInfo` (Task 1); `Priority` (Task 2); `signalBody` (transport).
- Produces:
  - `type Hello = { t: 'hello'; id: string; film: string; sizes: [number, number]; video: { type: string; name: string }; nat: Nat; capacity: number; spare: boolean; have: [string, string] }`.
    `have` is base64 bitmaps for META and VIDEO, bit `i` of byte `i >> 3` (LSB first).
  - `type Msg = Hello | { t: 'full' } | { t: 'have'; pieces: [number, number][] } | { t: 'fetching'; pieces: [number, number][] } | { t: 'req'; r: number; i: number; b: number; p: Priority } | { t: 'drop'; r: number; i: number; b: number } | { t: 'lane'; lane: string; s: SignalBody } | { t: 'pex'; peers: PeerInfo[]; failed: [string, string, number][] } | { t: 'relay'; to: string; from: string; ttl: number; s: Signal }`
    (`Signal` because relayed dials carry their link id and film).
  - `message(value: unknown): Msg`: validates every field. Sizes are capped by `MAX_META`/`MAX_FILM`; `pieces` arrays at
    4096; `pex.peers` at 64 with `neighbours` at 32; ids at 128 chars; `ttl` from 0 to 4; `p` from 0 to 3. Anything else
    throws `failure('welcome', t('cowatch.failure.invalidApp'))`.
  - `bitmap(count: number, has: (i: number) => boolean): string`, `unbitmap(b64: string, count: number): Uint8Array`
  - `matches(h: Hello, e: Expected | null): boolean`, same rule as today.

- [ ] **Step 1: Write the failing tests.** For each message kind, one valid sample round-trips through `message()`, and
  one sample with each bound exceeded throws a `ConnectionError`. `unbitmap(bitmap(13, i => i % 3 === 0), 13)` gives
  back the same pieces. A `hello` with `sizes[1] > MAX_FILM` throws.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/lib/cowatch/protocol.spec.ts`
- [ ] **Step 3: Implement `protocol.ts`** and point `swarm.ts`'s imports at it, so the current tree code still compiles and
  its tests pass.
- [ ] **Step 4: Run all the cowatch tests.** `npx vitest run src/lib/cowatch`, expecting PASS.
- [ ] **Step 5: Commit.** `git commit -m "Cowatch: film/3 protocol messages"`

### Task 4: `neighbour.ts`, one neighbour's lanes, have-map and send queue

**Files:**
- Create: `web/src/lib/cowatch/neighbour.ts`, moving the lane machinery from `swarm.ts`:
  - the child side: `Lane`, `addLane`, `openLane`, `replace`, `fromParent`'s lane handling;
  - the parent side: `kidLane`, `serve`, `servable`, `urgentElsewhere`, `nudge`.

  Both sides become symmetric: every neighbour both asks and serves.
- Test: `web/src/lib/cowatch/neighbour.spec.ts`

**Interfaces:**
- Consumes: `Link` (transport), `Msg`, `bitmap`/`unbitmap` (Task 3), `Priority` (Task 2).
- Produces:
  - `type Lane = { link: Link; owed: Set<string>; last: number; since: number; got: number; rate: number; mark: { at: number; got: number }; stuck: boolean }`
    (as in today's swarm)
  - `interface NeighbourHost { connect(remote: string, id: string, role: 'offerer' | 'answerer', publish: (s: SignalBody) => Promise<unknown>): Promise<Link>; frame(n: Neighbour, lane: Lane, b: ArrayBuffer): void; message(n: Neighbour, m: Msg): void; block(r: number, i: number, b: number, urgent: boolean): Promise<Uint8Array<ArrayBuffer>>; servable(r: number, i: number, b: number): boolean; rarity(r: number, i: number): number; urgentElsewhere(link: Link): boolean; nudge(): void; onclose(n: Neighbour): void }`
  - `class Neighbour`:
    - `constructor(readonly id: string, readonly link: Link, hello: Hello, host: NeighbourHost)`
    - `lanes: Lane[]`
    - `info: Pick<Hello, 'nat' | 'capacity' | 'spare'>`
    - `has(r: number, i: number): boolean`, `fetching(r: number, i: number): boolean`
    - `learn(m: { t: 'have' | 'fetching'; pieces: [number, number][] }): void`
    - `room(): number`: blocks across usable lanes: `Σ clamp(rate × 1 s / BLOCK, 2, 64) − owed`
    - `ask(r, i, b, p): Lane`, `drop(r, i, b): void`
    - `send(m: Msg): void` (first lane)
    - `widen(): boolean` (one more lane, up to 6)
    - `upload(lane: Link, m: Extract<Msg, { t: 'req' } | { t: 'drop' }>): void` (queues and serves on the lane it came on)
    - `idle(): boolean` (no asks queued or sending on any lane)
    - `close(): void`
  - Serving order for a lane's queue (`nextAsk(asks, servable, rarity): number`, exported for tests): highest `p`; then
    servable before not; then lowest `rarity`; then FIFO.

- [ ] **Step 1: Write the failing tests** for `nextAsk`:
  - p3 beats a servable p1;
  - between two servable p0 asks, the one with rarity 1 beats rarity 3;
  - ties stay FIFO.

  Then `Neighbour.has` from a `hello` bitmap, and `learn` adding pieces.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/lib/cowatch/neighbour.spec.ts`
- [ ] **Step 3: Implement `neighbour.ts`.**
  - Further lanes are signalled with `{t:'lane'}` over the first, as now. The dialling side opens them, starting with
    one extra lane.
  - The accepting side takes up to 5 more.
  - Keep sending via `Link.sendBlock(r, i, off, data, dropped)`, the priority gate (`host.urgentElsewhere`) and partial
    drops, all as today.
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "Cowatch: a neighbour, with lanes, have-map and a send queue in priority order"`

### Task 5: `swarm.ts` as a mesh

**Files:**
- Modify: `web/src/lib/cowatch/swarm.ts` (rewrite of the topology and scheduling; `pieces.ts` unchanged)
- Modify: `web/e2e/peer-relay.spec.ts` (rewrite for the mesh)
- Test: `web/e2e/peer-relay.spec.ts`, `web/e2e/transport.spec.ts`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces (used by Tasks 7 and 8):
  - `new Swarm(film: string, me: string, signal: (to: string, s: Signal) => Promise<unknown>, source: { meta; file } | null, ice?: () => Promise<RTCConfiguration>, expected?: Expected | null)`
  - `join(candidates: string[]): Promise<boolean>`: bootstrap; Convex-signalled dials, 3 at a time, as `attach` races
    today, both offer directions.
  - `roster(peers: { id: string; lag: number }[]): void`: who is in the room; the overlay dials from it.
  - `duration(seconds: number): void`
  - `neighbours: ReadonlyMap<string, Neighbour>`; `nat: Nat`
  - `shares(): Map<string, number>`: this peer's own share, plus every known peer's, from the overlay
  - `onisolated: () => void`: the last neighbour closed
  - Kept: `onSignal`, `read`, `piece`, `progress`, `complete`, `count`, `readyState`, `persistent`, `ready`, `onpiece`,
    `onchange`, `ondiagnostic`, `diagnostics`, `lastFailure`, `downloaded`, `uploaded`, `duplicated`, `close`
  - Removed: `attach`, `parent`, `kids`, `dropKids`, `onparentlost`, `width`
  - Test hooks: `forceNat?: Nat`, which sets `nat` before the first `hello`; `forceLimit?: number`, which overrides
    `neighbourLimit`
  - `relayed: number`: signals this peer sent or forwarded through the mesh (for the bench)

**Behaviour, from the spec, that this task owns:**
- **Links.**
  - On every new link's open, both sides send `hello`. A side at its neighbour limit, and not the dialler, answers
    `{t:'full'}` and closes.
  - The hello's `id` must equal the remote the link was made with.
  - Two links to one peer: keep the one dialled by the smaller id.
- **Relayed dials.**
  - `dial(remote, via: 'convex' | 'mesh')`. Mesh dials publish `{t:'relay', to, from: me, ttl: 4, s}` to
    `overlay.route(to, …)`.
  - A `relay` that arrives is forwarded with `ttl - 1` (never back to its sender), or, when `to === me`, handed to
    `onSignal(from, s, 'mesh')`, so the reply also goes by relay.
- **Timers.**
  - Every 250 ms, send `have` and `fetching` to all neighbours.
  - Every 5 s, send `pex` with `overlay.digest(false)`; a new neighbour gets `digest(true)`.
  - Every 1 s:
    - widen the neighbour with the most owed blocks if all its lanes are full;
    - recompute capacity, spare and `want`;
    - if below the neighbour limit, dial `overlay.candidates(…)[0]` by mesh.
  - Every 30 s, at the limit: drop the least-giving neighbour unless `overlay.onlyPath`.
  - Once complete, close the link to the source if another neighbour is connected and the source isn't this peer's only
    path.
- **NAT class.** At start, gather on a throwaway `RTCPeerConnection` with `ice()`, for at most 3 s, then
  `natClass(candidates)`.
- **Scheduling.**
  - `pump()` walks `order(…)` and asks each missing block of `choose(…)`, while holders have room. Urgent asks go
    regardless of room.
  - Hedging of quiet urgent and critical blocks onto another holder is as today's `check()`.
  - A holder's `weight(room, spare, saturated)` comes from its `hello`/`pex` info.
  - Cut-through: a block of a piece this peer is fetching is served once that block's frames are in (as `block()` does
    now).
- **Isolation.** When the last neighbour closes, `onisolated()`.

- [ ] **Step 1: Rewrite the failing e2e tests** in `peer-relay.spec.ts`. Each peer is `new Swarm(film, name, …)`, and
  the fixture routes signals by name, as now. Tests:
  - `source and two viewers: each gets exact bytes and the viewers are neighbours of each other`. Viewer B joins via A
    only; assert `B.neighbours.has('source')` within 10 s, which proves relayed signalling and peer exchange.
  - `a viewer's blocks come from another viewer when the source is slow`. Gate the source's `sendBlock` for VIDEO
    piece 2 (patch `Link.prototype` as today); B still gets piece 2 from A, which received it ungated before the gate.
  - `several joiners at once all get neighbours` (Review Focus 1). The source is forced to limit 1 (via
    `forceLimit = 1`); three viewers `join(['source', …others])` together and all
    complete.
  - `simultaneous dials leave one link` (Review Focus 5). A and B `dial` each other in the same tick; after 5 s each
    has exactly one link to the other.
  - `a memory-only neighbour serves a piece it no longer holds` (Review Focus 2). C has no disk (stub
    `navigator.storage.getDirectory` to throw, as the cache test does) and has evicted piece 0 after 200 pieces; D asks
    C only; D gets piece 0.
  - Keep, adapted: the cache tests (`incomplete, truncated and unavailable disk caches…`, `a fresh welcome revalidates…`),
    and `a partial peer forwards pieces, becomes an independent seed…` as `…a viewer keeps supplying after the source leaves`.
- [ ] **Step 2: Run them and see them fail.** Start the dev server
  (`node node_modules/vite/bin/vite.js dev --host 127.0.0.1 --port 5287 --strictPort`), then
  `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5287 npx playwright test --config <mdns-off config> peer-relay transport.spec`.
  The mdns-off config is
  `defineConfig({ testDir: '.', use: { launchOptions: { args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] } } })`
  in `e2e/`, deleted afterwards. Expect FAIL.
- [ ] **Step 3: Implement the mesh in `swarm.ts`** per the interfaces and behaviour above.
- [ ] **Step 4: Run the e2e and unit tests.** The same e2e command, plus `npx vitest run src/lib/cowatch`. Expect PASS.
- [ ] **Step 5: Commit.** `git commit -m "Cowatch: the swarm as a mesh of neighbours, with relayed signalling and peer exchange"`

### Task 6: Convex, without the tree

**Files:**
- Modify: `web/convex/cowatch.ts`, `web/convex/schema.ts`, `web/convex/cowatchRules.ts` (drop `MAX_KIDS`)
- Delete: `web/src/lib/cowatch/tree.ts`, `tree.spec.ts`
- Test: `web/src/lib/cowatch/backend.spec.ts`

**Interfaces:**
- Produces:
  - `watching: mutation({ ...auth, film: v.string() })`: sets `film` and `unreachable: false` on the peer, if online and
    `room.film.id === film`. Called once per film.
  - `clearTreeFields: internalMutation({})`: unsets `parent`, `have`, `seed` and `persistent` on every `cowatchPeers` row.
  - Removed: `setParent`, `have`.
  - `setUnreachable` loses its seed guard and the `parent` patch.
  - `offline()` stops touching `parent`/`have`/`seed`/`persistent` and children.
  - `putOn` stops writing `parent`/`have`/`seed`/`persistent`.
- Schema: `parent`, `have`, `seed` and `persistent` stay `v.optional` and unwritten. A comment says they go in the
  follow-up deploy.

- [ ] **Step 1: Write the failing tests** in `backend.spec.ts`:
  - delete the `setParent`/`have` cases;
  - add `watching sets the film and clears unreachable`, `watching another film is ignored`, and
    `clearTreeFields unsets the old fields`.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/lib/cowatch/backend.spec.ts`
- [ ] **Step 3: Implement.** Also run `npx tsc --noEmit -p convex/tsconfig.json`.
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "Cowatch: Convex no longer keeps a tree; a peer says once which film it watches"`

### Task 7: Session and roster on the mesh

**Files:**
- Modify: `web/src/lib/cowatch/session.svelte.ts`, `peer-status.ts` (+ `peer-status.spec.ts`), `Chat.svelte`,
  `CowatchView.svelte`
- Modify: `web/src/lib/i18n/messages/*.json` and `messages/sources/*.json`. Delete keys left unused:
  `cowatch.chat.via`, `cowatch.failure.publishFilm`, `cowatch.failure.restoreFilm`, `cowatch.failure.parentRejected`,
  `cowatch.peerThroughYou`, `cowatch.peerCannotProvide`, `cowatch.peerBusy`, and any other that `grep` shows unused.

**Interfaces:**
- Consumes: `Swarm` (Task 5), `api.cowatch.watching` (Task 6).
- Produces: `peerStatus(peer, film, share: number | undefined): string`. "Full seed" when `share === 1`, "cached N%"
  otherwise.

**Session behaviour:**
- **Starting a film.** `changeFilm` makes `new Swarm(f.id, this.me!, …)` and calls `watching` once.
- **Room updates.**
  - Each room update calls `swarm.roster(...)`.
  - If the swarm has no neighbours, call `attach()`. `attach()` builds the bootstrap candidates: online peers with
    `film === f.id`, not unreachable, not me; the source first, the rest shuffled. Then `swarm.join(candidates)`.
    - On `false`: `setUnreachable(true)` and `link = 'unreachable'`, as now.
    - On `true`: `link = 'connected'`.
- **`swarm.onisolated`:** re-`attach()` after 2 s, doubling to 30 s, reset when a neighbour connects.
- **Video duration.** Once the video's metadata has loaded, call `swarm.duration(video.duration)`.
- **Removed:** `advertise`, `restorePresence`, `independent`, `availabilityTimer`, the heartbeat's advertise.
- **`sourceAway`:** true when no online peer with the film is the source, and `swarm.shares()` has no `1` for an online peer.
- **Roster.** `Chat.svelte` drops `via`; the roster gets shares from a `session.shares` `$state` refreshed on `onpiece`
  and every 5 s.

- [ ] **Step 1: Update `peer-status.spec.ts`** for the `share` argument; it fails.
- [ ] **Step 2: Run it and see it fail.** `npx vitest run src/lib/cowatch/peer-status.spec.ts`
- [ ] **Step 3: Implement**, delete the unused keys from every catalogue and source, and run
  `node --import tsx scripts/check-catalogue.ts <code>` for each changed language. It must report 0 problems.
- [ ] **Step 4: Run the checks.** `npm test && npm run check`, expecting PASS with no errors.
- [ ] **Step 5: Commit.** `git commit -m "Cowatch: the session bootstraps into the mesh; the roster shows shares from peer exchange"`

### Task 8: The bench for the mesh, and the targets

**Files:**
- Modify: `web/scripts/cowatch-bench.ts`

**Changes:**
- **Peers.** `--peers "src@local[up=30] a@remote b@local[nat=symmetric]"`: no `<parent`; the first peer has the file.
  The local `Swarm` type gains `join`, `roster`, `forceNat`, `neighbours` and `shares`.
- **Joining.**
  - Each viewer `join`s through bootstrap candidates (the source, then the earlier peers).
  - The bench calls `roster()` on every page with all names.
- **Symmetric pairs.** The proxy drops every packet whose owner and viewer are both `nat=symmetric`, and the bench sets
  `forceNat`.
- **Counting.** The page's `signal` binding counts Convex-routed signals per peer; the bench reads relayed counts from
  `swarm.relayed` (Task 5).
- **Summary.** Per peer: rate, completion, stalls, duplicates, upload Mbit/s and share of capacity, Convex signals.

- [ ] **Step 1: Implement**, then `npx tsc --noEmit -p tsconfig.scripts.json`, expecting no errors.
- [ ] **Step 2: Run the spec's scenarios** (commands as in the spec's table, `--mb 128`), each passing its target:
  - `share3`: `--peers "src@local[up=30] a@local[up=30] b@local[up=30] c@local[up=30]" --net rtt=60 --bitrate 6 --seconds 45`,
    each viewer ≥ 20 Mbit/s, 0 stalls.
  - Uneven uplinks: `src@local[up=10] big@local[up=100] w1@local[up=2] w2@local[up=2] w3@local[up=2] w4@local[up=2]`,
    `--bitrate 6`. 0 stalls; source upload ≥ 90% of 10 Mbit/s.
  - Reachability: `src@local a@local s1@local[nat=symmetric] s2@local[nat=symmetric]`. Both symmetric viewers complete;
    the proxy forwarded nothing between s1 and s2.
  - 30 peers: 15 `@local`, 15 `@remote` (`--remote jmzbook`), `--net rtt=60`, uplinks 2–50. All complete; Convex signals ≤ 1
    bootstrap (one successful dial's signals) per peer.
  - Churn: `--leave src@50% --rejoin a@60s`. Add these two flags, which close or re-create a peer's swarm. The
    rest complete; `a` bootstraps once and keeps its cache.
  - Regressions: `clean`, `bottleneck`, `loss`, `chain` from the existing matrix, no worse than the numbers in the lanes
    commit (`b5f7eb8`).
- [ ] **Step 3: Commit.** `git commit -m "Cowatch bench: mesh peers, symmetric NATs, churn, Convex signal counts"`

### Task 9: Full verification

- [ ] **Step 1: Unit tests and checks.** `cd web && npm test && npm run check`, expecting all to pass with 0 errors.
- [ ] **Step 2: e2e.** `peer-relay`, `transport.spec` and `cowatch.spec` with the mdns-off config against a dev server
  and the local Convex backend.
  - In `cowatch.spec.ts`, replace `no peer passes a film to more than four others…` with
    `everyone gets the film when some pairs can't connect`. One guest's page blocks offers to another (`addInitScript`
    making `createOffer` throw for that pair), and both still play.
  - The only failures allowed are the four that fail on `HEAD` here: `a guest gets the film…`, `theater is local…`,
    `a guest who can only connect through a relay…`, `the chat cycles…`.
- [ ] **Step 3: Pipeline check.** `./deploy --test` is untouched by this branch; skip unless `learnsubs/` changed.
- [ ] **Step 4: Tell the user it's ready to commit and push.** After it deploys, they run
  `npx convex run --prod cowatch:clearTreeFields`, and then the follow-up commit that deletes the four fields from the
  schema.
