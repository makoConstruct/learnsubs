# One dialler for watching together: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One `Dialler` class negotiates every WebRTC connection of a cowatch session; room links, the film swarm and lanes each hold one, and the swarm's own signal relay is replaced by the session's one path.

**Architecture:** `dialler.ts` generalises the negotiation now in `room/links.ts` (the cleanest of the three): attempts by link id, one main attempt or link per peer, the second try the other way, crossing offers settled when the offer arrives. Owners keep their policy (room state and backoff, the film's hello and neighbour choice, lane counts) and give the dialler a `DialHost`. Stages are for building and testing; it is deployed once at the end.

**Tech Stack:** TypeScript, vitest with fake timers, real `Link` (`transport.ts`) on fake peer connections; Playwright for the browser tests.

**Spec:** `docs/superpowers/specs/2026-11-11-cowatch-dialler-design.md`

## Global Constraints

- All paths below are under `web/`. Run commands from `web/`.
- No new or reworded translatable message. Failures are `FailureCode`s (`src/lib/cowatch/webrtc.ts`), never text.
- The film channel becomes `film/10` (`CHANNEL` in `transport.ts`) in Task 6, a hard cutover: no compatibility path. `room/2` stays.
- Convex calls: only a room dial, a film `join` and a join's second try may reach the Convex path. A film's further-neighbour dial, an `extra` dial, a lane and a mending dial never do (spec, "Convex calls").
- Timeouts: a dial has 10 s to open when its signals go over links, 15 s through Convex (`DIAL_MS` in `transport.ts` becomes `{ links: 10_000, convex: 15_000 }`).
- Tests: the narrowest that proves the change. `npx vitest run <file>` per step; `npm test` and `npm run check` at the end of each task. In this worktree `npm run check` reports two `./$types` errors in route files (it resolves route types through the main checkout): those two are expected, any other is not.
- Browser tests, the bench and a live run are run only in Task 9, after saying how long they take and asking.
- Never push or deploy. Commit per task on the worktree branch.
- Temporary files go in `/Users/jmz/git/learnsubs/work/cowatch-dialler/`.
- Owners never overwrite `link.onclose` on a link the dialler made: they wrap it (`const before = link.onclose; link.onclose = () => { before(); ... }`), as `Neighbour.extra` does today.

## Review Focus

- **A peer reloads and dials while its old link still looks open here.** Its offer is newer by sequence number: the new link replaces the old one, the old neighbour's lanes close, and no second main link to it remains. (Tasks 3, 6)
- **The film changes while dials are under way.** The old swarm's dialler closes: its unopened links close, their timers go, and late signals for the old film reach no dialler. (Task 6)
- **A signal is lost on a stale room route.** A `join`'s second try goes through Convex; a further-neighbour dial fails at signalling and the peer rests, with no Convex call. (Tasks 2, 7)
- **Both ends dial at once with signals through Convex.** One link is made, both waiters get it, neither end backs off or tells the other it failed. (Task 3)
- **A neighbour's first link closes while its lanes are being made.** Every lane dial ends, no peer connection is left open, and the neighbour's lane counts are as if they never started. (Task 5)

---

### Task 1: Fake connections shared by the specs

**Files:**
- Create: `src/lib/cowatch/testing/fake-rtc.ts`
- Modify: `src/lib/cowatch/room/links.spec.ts:28-99` (its `Channel` and `FakePc` move out)

**Interfaces:**
- Produces: `class Channel` and `class FakePc` as they are in `links.spec.ts` today, with the test net they talk to narrowed to
  `type Wire = { gathering: boolean; join(offerer: FakePc): void; sent?(from: string, to: string, data: Uint8Array): void }` (the spec's `Net` implements it; `sent` replaces the direct push to `net.frames`).

- [ ] **Step 1:** Move the two classes to `testing/fake-rtc.ts`, exported, taking a `Wire`; `links.spec.ts` imports them and its `Net` gains `sent(from, to, data)` doing what `Channel.send` did to `frames`.
- [ ] **Step 2:** Run `npx vitest run src/lib/cowatch/room/links.spec.ts`. Expected: the same number of tests pass as before the move (note it before starting).
- [ ] **Step 3:** Commit: "The room links spec's fake connections are a module other specs can use".

### Task 2: The dialler: a dial, its second try, candidates, telling the other end

**Files:**
- Create: `src/lib/cowatch/dialler.ts`, `src/lib/cowatch/dialler.spec.ts`
- Modify: `src/lib/cowatch/transport.ts:10-12` (`DIAL_MS`), `src/lib/cowatch/webrtc.ts` (`FailureCode` gains `'remoteCancelled'`; a film offer's and reverse's flags)

**Interfaces:**
- Consumes: `Link`, `ConnectionError`, `failure`, `SignalBody`.
- Produces:

```ts
export type Group = { done: boolean };
export type How = { join: boolean; extra: boolean; sure: boolean };
export type DialHost = {
	me: string;
	channel: { label: string; ordered: boolean };
	compare(a: string, b: string): number;
	make(remote: string, id: string, role: 'offerer' | 'answerer', publish: (s: SignalBody) => Promise<unknown>, relay: boolean, about: { join: boolean; extra: boolean }): Promise<Link>;
	send(remote: string, id: string, s: SignalBody, how: How): Promise<unknown>;
	throughConvex(remote: string, id: string, how: How): boolean;
	/** A dial from `remote`: taken, refused (it is told `cancel`: no room), or ignored. */
	answers(remote: string, id: string, about: { join: boolean; extra: boolean }): 'take' | 'refuse' | 'ignore';
	/** A link's channel opened: this end's dial (`mine`) or the other's. */
	opened(link: Link, about: { mine: boolean; join: boolean; extra: boolean }): void;
};
export class Dialler {
	constructor(host: DialHost);
	/** `ask`: this end asks and the other offers (default: the direction that last worked with `remote`, else offer). */
	dial(remote: string, how?: { join?: boolean; extra?: boolean; once?: boolean; ask?: boolean; group?: Group }): Promise<{ link: Link; mine: boolean }>;
	onSignal(from: string, id: string, s: SignalBody, seq?: number, convex?: boolean): Promise<void>;
	dialling(remote: string): boolean;
	/** Dials and links not yet open. */
	readonly busy: number;
	close(): void;
}
```

- `SignalBody`'s `offer` and `reverse` gain `join?: true; extra?: true` (`signalBody`/`signalObject` in `webrtc.ts` keep them when `true`, drop anything else).
- A dial rejects with a `ConnectionError`: the link's own failure; `failure(stage, 'remoteFailed')` when the other end named a stage; `failure('signalling', 'remoteCancelled')` when it cancelled; `failure('setup', 'anotherSelected')` when its group was won; `failure('setup', 'connectionsClosed')` when the dialler closed.

**The harness** (`dialler.spec.ts`): a `Wire` holding peers by key. Each peer has a `Dialler` whose `make` builds a real `Link` on a `FakePc` (recording `{ remote, role, relay }` in `made`), whose `send` records `{ from, to, id, k, how, whole }` in `wire.sent` and, unless `wire.drop(signal)` says otherwise, delivers it in a microtask as `onSignal(from, id, s, seq++, wire.convex.has(pair))`, and whose `opened` records the link. `wire.convex` is the set of pairs whose signals "go through Convex" (`throughConvex` true for them, and for `how.sure`). `wire.block(a, b)` keeps a pair's channel from opening. Fake timers as in `links.spec.ts`.

- [ ] **Step 1: Write the failing tests** in `dialler.spec.ts`:

```ts
describe('a dial', () => {
	it('offers, is answered, and is the dial\'s once its channel opens; the other end is told it opened', async () => {
		// a.dial(b) resolves { mine: true }; b.opened has one link with mine false; made: a offerer, b answerer;
		// wire.sent kinds in order: offer (a), answer (b), then ice both ways
	});
	it('has 10 s to open over links and 15 s through Convex', async () => { /* blocked pair: rejects after 2 tries: 20 s over links; 30 s with wire.convex */ });
	it('that fails is tried once the other way: this end asks, the other offers', async () => {
		// wire.block(a, b) for the first link id only: made roles for a: offerer then answerer; second link opens; mine true
	});
	it('asks for relays on the second try only if the first found no path', async () => {
		// for stage of ['ice', 'channel', 'answer', 'signalling']: fail the first link there; made.map(relay) is [false, stage === 'ice']
	});
	it('sends a join\'s second try sure, and no other dial\'s', async () => { /* how.sure of the reverse signal: true with { join: true }, false without */ });
	it('is not tried again when the other end failed at the welcome, when its group is won, or when made once', async () => {});
	it('whose signal nobody takes fails at once, at signalling, and goes to its second try without waiting out the timeout', async () => { /* send rejects */ });
	it('that fails tells the other end the stage, or that it was cancelled; not when the other end said so first', async () => {});
	it('starts with the direction that worked last time with that peer', async () => { /* after a reversed dial opened and closed, the next dial's first signal is reverse */ });
});
describe('candidates', () => {
	it('trickle over links, and go whole in the description through Convex, none after', async () => { /* wire.sent whole flags; no ice from a convex pair */ });
	it('that arrive before their offer wait for it; for a link that is over, or after 15 s, they are dropped', async () => {});
});
describe('a link that is over', () => {
	it('is remembered: a late answer or offer for it does nothing', async () => {});
	it('closing the dialler ends dials under way, rejects them, and leaves open links alone', async () => {});
});
```

- [ ] **Step 2:** Run `npx vitest run src/lib/cowatch/dialler.spec.ts`. Expected: FAIL, `./dialler` not found.
- [ ] **Step 3: Implement `dialler.ts`** by generalising `room/links.ts:337-548` (`deliver`, `onOwnSignal`, `onOffer`, `holdIce`, `track`, `connect`, `dial`, `offer`, `tryAgain`, `reverse`, `end`, `gone`), without its room state. An attempt is `{ remote, id, role, join, extra, once, tries: 0 | 1 | 2, seq, convex, relay, group?, link?, open, ended, quiet, told, done, settle, lost }`. `seq` defaults to the order of arrival per sender. In this task every dial is its own attempt; the one-main-link rule is Task 3.
- [ ] **Step 4:** Run the spec. Expected: PASS. Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit: "A dialler: one dial, its second try the other way, its candidates and what it tells the other end".

### Task 3: The dialler: one main link per peer, crossing offers, extra links

**Files:**
- Modify: `src/lib/cowatch/dialler.ts`, `src/lib/cowatch/dialler.spec.ts`

**Interfaces:**
- Produces: the rest of `Dialler`'s behaviour; no new signatures.

- [ ] **Step 1: Write the failing tests:**

```ts
describe('the main link to a peer', () => {
	it('is one: a second dial while one is under way, or open, gets the same link', async () => {});
	it('two peers dialling each other end with one link, the lower key\'s offer; both dials resolve with it, the higher key\'s as not its own', async () => {
		// made: exactly one offerer/answerer pair survives; the loser sent no cancel and no error
	});
	it('the same through Convex, where each description is whole', async () => {});            // Review Focus 4
	it('an offer older than the signal that made the present link is dropped', async () => {});
	it('a newer offer from a peer with an open link replaces it: the old link closes, the new one is the main', async () => {}); // Review Focus 1
	it('a refused dial is told cancel and nothing is made; an ignored one gets no reply', async () => { /* answers: 'refuse' | 'ignore' */ });
});
describe('an extra link', () => {
	it('is beside the main one: it neither waits on it nor crosses with it, and its offer says extra', async () => {});
	it('several to one peer at once are several links', async () => {});
});
describe('what an offer says', () => {
	it('join and extra reach the answering end\'s make, answers and opened', async () => {});
});
```

- [ ] **Step 2:** Run the spec. Expected: the new tests FAIL (two links made where one is expected; flags undefined).
- [ ] **Step 3: Implement:** `main: Map<remote, Attempt>` for attempts not `extra`; in `onOffer`, the rule of `links.ts:373-401` (`seq < p.seq`, or this end's own offer unanswered and `compare(me, from) < 0`: retire the incoming id; else the incoming attempt takes the main place, the old one is settled with the new one's outcome, marked quiet and ended).
- [ ] **Step 4:** Run the spec, then `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: "The dialler keeps one main link to a peer, settles crossing offers by key, and makes extra links beside it".

### Task 4: Room links on the dialler

**Files:**
- Modify: `src/lib/cowatch/room/links.ts`, `src/lib/cowatch/room/links.spec.ts`, `src/lib/cowatch/session.svelte.ts:526-534` (`make` gains the `about` argument)

**Interfaces:**
- Consumes: `Dialler`, `DialHost`.
- Produces: `RoomLinksHost` and `RoomLinks`' public methods unchanged. `RoomLinks` keeps, per live link, `{ remote, link, packer, inbox, tokens, filled, strikes, rates, synced, waiting, waitTimer }` (today's `Attempt` without its dial fields).

- [ ] **Step 1: Change two tests to the new behaviour** in `links.spec.ts`, and add one:
  - "a dial that finds no path tries the other way…" and the tests beside it that wait out a dial over links: 10 s, not 15 s.
  - new: `it('a later dial to a peer starts the way that worked with it before', …)`.
- [ ] **Step 2:** Run `npx vitest run src/lib/cowatch/room/links.spec.ts`. Expected: those FAIL, the rest pass.
- [ ] **Step 3: Rebuild `RoomLinks` on a `Dialler`.**
  - Its `DialHost`: `compare: compareKeys`; `channel: { label: ROOM_CHANNEL, ordered: true }`; `make` is `host.make`; `send` signs the signal as `signal()` does today and sends it with `how.sure` as today's `convex` argument; `throughConvex` is today's `link.whole` (`(sure && !live.has(remote)) || !hop(remote)`); `answers` is `'ignore'` for a banned peer in its ban, else `'take'`; `opened` does what `opened(p)` does today and sets the link's `onbinary`, wrapping `onclose` for `gone`.
  - `deliver` hands a room signal to `dialler.onSignal(from, s.link, body, seq, convex)`.
  - `dial(remote, forced, group)` is `dialler.dial(remote, { group })`, with `backOff(remote)` when it rejects for anything but a won group; `bootstrap` and `mend` call it as now.
  - `rescue` when nothing is live and `dialler.busy === 0`.
  - Delete `Attempt`'s dial fields, `onOwnSignal`, `onOffer`, `holdIce`, `track`, `connect`, `offer`, `tryAgain`, `reverse`, `retired`, `early`.
- [ ] **Step 4:** Run `links.spec.ts`. Expected: PASS, every test (the dial tests there now exercise the dialler through `RoomLinks`). Run `npm test`, `npm run check`.
- [ ] **Step 5:** Commit: "Room links are made by the dialler".

### Task 5: Lanes on a dialler

**Files:**
- Modify: `src/lib/cowatch/neighbour.ts:700-849`, `src/lib/cowatch/neighbour.spec.ts`, `src/lib/cowatch/swarm.ts:414-447` (`connect`'s lane branch becomes the neighbour host's `make`)

**Interfaces:**
- Consumes: `Dialler`.
- Produces: `NeighbourHost.connect` is replaced by `NeighbourHost.make(remote: string, id: string, role: 'offerer' | 'answerer', publish: (s: SignalBody) => Promise<unknown>, relay: boolean): Promise<Link>`. `Neighbour`'s public surface is unchanged.

- [ ] **Step 1: Write the failing test** in `neighbour.spec.ts` (Review Focus 5):

```ts
it('its first link closing while lanes are being made ends them: no link is left open and none is counted', async () => {
	// a dialled neighbour allowed 4 lanes; before any lane's answer, first.close():
	// every link make() returned is closed; n.lanes has length 0; no timer left (vi.getTimerCount() === 0)
});
```

- [ ] **Step 2:** Run it. Expected: FAIL or PASS; if it passes today, keep it as the guard and say so in the commit.
- [ ] **Step 3: Implement.** `Neighbour` makes `new Dialler({ channel: { label: CHANNEL, ordered: false }, send: over the first link as `{ t: 'lane', lane: id, s }`, throughConvex: () => false, answers: 'refuse' at the lane limit (`1 + further.size >= own`) or when it dialled, 'ignore' when closed, else 'take', make: host.make then `extra(id, link)`, opened: push the lane, … })`. `openLane` is `dialler.dial(remote, { extra: true, once: true })`; a rejection with `remoteCancelled` counts as refused, any other as failed. `signal(id, s)` is `dialler.onSignal(remote, id, s)`. `close()` closes the dialler. Delete `accept`, `opened`, `cancelled` and the negotiation in `signal`.
- [ ] **Step 4:** Run `npx vitest run src/lib/cowatch/neighbour.spec.ts`. Expected: PASS, all. Then `npm test`, `npm run check`.
- [ ] **Step 5:** Commit: "A neighbour's further lanes are made by a dialler".

### Task 6: The film swarm on a dialler

**Files:**
- Modify: `src/lib/cowatch/swarm.ts:412-738`, `src/lib/cowatch/swarm.spec.ts:925-1110`, `src/lib/cowatch/transport.ts:9` (`CHANNEL = 'film/10'`), `src/lib/cowatch/mesh-network.svelte.ts`, `src/lib/cowatch/session.svelte.ts:594-617,700-701`, `src/lib/cowatch/signals.ts`, `src/lib/cowatch/room/links.ts:325`, `scripts/cowatch-bench.ts` (its signal function's type)

**Interfaces:**
- Consumes: `Dialler`.
- Produces:
  - `Swarm`'s constructor takes `signal: (to: string, s: Signal, how: How) => Promise<unknown>`.
  - `Swarm.onSignal(from: string, s: Signal, seq?: number, convex?: boolean): Promise<void>`.
  - `Swarm.throughConvex: (to: string, link: string, how: How) => boolean`.
  - `RoomLinksHost.filmSignal(from: Key, s: Signal, seq: number): void | Promise<void>`; `SignalInbox`'s `deliver(from, signal, seq)`.
  - `Session.sendFilmSignal(to, s, how)`: over room links if they reach `to`; else through Convex only when `how.join`; through Convex when `how.sure` or the link's signals came through Convex; otherwise it rejects (`failure('signalling', 'noPeer')`).

- [ ] **Step 1: Rewrite the swarm's dial tests** against the dialler seam (`(sw as Inside).dialler`), and add:

```ts
it('two peers dialling each other for a film make one connection', async () => { /* two Swarms on the dialler spec's Wire: made has one pair */ });
it('a bootstrap and the dial back to the source are joins; a further neighbour\'s dial is not', async () => { /* dialler.dial spied: how.join */ });
it('at its limit it takes a join and turns away another dial, by what the offer says', async () => {});
it('its dialler closes with it: unopened links close and their timers go', async () => {});                 // Review Focus 2
it('a neighbour that reloads and dials again replaces its link, and the old one\'s lanes close', async () => {}); // Review Focus 1
```

  The tests "asks for relays on the second attempt…", "makes the second attempt… sure" and "descriptions go whole…" are deleted here: the dialler's spec holds those rules. "gives a dial 10 s to open through the mesh, 15 s through Convex, and the other end 3 s to say hello" keeps its hello half.
- [ ] **Step 2:** Run `npx vitest run src/lib/cowatch/swarm.spec.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - `Swarm` makes a `Dialler`: `channel: { label: CHANNEL, ordered: true }`; `compare` by string order; `make` is today's `connect` without negotiation (ICE config, `new Link`, diagnostics, the inbox for an early hello, the `transfer` error notice); `send` calls the constructor's `signal(remote, { ...s, film, link: id }, how)`; `throughConvex` asks `this.throughConvex`; `answers` is `'take'` unless closed; `opened(link, about)` runs `handshake(link, about.mine, about)` for the other end's dials and keeps it in `incoming`.
  - `dial(remote, join, group)`: `const { link, mine } = await this.dialler.dial(remote, { join, group })`; if `mine`, `handshake(link, true, { join })`, else await `incoming.get(remote)`.
  - `handshake` no longer waits for `link.ready`; `via === 'mesh'` becomes `!about.join`, `via === 'convex'` becomes `about.join`.
  - `adopt` loses the choice between two crossed links (`rank`, `DUPLICATE_MS` for that case); it keeps replacing a neighbour's link with a `direct` one.
  - `toDirect` still uses the relay path in this task (Task 7 moves it).
  - Delete `attempt`, the negotiation half of `onSignal`, `reversed`, `earlyIce`, `retired`, `preferred`.
  - The session passes `seq` (the signed record's) and whether it came through Convex with each film signal, and its `sendFilmSignal` takes `how` as above.
- [ ] **Step 4:** Run `swarm.spec.ts`, `links.spec.ts`, then `npm test`, `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit: "A film's links are made by a dialler: crossed dials make one connection, and an offer says whether it is a peer's way in (film/10)".

### Task 7: One signal path

**Files:**
- Modify: `src/lib/cowatch/protocol.ts:18,46,243-246` (`relay` and `MAX_TTL` go; `{ t: 'signal'; s: Signal }` comes), `src/lib/cowatch/protocol.spec.ts`, `src/lib/cowatch/swarm.ts` (`relay`, `hop`, `back`, `relayed`, `Via`, `toDirect`, `message`), `src/lib/cowatch/swarm.spec.ts`, `src/lib/cowatch/overlay.ts` (`route`, if nothing else uses it), `scripts/cowatch-bench.ts:134,377,509,747,776,1084,1137,1138,1510,1520`, `scripts/cowatch-live-lib.ts` and its spec if they read `relayed`, `e2e/cowatch.spec.ts:199,687,700` (expectations, not run here)

**Interfaces:**
- Produces: `Msg` has `{ t: 'signal'; s: Signal }`, one hop: a neighbour that gets one gives it to its swarm's `onSignal(n.id, m.s)`; one for another film is dropped.

- [ ] **Step 1: Write the failing tests** in `swarm.spec.ts`:

```ts
it('a further neighbour\'s dial is signalled by the session, not as a join: it can\'t cost a Convex call', async () => {
	// the constructor's signal is called with how.join false for a dial from second(); with how.join true for join() and backToSource()
});
it('the link that replaces a relayed one is signalled over the link it replaces, as an extra dial made once', async () => {
	// n's first link sent { t: 'signal', s: { k: 'offer', extra: true, … } }; the constructor's signal was not called
});
it('a relay message is not part of the protocol', () => { expect(() => message({ t: 'relay', to: 'a', from: 'b', ttl: 1, s })).toThrow(); });
```

  and in `dialler.spec.ts`, the table of "Convex calls": with a host whose `send` records `how`, a dial without `join`, an `extra` dial and their second tries never have `sure`, and `throughConvex` is never asked true for them.
- [ ] **Step 2:** Run both specs. Expected: FAIL.
- [ ] **Step 3: Implement.** The swarm's dialler `send`: `how.extra` goes over `peers.get(remote)`'s first link as `{ t: 'signal', s }` (rejecting if there is none); everything else to the constructor's `signal`. `toDirect` is `dialler.dial(n.id, { extra: true, once: true, ask: r.tries++ % 2 === 1 })` then the `direct` handshake. Remove `relay`, `hop`, `back`, `MAX_BACK`, `relayed`, `Via` and `overlay.route` if unused. In the bench and live scripts, remove the `relayed` counts and their columns.
- [ ] **Step 4:** Run `npm test`, `npm run check`, `npx tsc --noEmit -p tsconfig.scripts.json`. Expected: PASS. `grep -rn "'relay'\|MAX_TTL\|\.relayed\b" src scripts` shows only a link's `relayed()` (a path through a TURN relay).
- [ ] **Step 5:** Commit: "A film's signals have one path: the swarm's own relay is gone".

### Task 8: A film link mends the room

**Files:**
- Modify: `src/lib/cowatch/room/links.ts`, `src/lib/cowatch/room/links.spec.ts`, `src/lib/cowatch/session.svelte.ts`, `src/lib/cowatch/protocol.ts` and its spec (a `room` message), `src/lib/cowatch/swarm.ts` (`onroom`, `carry`), `src/lib/cowatch/swarm.spec.ts`

**Interfaces:**
- Consumes: `sealSignal` and `openSignal` (`signals.ts`; `openSignal` becomes exported).
- Produces:
  - `RoomLinksHost.carry?(to: Key, r: Rec): boolean`: a signed room signal over a film link to that very peer; false if there is none.
  - `RoomLinks.mendOver(peers: Key[]): void`: the film's neighbours now; called by the session when they or the room's state change, and each second while any of them is unreachable.
  - `RoomLinks.onCarried(from: Key, r: Rec): void`: a room signal that came over a film link (as `onConvexSignal`, but replies go back by `carry`).
  - `MEND_MS = 3000` exported from `room/links.ts`.
  - `Msg` gains `{ t: 'room'; data: string }`: a signed room signal as Convex carries it (`sealSignal`), at most 64,000 characters, one hop. `Swarm.carry(to: string, data: string): boolean` sends one on the first link to that neighbour (false if it has none); `Swarm.onroom: (from: string, data: string) => void` gets one that arrives.

- [ ] **Step 1: Write the failing tests** in `links.spec.ts`:

```ts
describe('a film link mends the room', () => {
	it('two parts with no way between them and a film link across make one room link after 3 s, with no Convex call, and then all reach each other', async () => {});
	it('makes none while the room knows a way, in the first 3 s, to a banned peer, or once the film link has gone', async () => {});
	it('one at a time, the lowest key first', async () => {});
	it('both ends dialling make one link', async () => {});
});
```

  The spec's `Net` gains `film: Set<string>` (pairs with a film link) and each node's host a `carry` that delivers to the other node's `onCarried` when the pair is in it.
- [ ] **Step 2:** Run `npx vitest run src/lib/cowatch/room/links.spec.ts`. Expected: the four FAIL.
- [ ] **Step 3: Implement.** `mendOver` notes when each film neighbour was first seen unreachable (`!hop(k)`, not live, not being dialled, not failing) and dials the lowest such key once `MEND_MS` has passed, marking that dial as carried. The room dialler's `send` for a carried dial, and for replies to signals that came by `onCarried`, uses `host.carry` and rejects if it returns false; `throughConvex` is false for them. The session implements `carry` with `swarm.carry(to, sealSignal(r))`, opens what `swarm.onroom` brings (dropping one that isn't a signed signal record) and gives it to `links.onCarried`, and calls `mendOver` from the swarm's `onchange`, from `stateChanged` and from a 1 s timer that runs only while some film neighbour is unreachable.
- [ ] **Step 4:** Run `links.spec.ts`, then `npm test`, `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit: "A film link mends a split room: a film neighbour the room can't reach is dialled a room link over the film link".

### Task 9: Documents and the checks that take time

**Files:**
- Modify: `README.md` (the cowatch section: who dials whom, the relay's removal), `../DESIGN.md` if it describes the film's relay or crossed dials, `../docs/superpowers/specs/2026-11-03-cowatch-room-mesh-design.md` ("The film swarm stays as it is, except" gains a pointer to this design), `../docs/superpowers/specs/2026-11-11-cowatch-dialler-design.md` (its first lines: built, and where)

- [ ] **Step 1:** Update the documents to say what is so now.
- [ ] **Step 2:** `npm test`, `npm run check`, `npx tsc --noEmit -p convex/tsconfig.json`, `npx tsc --noEmit -p tsconfig.scripts.json`. Expected: PASS (but the two known `./$types` errors).
- [ ] **Step 3: Ask before running the browser tests** (about 15 tests, 30 to 75 s each: 10 to 15 minutes; they need the dev server and the local Convex backend with these functions pushed). With `E2E_SLOW=1 PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test --trace off`, one `-g` at a time:
  - `e2e/cowatch.spec.ts`: "a guest gets the whole film and its details"; "room links connect before any film, and a film dial sends no Convex signal"; "a peer cut off from the room finds its way back"; "a film dial goes through Convex when the room links know no way"; "a film dial's second try goes through Convex"; "the source leaves and comes back while the film's on"; "a film changes while someone is joining"; "someone joining while the film plays comes in without stopping anyone"; "everyone gets the film when some pairs can't connect"; "a guest who can only connect through a relay is told why"; "a guest reconnects when its neighbour closes during the learnsub transfer".
  - `e2e/peer-relay.spec.ts`: "source and two viewers"; "viewers that are neighbours of each other dial the source back through Convex when it returns"; "several joiners at once all complete".
  - `e2e/cowatch-calls.spec.ts`: "the Convex calls of one session". Its counts are the measure of "no more Convex calls than before": compare with its numbers on `main`.
- [ ] **Step 4: Ask before the bench**: one run of one scenario on this branch and one on `main` (the 8-peer mesh at 50/50 Mbit/s used in `docs/cowatch-robustness.md`), about 5 minutes each. Start and stalls should be inside the run-to-run noise recorded there. One run each: no reruns for differences inside the noise.
- [ ] **Step 5: A live run**, only if the user gives a session link: `cowatch-live-test` skill, about 6 minutes; needs this branch deployed, so it is after the user pushes.
- [ ] **Step 6:** Commit the documents: "Watching together's connections: what the README and the designs say".
