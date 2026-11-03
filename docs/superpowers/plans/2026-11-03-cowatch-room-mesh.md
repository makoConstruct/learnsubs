# Cowatch Room Mesh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move a cowatch session's chat, presence, status, film, playback and control off Convex onto a signed peer-to-peer room mesh, leaving Convex only what a peer needs to get connected.

**Architecture:** Pure modules (`room/wire.ts`, `room/state.ts`, `room/graph.ts`) hold the format and the merge rules. `room/links.ts` keeps room neighbours on `Link` connections that carry no film. The session builds the `Room` and chat its components already read from room state, and moves over one kind of state per task, so the app works after each task. Convex shrinks last.

**Tech Stack:** TypeScript, Svelte 5, Convex, WebRTC, WebCrypto Ed25519, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-03-cowatch-room-mesh-design.md`

## Global Constraints

- Mesh only; the tree is already gone. Hard cutover: no compatibility flags, the film protocol becomes `film/8`.
- Never push to main or run `./deploy`. Commit on the branch; the user pushes. Env var and secret changes are the user's commands, stated exactly.
- New rooms keep existing constants: `STALE_MS` 40 s, `START_DELAY` 250 ms, `FUTURE_MS` 1 s, `KEEP_MS`, `KEEP_SESSIONS`, `CHAT_SHOWN` 300, chat text at most 500 characters.
- Peer limits: chat at least 500 ms apart, status 1/s; a grant under 1 s after its author's previous counted one does not count; grant log keeps root grants, the latest 256 that count, and the latest 64 that do not; film and playback keep their last 2 per author and 8 overall; chat at most 150 per author. Film and playback rates (1/s and 4/s) are limited per link in links.ts.
- Door list: 3 holders (lowest keys), refresh every 5 min with 30 s jitter, rows seen in the last 12.5 min, at most 16 returned.
- About 3 room neighbours; status every 15 s and on change.
- No new translatable text without showing the user the exact English first. Removed messages are removed from all 77 catalogues and `messages/sources/`; `node --import tsx scripts/check-catalogue.ts <code>` stays at 0 problems.
- Match the surrounding terse style. `cowatch.spec`, `peer-relay.spec` run with `E2E_SLOW=1`, one test at a time. Say how long anything over 2 minutes takes and ask first.
- e2e setup, from `web/`: `scripts/convex-local up`, then `env $(scripts/convex-local urls) npx vite dev --host 127.0.0.1 --port 5173`, then `env $(scripts/convex-local urls) PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test <file>:<line>`.
- Temporary output goes in `/Users/jmz/git/learnsubs/work/room-mesh/`.

## Review Focus

1. **A grant and the command it allows arrive in the wrong order** (a new controller presses pause at once, on another path): the pause must still apply. Test in Task 2.
2. **A tab reloads, or its key or saved state is unavailable** (private window, blocked IndexedDB): the person rejoins and everything still works, without history. Tests in Tasks 5 and 9.
3. **The only person with the film's source leaves and returns, or the film changes while someone is joining**: room state and links survive and the film swarm follows. Test in Task 10.
4. **A forged, malformed or oversized record from a neighbour**: dropped, never shown, the session and link unharmed. Tests in Tasks 1, 2 and 4, end to end in Task 10.
5. **A chat-only room**: someone joins a room with no film on and can talk and see who's here. Test in Task 8.

**Convex assumptions, checked 2026-11-03 against the local backend (convex 1.46.0):**

- **An action can sign with Ed25519 in the default runtime; no `"use node"`.** An action generated a key, exported and re-imported it as a JWK and signed: 64-byte signature, verifies. `wire.ts` itself also loads and signs, packs, unpacks and verifies in an action. Task 6 stands.
- **An idle subscription costs no function calls.** One subscription open for 120 s with `npx convex logs --success` watching: 1 execution at the start, none in the idle time. A write to another `to` on the same index didn't rerun it either; a write to its own `to` did, once, so the log would have shown any. This is the local backend's log; that cloud bills the same is from Convex's stated model (a call is a function execution), not measured. A dropped websocket or a deploy reruns subscriptions. Task 7 stands: every peer keeps its inbox.
- **Removing a field while a row holds it is refused.** `Schema validation failed ... Object contains extra field`, and nothing is pushed. Removing only an index with the row present passes; removing the field once no row holds it passes; dropping a whole table with a row in it passes. So `wipe` goes first, in its own deploy: Task 11 says how.

---

### Task 1: Branch, Convex assumptions, record format

**Files:**
- Create: `web/src/lib/cowatch/room/wire.ts`, `web/src/lib/cowatch/room/wire.spec.ts`

**Interfaces:**
- Produces, used by all later tasks:

```ts
export type Key = string; // base64url of the raw 32-byte public key
export type Body =
	| { kind: 'chat'; film?: string; t?: number; text: string } // film: filmRef(id)
	| { kind: 'status'; lag: number; joining: boolean; unreachable: boolean; relay: boolean; leaving: boolean; wait?: number | null; film?: string; neighbours: Key[] }
	| { kind: 'look'; name: string; hue: number; angle: number }
	| { kind: 'film'; id: string; title: string; name?: string; size: number; type: string; fp?: string; duration: number; source: Key; paused: boolean; pos: number; rate: number }
	| { kind: 'playback'; paused: boolean; pos: number; rate: number; seek: boolean; start: number }
	| { kind: 'grant'; subject: Key | null; on: boolean } // subject null: `everyone`
	| { kind: 'signal'; to: Key; signal: string }; // JSON of a Signal (webrtc.ts)
export type Rec = { author: Key; seq: number; at: number; body: Body; sig: Uint8Array };
export type Sync = { kind: 'sync'; chat: [Key, number][] };
export const filmRef: (id: string) => string; // first 8 characters
export const roomHash: (token: string) => Promise<Uint8Array>;
export const newKeys: () => Promise<{ pair: CryptoKeyPair; key: Key }>;
export const sign: (room: Uint8Array, signer: CryptoKey, r: Omit<Rec, 'sig'>) => Promise<Rec>;
export const verify: (room: Uint8Array, r: Rec) => Promise<boolean>;
/** One per link and direction pair: each key crosses once, then is an index. */
export class Packer { pack(m: Rec | Sync): Uint8Array<ArrayBuffer>; unpack(b: ArrayBuffer): Rec | Sync | null; }
```

- [ ] **Step 1: Commit what's outstanding and branch.** With the user's OK, commit the tree removal and the spec on `main` as separate commits (not pushed), then `git switch -c cowatch/room-mesh`.

- [ ] **Step 2: Confirm the three Convex assumptions against the local backend, using a temporary `convex/zzprobe.ts`, removed afterwards.**
  - An action can sign with Ed25519 (`crypto.subtle.sign`; mutations refuse). If not, the action uses `"use node"`; change `attest` in Task 6 accordingly.
  - An idle subscription: count `npx convex` log lines or the dashboard's function calls over 2 minutes with a subscription open and nothing changing. If it costs calls, only door holders and peers with no neighbours keep a signal inbox open (Task 7).
  - Remove a field and an index from a table holding rows that have that field, and push. Record whether it's refused; Task 11's deploy order depends on it.

  Write the three answers at the top of this plan under Review Focus, and fix Tasks 6, 7 and 11 if an answer differs.

- [ ] **Step 3: Write the failing tests in `wire.spec.ts`.**
  - `every kind round-trips through a Packer pair`, for one representative of each `Body` and for `Sync`, with `expect(b.unpack(a.pack(r))).toEqual(r)`.
  - `the second record of an author is 31 bytes shorter than the first`.
  - `a chat record of 40 ASCII characters is under 130 bytes`, the second by that author.
  - `verify rejects a changed byte of body, seq, at or author, and a record signed for another room`.
  - `unpack returns null, never throws, on: empty, truncated at every length, unknown type, index past the table, text over 500 characters, a key of the wrong length, a varint past 8 bytes, trailing bytes`.
  - `the first byte is never 0 or PACKED (0x70)`, because `Link` routes those.

- [ ] **Step 4: Run them to see them fail.** `cd web && npx vitest run src/lib/cowatch/room/wire.spec.ts`. Expected: FAIL, module not found.

- [ ] **Step 5: Implement `wire.ts`.** Layout per spec: `type | author | seq | at | body | sig (64)`. Type bytes start at 1. Author: varint index, with the top of the type byte saying a full 32-byte key follows and takes the next index. Signature input: type, full 32-byte author, varint seq, f64 at, packed body with keys in full, room hash. `roomHash` is SHA-256 of `learnsubs cowatch room\0` and the token. Follow `pack`/`unpack` in `protocol.ts` for varints.

- [ ] **Step 6: Run them to see them pass.** Same command. Expected: PASS.

- [ ] **Step 7: Commit.** `git add web/src/lib/cowatch/room/wire*.ts && git commit -m "Cowatch room mesh: signed records in a packed format"`

### Task 2: Room state

**Files:**
- Create: `web/src/lib/cowatch/room/state.ts`, `web/src/lib/cowatch/room/state.spec.ts`

**Interfaces:**
- Consumes: `Rec`, `Key`, `Sync` from Task 1.
- Produces:

```ts
export type PeerView = { _id: Key; name: string; hue: number; angle: number; control: boolean; online: true; film?: string; unreachable: boolean; joining: boolean; lag: number; readyAt?: number | null; relay?: true };
export type RoomView = { film?: { id: string; title: string; name?: string; size: number; type: string; fp?: string; duration: number; source: Key }; paused: boolean; pos: number; at: number; rate: number; epoch: number; ctrlTs: number; acted?: { peer: Key; at: number }; everyone?: boolean; peers: PeerView[]; gone: { _id: Key; name: string; hue: number; angle: number }[] };
export type ChatMsg = { _id: string; at: number; peer: Key; text: string; film?: string; t?: number };
export class RoomState {
	constructor(o: { root: Key; me: Key; now: () => number });
	/** True if it's new and valid: forward it. False: drop. Records waiting on a grant are held and return false until then. */
	apply(r: Rec): boolean;
	/** Held records that a later grant made valid, as applied since the last call: forward these too. */
	released(): Rec[];
	view(): RoomView;
	chat(): ChatMsg[];
	hasControl(key: Key, at?: number): boolean;
	/** Peers silent for STALE_MS go; returns those that went without a goodbye. */
	expire(): Key[];
	/** Everything a newly opened link gets, but chat. */
	snapshot(): Rec[];
	vector(): Sync;
	missing(theirs: Sync): Rec[];
	/** For saving and restoring (store.ts): every record held. */
	records(): Rec[];
}
```

- [ ] **Step 1: Write the failing tests.**
  - `chat`: dedupes by author and sequence, keeps arrival order but sorts older records when given a batch through `missing`, keeps the latest 300, rejects a record under 500 ms after the author's previous by `at`.
  - `status and look`: newest per author wins; a peer silent past `STALE_MS` leaves `peers` and shows in `gone` while a kept message of theirs needs its look; a `leaving` status removes it at once.
  - `grant replay gives the same controllers in every arrival order`: permute a log of root grant, grant, revoke, `everyone` on and off, and assert equal `hasControl` for all.
  - `a statement from someone without control at its timestamp doesn't count`; `a revocation leaving nobody with control is ignored`; `turning everyone off leaves its signer with control`.
  - `a pause signed by a new controller, arriving before its grant, is held and applies once the grant comes` (Review Focus 1), and shows in `released()`. `a held record is dropped after 30 s; at most 64 are held`.
  - `film and playback: latest at wins, then higher key; stamped over FUTURE_MS ahead is dropped; a seek or film sets epoch to its at; playback from a non-controller is dropped; a play starts at start`.
  - `missing returns only chat past their vector`.

- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/lib/cowatch/room/state.spec.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `RoomState`.** Signatures are verified by `links.ts` before `apply`, so this stays synchronous and pure. Replay: sort the log by `at`, then author key bytes, then `seq`; a root-authored record always counts. Cache by log length.

- [ ] **Step 4: Run them to see them pass.** Same command. Expected: PASS.

- [ ] **Step 5: Commit.** `git add web/src/lib/cowatch/room/state*.ts && git commit -m "Cowatch room mesh: room state, its merge rules and grant replay"`

### Task 3: Graph decisions

**Files:**
- Create: `web/src/lib/cowatch/room/graph.ts`, `web/src/lib/cowatch/room/graph.spec.ts`

**Interfaces:**
- Produces:

```ts
export type Graph = Map<Key, Key[]>; // from status records, undirected once read
export const NEIGHBOURS = 3, DOOR_HOLDERS = 3;
export function doorHolders(present: Key[]): Key[];
/** A peer this one should dial so no single peer or link's loss splits the graph, or null. `failed`: pairs known not to connect. */
export function repair(g: Graph, me: Key, failed: (a: Key, b: Key) => boolean): Key | null;
/** A neighbour this one should drop: it has more than NEIGHBOURS, and the graph stays whole without that link. */
export function surplus(g: Graph, me: Key): Key | null;
/** Silence worth asking Convex about at once: at least 2, and at least a quarter of those known. */
export const suspicious: (silent: number, known: number) => boolean;
```

- [ ] **Step 1: Write the failing tests.**
  - `doorHolders`: the 3 lowest, fewer if fewer.
  - `repair`: null on a ring and on a 2-connected graph; on a line a-b-c only the lowest key on the smaller side of the weak spot gets a non-null answer, and every other peer gets null; skips failed pairs and picks the next lowest; null when every pair across has failed.
  - `surplus`: null at 3 neighbours; never returns a link whose removal creates a bridge or cut vertex; the two ends of a link can't both choose it (higher-keyed end chooses).
  - `suspicious(1, 2)` false, `(2, 8)` true, `(2, 20)` false.

- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/lib/cowatch/room/graph.spec.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Tarjan's articulation points and bridges over the graph as `Map`. With fewer than 3 peers, a single link is fine: `repair` returns null at 2 peers.

- [ ] **Step 4: Run them to see them pass.** Same command. Expected: PASS.

- [ ] **Step 5: Commit.** `git add web/src/lib/cowatch/room/graph*.ts && git commit -m "Cowatch room mesh: which links keep it whole"`

### Task 4: Room links

**Files:**
- Create: `web/src/lib/cowatch/room/links.ts`, `web/src/lib/cowatch/room/links.spec.ts`
- Modify: `web/src/lib/cowatch/transport.ts` (channel label as a constructor option defaulting to `CHANNEL`; `channel()` checks it)

**Interfaces:**
- Consumes: Tasks 1-3; `Link` (transport.ts); `Signal`, `SignalBody` (webrtc.ts).
- Produces:

```ts
export const ROOM_CHANNEL = 'room/1';
export type RoomLinksHost = {
	me: Key; room: Uint8Array; state: RoomState; signer: CryptoKey;
	/** A new Link to `remote`, with signals going through `send`. Injected so tests use fakes. */
	make(remote: Key, id: string, role: 'offerer' | 'answerer', send: (s: SignalBody) => Promise<unknown>): Promise<Link>;
	/** Through Convex, for a peer with no path over the mesh; signed by the caller. */
	convexSignal(to: Key, signal: Rec): Promise<unknown>;
	/** Refresh this peer's row; returns the door list. */
	door(): Promise<Key[]>;
	changed(): void; // room state changed
	filmSignal(from: Key, s: Signal): void;
};
export class RoomLinks {
	constructor(host: RoomLinksHost);
	readonly neighbours: ReadonlySet<Key>;
	/** Dial these through Convex until one answers: joining. */
	bootstrap(peers: Key[]): Promise<boolean>;
	/** Sign and send a new record of this peer's: applied here, then flooded. */
	publish(body: Body): Promise<void>;
	/** A film signal for a peer, along the known graph; throws if there's no route. */
	sendFilmSignal(to: Key, s: Signal): Promise<void>;
	/** A signed signal from Convex's inbox. */
	onConvexSignal(from: Key, r: Rec): void;
	close(): void;
}
```

- [ ] **Step 1: Write the failing tests with fake `Link`s joined in memory, and fake timers.**
  - `a record floods to every peer once, not back the way it came`, on a 5-peer ring, counting sends.
  - `a link opening sends snapshot and vector; the other side fills the gap in chat`.
  - `a record with a bad signature isn't applied or forwarded, and the link stays open`.
  - `malformed bytes are dropped and the link stays open` (Review Focus 4).
  - `a neighbour over its byte budget, three times in a minute, is disconnected and not redialled for 10 minutes`. Budget: a bucket of 256 KiB refilling at 32 KiB/s.
  - `a relayed signal reaches a non-neighbour along the graph and isn't flooded; a second sight of it, or one over 30 s old by its signed at, is dropped`; `an unsigned or wrongly signed offer is dropped`.
  - `a door holder refreshes every 5 minutes with jitter and dials an unknown peer it returns; others don't refresh`.
  - `a peer with no neighbours, or with suspicious silence, refreshes at once with backoff, even if not a holder`.
  - `repair dials what graph.ts says; surplus drops what graph.ts says`.
  - `status goes out every 15 s and at once on change, at most 1 per second`.

- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/lib/cowatch/room/links.spec.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `RoomLinks`.** One `Packer` per link. Verify with `verify` before `state.apply`; forward on true, and forward `state.released()` after each. Flood queue is per-link and in order, because verifying is async and a link's keys must stay in sequence. Routes use `Graph` from status records, shortest path. Pack at the point of send, in order, and close the link if a send fails, as a packed frame not delivered puts the key tables out of step. Close a link whose key table passes 1,024 entries. Dedupe by author and sequence, never raw bytes.

- [ ] **Step 4: Run them to see them pass.** Same command, then `npx vitest run src/lib/cowatch/transport` for the label change. Expected: PASS.

- [ ] **Step 5: Commit.** `git add web/src/lib/cowatch/room web/src/lib/cowatch/transport.ts && git commit -m "Cowatch room mesh: links that flood records, sync and stay whole"`

### Task 5: Keys and saved state in the browser

**Files:**
- Create: `web/src/lib/cowatch/room/store.ts`, `web/src/lib/cowatch/room/store.spec.ts`

**Interfaces:**
- Produces:

```ts
/** The key this browser holds for a session, made if new. Memory-only without IndexedDB. */
export function keysFor(token: string, tab: string): Promise<{ pair: CryptoKeyPair; key: Key }>;
/** A sequence number: above the last and at least Date.now(), so a reload or lost storage can't reuse one. */
export function nextSeq(): number;
export function saveState(token: string, records: Rec[]): Promise<void>;
export function loadState(token: string): Promise<Rec[]>;
/** Holds a Web Lock on this session's key until released; false if another tab has it. */
export function holdTab(token: string, key: Key): Promise<(() => void) | false>;
```

- [ ] **Step 1: Write the failing tests** with `fake-indexeddb` if already a dev dependency; otherwise an injected store interface, as a new dependency isn't warranted.
  - `the same token gets the same key`.
  - `nextSeq rises every call, and is at least Date.now()`.
  - `a key isn't extractable`.
  - `records saved are loaded and still verify`.
  - `only the last KEEP_SESSIONS sessions are kept`.
  - `with IndexedDB throwing, keysFor still returns a working key, and saving and loading do nothing` (Review Focus 2).

- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/lib/cowatch/room/store.spec.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Database `learnsubs-cowatch`, separate from `saveas.ts`'s. Save at most once per 5 s and on `pagehide`, called from the session.

- [ ] **Step 4: Run them to see them pass.** Same command. Expected: PASS.

- [ ] **Step 5: Commit.** `git add web/src/lib/cowatch/room/store* && git commit -m "Cowatch room mesh: keys and saved state in the browser"`

### Task 6: Convex keeps a door

Additive: the old functions stay until Task 11.

**Files:**
- Modify: `web/convex/schema.ts`, `web/convex/cowatch.ts`, `web/convex/cowatch.spec.ts`, `web/src/lib/cowatch/backend.spec.ts`

**Interfaces:**
- Produces:
  - `cowatchPeers` gains `key: v.optional(v.string())` and `seen: v.optional(v.number())`, index `by_room_key`, `by_room_seen`.
  - `create`, `join` and `rejoin` take `key`, and return `{ peer: Id<'cowatchPeers'>; root: Key; control: boolean; everyone: boolean; door: Key[] }`.
  - `room` returns each peer's `_id` as its key. `signal`'s `to` is a key; `signals` returns `from` as a key.
  - `door` mutation: args `auth`; sets `seen`; returns the list (seen in the last 12.5 min, newest first, at most 16, not the caller).
  - `attest` action: args `{ ...auth, token, as: proof }`; returns a grant `Rec` as base64 of its packed bytes, or null if `trusted()` says no. It signs with `COWATCH_SIGNING_JWK`.
  - `exists` query: args `{ token }`; returns a boolean.
  - `leaveBeacon` and `leaveNow` clear `seen`.

- [ ] **Step 1: Write the failing tests in `convex/cowatch.spec.ts`,** with a test key in `process.env.COWATCH_SIGNING_JWK`.
  - `join returns root, and door lists peers seen recently, newest first, at most 16`.
  - `a row not refreshed for 12.5 minutes leaves the list; leaving removes it at once`.
  - `door refuses a wrong secret`.
  - `attest gives the starter a grant that verifies against root, for their key and this room; refuses others; refuses a wrong secret`.
  - `signal finds its recipient by key within the room, not in another room`.
  - `exists is true for a room, false otherwise`.

- [ ] **Step 2: Run them to see them fail.** `npx vitest run convex/cowatch.spec.ts`. Expected: FAIL on the new cases.

- [ ] **Step 3: Implement it.** `root` is the JWK's `x`. Import `wire.ts` for the grant's bytes; it must stay free of browser-only imports. Set the local key: generate with `node -e "crypto.subtle.generateKey('Ed25519',true,['sign','verify']).then(k=>crypto.subtle.exportKey('jwk',k.privateKey)).then(j=>console.log(JSON.stringify(j)))"`, and `scripts/convex-local env set COWATCH_SIGNING_JWK '<that JSON>'`.

- [ ] **Step 4: Run them to see them pass.** `npx vitest run convex/cowatch.spec.ts src/lib/cowatch/backend.spec.ts && npm run check`. Expected: PASS, 0 errors.

- [ ] **Step 5: Commit.** `git add web/convex web/src/lib/cowatch/backend.spec.ts && git commit -m "Cowatch: a door list, and grants Convex signs"`

### Task 7: Sessions connect over room links

**Files:**
- Modify: `web/src/lib/cowatch/session.svelte.ts`, `web/src/lib/cowatch/network.ts`, `web/src/lib/cowatch/mesh-network.svelte.ts`, `web/src/lib/cowatch/signals.ts`, `web/src/lib/cowatch/swarm.ts` (`film/8` on `CHANNEL` in `transport.ts`)
- Test: `web/e2e/cowatch.spec.ts`

**Interfaces:**
- Consumes: `RoomLinks`, `RoomState`, `keysFor`, Task 6's returns.
- Produces: `Session.me` is a `Key`; `Session.auth()` still gives the row id and secret for Convex; `Session.links: RoomLinks | null`; `Session.state: RoomState | null`. A film swarm's `SignalFn` is `links.sendFilmSignal`, falling back to Convex when `links.neighbours` is empty.

- [ ] **Step 1: Write the failing e2e test,** after `a guest gets the whole film` in `e2e/cowatch.spec.ts`: `room links connect before any film, and a film dial sends no Convex signal`. Two peers join; expect `session.links.neighbours.size` 1 on both with no film on; count `cowatchSignals` rows written by watching Convex function calls on the page (wrap `client.mutation` in an `addInitScript` counter); put a film on; the guest gets it; the `signal` count doesn't rise from that point.

- [ ] **Step 2: Run it to see it fail.** `E2E_SLOW=1` with the setup in Global Constraints and `e2e/cowatch.spec.ts:<line>`. Expected: FAIL, `links` undefined.

- [ ] **Step 3: Wire it in.** In `begin`: `keysFor`, `holdTab`, then `RoomState` and `RoomLinks`, bootstrapping from `door`, restoring `loadState`. Signals in the Convex inbox are signed `Rec`s of kind `signal`: `SignalInbox` hands room ones to `onConvexSignal`, and film ones to the swarm as now. Room links use `getIce`'s STUN by default, with relays as the film's second attempt does. Bump `CHANNEL` to `film/8`. Everything else still comes from Convex.

- [ ] **Step 4: Run it to see it pass, and check nothing else moved.** Same e2e command, then `e2e/cowatch.spec.ts:138`, then `npm run check && npm test`. Expected: PASS, 0 errors.

- [ ] **Step 5: Commit.** `git add web && git commit -m "Cowatch: sessions connect over room links, and film dials go through them"`

### Task 8: Chat moves over

**Files:**
- Modify: `web/src/lib/cowatch/session.svelte.ts`, `web/src/lib/cowatch/Chat.svelte`
- Test: `web/e2e/cowatch.spec.ts`

**Interfaces:**
- Consumes: `RoomLinks.publish`, `RoomState.chat`, `filmRef`.
- Produces: `Session.say` publishes a `chat` record and throws the `error.cowatch.tooQuick` error locally when under 500 ms. `Session.chat` comes from `state.chat()`. Text is clipped to 500 characters, then `toWellFormed()`, before signing. `Chat.svelte:273` compares `m.film` with `filmRef(session.film.id)`.

- [ ] **Step 1: Write the failing e2e tests.**
  - `people can chat with no film on` (Review Focus 5): two peers, no film; a message from each shows on both.
  - `chat survives a reload`: Ana chats, reloads, still sees the messages, and later ones from Bo.
  - `a newcomer sees what's been said`.
  - Existing `cowatch.spec.ts:138` keeps its film-time assertions.
  - Each of these counts Convex calls with the `addInitScript` wrapper from Task 7, and expects none to `cowatch:say` or `cowatch:chat`. That's what fails today, as Convex chat already does the rest.

- [ ] **Step 2: Run them to see them fail.** Each by `file:line`. Expected: FAIL on the call counts.

- [ ] **Step 3: Implement it.** Remove `followChat`, `chatCut`, `CHAT_LIVE*` and the `say` and `chat` calls from the session.

- [ ] **Step 4: Run them to see them pass.** Same commands, then `npm run check`. Expected: PASS, 0 errors.

- [ ] **Step 5: Commit.** `git add web && git commit -m "Cowatch: chat goes over the room mesh"`

### Task 9: Presence and status move over

**Files:**
- Modify: `web/src/lib/cowatch/session.svelte.ts`, `web/src/lib/cowatch/mesh-network.svelte.ts`, `web/src/lib/cowatch/network.ts`, `web/src/lib/cowatch/SessionBar.svelte`
- Test: `web/e2e/cowatch.spec.ts`, `web/e2e/peer-relay.spec.ts`

**Interfaces:**
- Consumes: `RoomState.view`, `holdTab`.
- Produces: `Session.room`'s `peers` and `gone` come from `state.view()`; the rest of `Room` still comes from the `room` query. `Session.report`, `mark` and `announce` publish `status`. `rename` publishes `look`. A brought relay is the status's `relay` flag; `bring` still writes the row.

- [ ] **Step 1: Write the failing e2e tests.**
  - `a tab that closes without saying goodbye leaves the room's list after STALE_MS`.
  - `a tab that closes normally leaves at once`.
  - `a rename shows on everyone, and on past messages`.
  - `a second tab of the same browser joins as a new person` (Web Locks instead of presence), and `a reload keeps the same person`.
  - `in a private context with IndexedDB blocked, a peer joins, chats and is listed` (Review Focus 2).
  - Each expects no calls to `cowatch:heartbeat`, `cowatch:status`, `cowatch:watching`, `cowatch:setUnreachable` or `cowatch:rename`, which is what fails today where the behaviour already holds.

- [ ] **Step 2: Run them to see them fail.** Each by `file:line`. Expected: FAIL.

- [ ] **Step 3: Implement it.** Remove the `heartbeat` interval, `status` and `watching` calls, `setUnreachable`, and the "marked gone: come back" branch in `update`. `update` now also runs on `links.changed`, coalesced in a microtask. Door holders start the door refresh here (`RoomLinks`). A peer bringing a relay refreshes its row on the same schedule, even if it isn't a holder, so `relays` finds it.

- [ ] **Step 4: Run them to see them pass.** Same commands, then `e2e/peer-relay.spec.ts` one test by `-g`, `npm run check && npm test`. Expected: PASS, 0 errors.

- [ ] **Step 5: Commit.** `git add web && git commit -m "Cowatch: who's here and how they're doing go over the room mesh"`

### Task 10: Film, playback and control move over

**Files:**
- Modify: `web/src/lib/cowatch/session.svelte.ts`, `web/src/lib/cowatch/CowatchView.svelte`, `web/src/lib/cowatch/SessionBar.svelte`, `web/src/lib/cowatch/Chat.svelte`
- Test: `web/e2e/cowatch.spec.ts`

**Interfaces:**
- Consumes: `attest`, `exists`, `RoomLinks.publish`, `RoomState.hasControl`.
- Produces: `Session.room` is `state.view()` entirely. `putOn` publishes `film`; `control` publishes `playback`; `grant` and `everyone` publish `grant`, then save trust or the setting through Convex only when this peer is the starter. A controller by Convex's say calls `attest` at join and publishes the result. The join page uses `exists` and the existing `cowatch.view.introInvited`; the `api.cowatch.room` preview goes.

- [ ] **Step 1: Write the failing e2e tests.**
  - `a forged pause from a peer without control is ignored, and the session and link carry on` (Review Focus 4): through `page.evaluate`, sign a `playback` record as a non-controller and hand it to `links`.
  - `the source leaves and comes back while the film's on: others keep the film and room state, and it opens the file again` (Review Focus 3).
  - `a film changes while someone is joining: they end on the new film`.
  - `control given to someone works at once, without waiting for a heartbeat` and `taking it back stops them`.
  - `a starter returning on another browser gets control from Convex's grant`.
  - Existing `cowatch.spec.ts` tests at lines 190 and 278 pass unchanged.

- [ ] **Step 2: Run them to see them fail.** Each by `file:line`. Expected: FAIL.

- [ ] **Step 3: Implement it.** Own records apply locally at once, so `optimistic`, `mySeek` and the mutation's `won` path go. `clock` stays at join; remove its interval. A non-controller's own UI stays gated as now, by `state.view()`. `epoch` comparisons keep working, as it's now a timestamp.

- [ ] **Step 4: Run them to see them pass.** Same commands, then `npm run check && npm test`. Expected: PASS, 0 errors. Then say how long all of `cowatch.spec.ts` will take (about half an hour) and ask before running it.

- [ ] **Step 5: Commit.** `git add web && git commit -m "Cowatch: the film, playback and control go over the room mesh"`

### Task 11: Convex shrinks

**Files:**
- Modify: `web/convex/cowatch.ts`, `web/convex/cowatchRules.ts`, `web/convex/schema.ts`, `web/convex/crons.ts`, `web/convex/people.ts`, `web/convex/http.ts`, their specs, `web/src/lib/cowatch/backend.spec.ts`, `web/src/lib/cowatch/network.ts`, `web/README.md`
- Modify: `web/src/lib/i18n/messages/**` only to remove messages nothing uses

**Interfaces:**
- Produces: only these public functions in `cowatch.ts`: `create`, `join`, `rejoin`, `door`, `attest`, `exists`, `leaveNow`, `signal`, `signals`, `ack`, `clock`, `bring`, `relays`, `saveTrust`, `saveEveryone`. Internal: `leaveBeacon`, `tidy`, `dropRoom`, `wipe`.

- [ ] **Step 1: Write the failing tests.**
  - `convex/cowatch.spec.ts`: `bring lets any signed-in peer offer their own relay, and relays lists only recent peers'`; `saveTrust only for the starter`; `saveEveryone only for the starter`; `tidy deletes a room with no peer seen for KEEP_MS`.
  - `backend.spec.ts` and `cowatch.spec.ts`: remove the cases for what's going.
  - Also a test on the module's exports: `the public functions are exactly this list`.

- [ ] **Step 2: Run them to see them fail.** `npx vitest run convex/cowatch.spec.ts`. Expected: FAIL.

- [ ] **Step 3: Remove and reshape.**
  - Remove `room`, `chat`, `say`, `heartbeat`, `status`, `control`, `putOn`, `watching`, `setUnreachable`, `rename`, `trimChat`, `sweep`, `grant`, `everyone`, and their crons.
  - Tables as the spec says; `key` and `seen` stop being optional; `cowatchChat` and `cowatchPresence` go.
  - First, on its own commit with the schema unchanged: `wipe`, an internal mutation deleting all cowatch rows a batch at a time, rescheduling itself. `git commit -m "Cowatch: a way to wipe its rows"`. Then `scripts/convex-local up` and `scripts/convex-local run cowatch:wipe`, as the local backend refuses the new schema over its old rows too.
  - `people.ts` keeps following `starter`, `user` and `cowatchTrusted`. The README's cowatch paragraph follows.
  - Remove newly unused messages from every catalogue by script, and run `check-catalogue` on all languages.

- [ ] **Step 4: Run it all.** `npm run check && npm test`, then `for c in $(ls src/lib/i18n/messages/*.json | xargs -n1 basename | sed s/.json//); do node --import tsx scripts/check-catalogue.ts $c; done | grep -v " 0 problems"`, then `scripts/convex-local up`, which must push cleanly, and `e2e/cowatch.spec.ts:138`. Expected: PASS, 0 errors, no catalogue lines printed.

- [ ] **Step 5: Commit, and state the deploy steps.** `git add web && git commit -m "Cowatch: Convex keeps only what it takes to get connected"`. Write these into the final report for the user, in this order, as a schema change is refused while rows hold removed fields (Review Focus):
  1. Generate the key with the Task 6 command; `npx convex env set --prod COWATCH_SIGNING_JWK '<JSON>'`.
  2. Push up to the `wipe` commit only (it has the old schema); when it has deployed, `npx convex run --prod cowatch:wipe`.
  3. Push the rest. If the deploy is refused because a session wrote rows in between, run the wipe again and rerun the deploy from the Actions tab.

### Task 12: Measure it

**Files:**
- Modify: `web/scripts/cowatch-bench.ts`, `web/scripts/cowatch-bench-lib.ts`, `web/scripts/cowatch-chaos.ts`
- Modify: `docs/local-debugging/cowatch-bench.md`, `docs/cowatch-robustness.md`

**Interfaces:**
- Consumes: `RoomLinks` loaded in bench pages, as `Swarm` is, with the bench's signalling behind `convexSignal`.

The bench has no Convex, and its proxy shapes only WebRTC's UDP, so the websocket path to Convex can't be measured under the same conditions. The spec's comparison becomes an absolute limit: **the worst viewer's p95 pause-to-applied is at most 500 ms** on these links (250 ms of `START_DELAY` and 250 ms of margin).

- [ ] **Step 1: Write the failing test in `cowatch-bench-lib.spec.ts`:** `controlLatency gives each viewer's p95 from stamped publishes and applies`, with given samples and exact expected values.

- [ ] **Step 2: Run it to see it fail.** `npx vitest run scripts/cowatch-bench-lib.spec.ts`. Expected: FAIL.

- [ ] **Step 3: Implement it.** Bench pages open room links alongside the swarm. Every 2 s while playing, one peer in turn publishes a `playback` and all stamp when it applies, on the shared-machine clock. The run's JSON gets `controlP95` per viewer, and `card` prints the worst.

- [ ] **Step 4: Run it to see it pass.** Same command. Expected: PASS.

- [ ] **Step 5: Run the budgeted measurement.** Say that it takes about 20-30 minutes and ask first. `$C run <dir> rooms 1 tight asym loss`, three seeds, in `/Users/jmz/git/learnsubs/work/room-mesh/`. Passes if every run's worst viewer is at or under 500 ms. Also compare start times against the numbers in `docs/cowatch-robustness.md`, as room links shouldn't slow the film. If it fails, stop and report; don't rerun.

- [ ] **Step 6: Count Convex calls.** In one 8-peer session in real browsers against the local backend, count function calls over 10 minutes with `addInitScript` wrappers, and project to 2 hours. Compare with the success figure of about 240. Report the number. Say the run's length and ask if it's over 2 minutes.

- [ ] **Step 7: Update the docs and commit.** Results in `docs/cowatch-robustness.md`, bench options in `cowatch-bench.md`. `git add web docs && git commit -m "Cowatch bench: control latency over room links"`
