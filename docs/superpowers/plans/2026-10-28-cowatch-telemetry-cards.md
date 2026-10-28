# Cowatch Telemetry Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each cowatch peer gossips a small card about itself (NAT, IP families, buffer, its links) peer to peer, in the
mesh and the tree, so the telemetry panel can show peers this browser isn't linked to.

**Architecture:** One module (`cards.ts`) holds the card type, its parser, a builder from a `Telemetry` snapshot, and a
per-swarm store that knows what each link has been sent. Each swarm writes its card every 5 s and sends what changed as
`{ t: 'cards', cards }` on links whose other end said `cards: true`. The panel reads `Telemetry.cards`.

**Tech Stack:** TypeScript, Svelte 5 runes, vitest (fake timers in the swarm specs).

**Spec:** `docs/superpowers/specs/2026-10-28-cowatch-telemetry-cards-design.md`

## Global Constraints

- No new translatable text: no new keys in `web/src/lib/i18n/messages/**`. Only existing messages and untranslated
  `P2P`, `TURN`, `NAT`, `ms`, `kb/s`, `Mb/s`.
- Cards never feed dialling, routing, attaching or fetching. `overlay.ts` is untouched.
- A card carries no addresses, ports, candidate lines or film data.
- Limits: 32 links per card, 16 cards per message; cards expire 30 s after receipt; written every 5 s.
- Cards go only on links whose other end said `cards: true` (mesh `hello`; tree `attach` and `welcome`).
- Match the surrounding code: tabs, the files' dense one-line style, doc comments in the same voice.
- Tests: `npx vitest run <file>` from `web/`; before each commit also `npx svelte-check --threshold error` for touched
  Svelte/TS (from `web/`).

## Review Focus

1. A tree viewer whose parent sends `welcome` with `cards: true` must store a welcome without `cards`: the stored one is
   compared byte for byte (`descriptorMismatch`) against the next parent's, which may be older code. Test in Task 3.
2. A mesh neighbour whose hello lacks `cards` must never be sent a `cards` message (older code fails the link). Test in
   Task 2.
3. A link that closes must leave no per-link "sent" memory behind (`Cards.drop`). Test in Task 1.
4. This peer's own card coming back through the mesh must not replace the one it wrote. Test in Task 1.
5. A card's links to this peer or to someone not in the room must not appear in the panel's links line. Test in Task 1
   (`otherLinks`).

---

### Task 1: `cards.ts`: card, parser, builder, store

**Files:**
- Create: `web/src/lib/cowatch/cards.ts`
- Create: `web/src/lib/cowatch/cards.spec.ts`
- Modify: `web/src/lib/cowatch/telemetry.ts` (`Telemetry` gains `cards`)
- Modify: `web/src/lib/cowatch/swarm.ts`, `web/src/lib/cowatch/tree/swarm.ts` (their `telemetry()` return `cards: []`
  for now, so the type checks)

**Interfaces:**
- Produces (all exported from `cards.ts`):
  - `type CardLink = { peer: string; relayed: boolean; rtt?: number; down: number; up: number; lanes: number }`
  - `type Card = { id: string; at: number; nat?: Nat; mapping?: Mapping; ip?: Reach; buffer?: number; links: CardLink[] }`
  - `const CARD_MS = 5000, CARD_TTL_MS = 30_000, MAX_CARD_LINKS = 32, MAX_CARDS = 16`
  - `function parseCards(v: unknown): Card[] | undefined`: the `cards` array of a message; undefined if it isn't an
    array of at most `MAX_CARDS` valid cards. A valid card: `id` a string ≤128 chars; `at` a safe non-negative integer;
    `nat` absent or one of the four `Nat`s; `mapping` absent or one of `Mapping`'s; `ip` absent or one of `Reach`'s;
    `buffer` absent or a finite number ≥0; `links` an array of ≤ `MAX_CARD_LINKS` links, each with `peer` id, boolean
    `relayed`, `rtt` absent or finite ≥0, `down`/`up` finite ≥0, `lanes` integer 1..8. Rebuilds each card field by
    field (unknown fields dropped).
  - `function cardMessages(cards: Card[]): { t: 'cards'; cards: Card[] }[]`: split into messages of `MAX_CARDS`; none
    for an empty list.
  - `function sig2(x: number): number`: `x` to 2 significant figures (`0` stays `0`).
  - `function cardOf(id: string, before: Telemetry | null, after: Telemetry, about: { nat?: Nat; mapping?: Mapping; ip?: Reach }): Card`:
    `at: Date.now()`; one `CardLink` per `after.links` entry (first `MAX_CARD_LINKS`): `relayed` when `path.local` or
    `path.remote` is `'relay'`, `rtt` from `path.rttMs`, `down`/`up` from `rates(before, after)` through `sig2` (0 when
    absent), `lanes`; `buffer` from `after.buffer`; `nat`/`mapping`/`ip` from `about` where defined.
  - `function otherLinks(card: Card, me: string, inRoom: (id: string) => boolean): CardLink[]`: the card's links
    without the one to `me` and those to peers not in the room.
  - `class Cards`:
    - `own(card: Card): void`
    - `merge(cards: Card[], from: string, me: string, member: (id: string) => boolean): void`
    - `changed(to: string): Card[]` (marks returned versions sent to `to`; never a card that came from `to`)
    - `all(to: string): Card[]` (every card held, own included, marked sent to `to`)
    - `drop(to: string): void` (forgets what was sent to and received from link peer `to`)
    - `expire(now: number): void` (receipt time is `performance.now()` in `merge`; own card never expires)
    - `list(me: string): Card[]` (held cards other than `me`'s)
    - `readonly size: number` (cards held, own included; for tests)
  - `type CardSelf = { me: string; member(id: string): boolean; about(): { mapping: Mapping; ip?: Reach } }`: what a
    swarm's network tells it so it can write and take cards.
- `telemetry.ts`: `Telemetry` gains `cards: readonly Card[]` (import type from `./cards`).

- [ ] **Step 1: Write the failing tests** in `cards.spec.ts` (`vi.useFakeTimers()` where time matters):

```ts
const card = (id: string, at: number, links: Partial<CardLink>[] = []): Card =>
	({ id, at, links: links.map((l) => ({ peer: 'x', relayed: false, down: 0, up: 0, lanes: 1, ...l })) });
const all = () => true;

it('takes a newer card for a peer and ignores an older one', () => {
	const s = new Cards();
	s.merge([card('c', 2)], 'b', 'me', all);
	s.merge([card('c', 1)], 'd', 'me', all);
	expect(s.list('me').map((c) => c.at)).toEqual([2]);
});
it('drops a card claiming to be this peer, and one for a peer not in the room', () => {
	const s = new Cards();
	s.own(card('me', 1));
	s.merge([card('me', 9), card('gone', 1)], 'b', 'me', (id) => id !== 'gone');
	expect(s.list('me')).toEqual([]);
	expect(s.all('z').find((c) => c.id === 'me')?.at).toBe(1);
});
it('gives each version once per link, never back to the link it came from', () => {
	const s = new Cards();
	s.own(card('me', 1));
	s.merge([card('c', 1)], 'b', 'me', all);
	expect(s.changed('b').map((c) => c.id)).toEqual(['me']);
	expect(s.changed('d').map((c) => c.id).sort()).toEqual(['c', 'me']);
	expect(s.changed('d')).toEqual([]);
	s.merge([card('c', 2)], 'b', 'me', all);
	expect(s.changed('d').map((c) => c.at)).toEqual([2]);
});
it('forgets a link’s memory on drop: it is sent everything again', () => {
	const s = new Cards();
	s.own(card('me', 1));
	s.changed('d');
	s.drop('d');
	expect(s.changed('d').map((c) => c.id)).toEqual(['me']);
});
it('expires a card 30 s after it was received, not by its author’s clock', () => {
	const s = new Cards();
	s.own(card('me', 0));
	s.merge([card('c', 1)], 'b', 'me', all); // `at` 1 ms after the epoch: no matter
	vi.advanceTimersByTime(29_000); s.expire(performance.now());
	expect(s.list('me').length).toBe(1);
	vi.advanceTimersByTime(2000); s.expire(performance.now());
	expect(s.list('me')).toEqual([]);
	expect(s.size).toBe(1); // its own stays
});
it('parses field by field and drops a card with 33 links or a message with 17 cards', () => {
	expect(parseCards([{ ...card('c', 1, [{ peer: 'd', rtt: 40 }]), extra: 1 }])).toEqual([card('c', 1, [{ peer: 'd', rtt: 40 }])]);
	expect(parseCards([card('c', 1, Array.from({ length: 33 }, () => ({})))])).toBeUndefined();
	expect(parseCards(Array.from({ length: 17 }, (_, i) => card(`c${i}`, 1)))).toBeUndefined();
	expect(parseCards([{ ...card('c', 1), nat: 'weird' }])).toBeUndefined();
	expect(cardMessages(Array.from({ length: 17 }, (_, i) => card(`c${i}`, 1))).map((m) => m.cards.length)).toEqual([16, 1]);
});
it('builds a card from two telemetry snapshots: rates to 2 significant figures, TURN where either end is a relay', () => {
	const link = (bytesIn: number, remote = 'srflx') => ({ peer: 'b', kind: 'neighbour' as const, lanes: 2, bytesIn, bytesOut: 0,
		path: { local: 'host', remote, protocol: 'udp', rttMs: 41 } });
	const before = { at: 0, links: [link(0)], nats: {}, cards: [] }, after = { at: 1000, links: [link(15_432, 'relay')], nats: {}, buffer: 12.5, cards: [] };
	const c = cardOf('me', before as Telemetry, after as Telemetry, { nat: 'cone', mapping: 'stable', ip: 'v4' });
	expect(c).toMatchObject({ id: 'me', nat: 'cone', mapping: 'stable', ip: 'v4', buffer: 12.5,
		links: [{ peer: 'b', relayed: true, rtt: 41, down: 120_000, up: 0, lanes: 2 }] });
	expect(cardOf('me', null, after as Telemetry, {}).links[0].down).toBe(0);
});
it('leaves this peer and peers not in the room out of a card’s other links', () => {
	const c = card('c', 1, [{ peer: 'me' }, { peer: 'b' }, { peer: 'gone' }]);
	expect(otherLinks(c, 'me', (id) => id !== 'gone').map((l) => l.peer)).toEqual(['b']);
});
```

(`path` fields must match `Diagnostic['pair']` in `webrtc.ts`; adjust the literal's shape to that type, keeping these
values.)

- [ ] **Step 2: Run** `npx vitest run src/lib/cowatch/cards.spec.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `cards.ts`** per the Interfaces block. `Cards` keeps `Map<id, { card; from?: string; got: number }>`
  and `Map<linkPeer, Map<id, at>>` for what each link was sent; a card counts as "from" a link peer for `changed`.
  Add `cards: Card[]` to `Telemetry` in `telemetry.ts`, and `cards: []` to both swarms' `telemetry()` returns.
- [ ] **Step 4: Run** `npx vitest run src/lib/cowatch/cards.spec.ts src/lib/cowatch/telemetry.spec.ts src/lib/cowatch/swarm.spec.ts src/lib/cowatch/tree/swarm.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `git add` the files above; message: `Cowatch telemetry cards: the card, its parser, builder and store`.

### Task 2: Mesh sends and takes cards

**Files:**
- Modify: `web/src/lib/cowatch/protocol.ts` (`Hello` gains `cards?: true`; `Msg` gains `{ t: 'cards'; cards: Card[] }`;
  `message()` parses both)
- Modify: `web/src/lib/cowatch/swarm.ts`
- Test: `web/src/lib/cowatch/swarm.spec.ts`, `web/src/lib/cowatch/protocol.spec.ts`

**Interfaces:**
- Consumes: Task 1's `Cards`, `cardOf`, `cardMessages`, `parseCards`, `CARD_MS`.
- Produces on the mesh `Swarm`: `self: CardSelf | null` (public field, default `null`; no card is written while null;
  the mesh uses its own `this.me`, ignoring `self.me`). Task 3 adds the same field to the tree `Swarm`; Task 4 adds it
  to `FilmSwarm`.

- [ ] **Step 1: Write the failing tests.**
  - `protocol.spec.ts`: `message({ ...hello, cards: true })` keeps `cards: true`; without it, no `cards` key;
    `message({ t: 'cards', cards: [validCard] })` round-trips; `message({ t: 'cards', cards: 'x' })` throws.
  - `swarm.spec.ts`, new `describe('Swarm: telemetry cards')`, using `viewer()` with `hello()` taking a `cards?: boolean`
    option, `sw.self = { me: 'me', member: () => true, about: () => ({ mapping: 'stable', ip: 'v4' }) }`:
    - "passes a far peer’s card on, not back where it came from, and only to neighbours that take cards": add `b`
      (cards), `d` (cards), `e` (no cards). Deliver `{ t: 'cards', cards: [card('c', Date.now(), [{ peer: 'b' }])] }`
      through `b.link.onjson`. `vi.advanceTimersByTime(5000)`. Then `sw.telemetry().cards.map((c) => c.id)` is `['c']`;
      `d.sent` has a `cards` message holding `c` and `me`; `b.sent` has `me` but not `c`; `e.sent` has no `cards`
      message. Each sent `cards` message passes `message(JSON.parse(JSON.stringify(m)))`.
    - "sends a new neighbour that takes cards every card at once": after the above, `add('f', { cards: true })` and,
      without advancing 5 s, `f.sent` holds cards `c` and `me`.
- [ ] **Step 2: Run** `npx vitest run src/lib/cowatch/protocol.spec.ts src/lib/cowatch/swarm.spec.ts`. Expected: the
  new tests FAIL.
- [ ] **Step 3: Implement.**
  - `protocol.ts`: hello parse carries `...(v.cards === true && { cards: true as const })`; `cards` parses through
    `parseCards`, else fall through to the invalid failure.
  - `swarm.ts`: a `Cards` field; `hello()` says `cards: true`; in `adopt`, when `hello.cards`, send
    `cardMessages(this.cards.all(n.id))`; in `message()`, `t: 'cards'` merges with `from` = `n.id`, `me` = `this.me`,
    `member` = `this.self?.member ?? (() => false)`; in `beat()`, every `CARD_MS / BEAT_MS` beats (20) a `card()` step:
    if `this.self`, build with `cardOf(this.me, this.cardBefore, snap, { nat: this.natNow(), ...this.self.about() })`
    where `snap = this.telemetry(true)` and `cardBefore` is the previous snap, `own` it, `expire(performance.now())`,
    and send `cardMessages(this.cards.changed(n.id))` to each neighbour whose hello said `cards`; in `left`,
    `this.cards.drop(n.id)`; `telemetry()` returns `cards: this.cards.list(this.me)`. Neighbour's hello is
    `n.info` (check `Neighbour` for the field name).
- [ ] **Step 4: Run** `npx vitest run src/lib/cowatch/`. Expected: PASS.
- [ ] **Step 5: Commit**: `Cowatch mesh: telemetry cards to and from neighbours that take them`.

### Task 3: Tree sends and takes cards

**Files:**
- Modify: `web/src/lib/cowatch/tree/swarm.ts`
- Test: `web/src/lib/cowatch/tree/swarm.spec.ts`

**Interfaces:**
- Consumes: Task 1's store, helpers and `CardSelf`. The tree swarm has no peer id of its own: it writes its card as
  `self.me`.
- Produces on the tree `Swarm`: `self: CardSelf | null`, as the mesh's.

- [ ] **Step 1: Write the failing tests** in `tree/swarm.spec.ts`, reusing the `fake` links of
  `describe('which links ask for relays')` (move `fake` and `Fake` to module scope):
  - `message({ t: 'attach', cards: true })` gives `{ t: 'attach', cards: true }`; `message({ ...welcome, cards: true })`
    gives the welcome with `cards: true`; `message({ t: 'cards', cards: 'x' })` throws.
  - "keeps the welcome it was sent without `cards`": a viewer attaches through a fake whose reply is a welcome with
    `cards: true` (or, if `attach` is too heavy to drive, call the code path that stores it); `JSON.stringify(sw.welcome)`
    has no `cards`. A second parent's welcome without `cards` passes the descriptor comparison.
  - "passes cards down and up the tree, never back": `sw.self = { me: 'b', member: () => true, about: () => ({ mapping: 'stable' }) }`,
    parent fake `a` taking cards, kid fake `k` that attached with `cards: true`, kid `old` attached without. Deliver
    `{ t: 'cards', cards: [card('a', Date.now())] }` through `fromParent`, and `card('k', …)` through `fromKid(k, k, …)`.
    `vi.advanceTimersByTime(5000)`. `k.sent` holds cards `a` and `b`, not `k`; `a`'s sent holds `k` and `b`, not `a`;
    `old.sent` has no `cards`; `sw.telemetry().cards` ids are `['a', 'k']` in any order.
- [ ] **Step 2: Run** `npx vitest run src/lib/cowatch/tree/swarm.spec.ts`. Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
  - `message()`: `attach` and `welcome` keep `cards: true` when sent; new `cards` type through `parseCards`.
  - `attach` sends `{ t: 'attach', cards: true }`; on reply, remember `parentCards = reply.cards === true`, and store
    `this.welcome` as the reply **without** `cards`. A kid's `attach` with `cards` adds the kid link to a `Set` of links
    taking cards; the kid is sent `{ ...this.welcome, cards: true }`.
  - A `setInterval(CARD_MS)` from the constructor (cleared in `close`): with `self`, build from `telemetry(true)` with
    `cardOf(self.me, …, { ...self.about() })`, `own`, `expire`, send `changed` to the parent (if `parentCards`) and each
    kid taking cards. Received cards merge with `from` = the link's `remote`. A parent's or kid's link closing calls
    `drop(remote)` and leaves the set. `telemetry()` returns `cards: this.cards.list(self.me)` (`[]` without `self`).
  - Whole-store send to a new link: to the parent right after adopt (if `parentCards`), to a kid right after its
    welcome (if it takes cards), using `all(remote)`.
- [ ] **Step 4: Run** `npx vitest run src/lib/cowatch/`. Expected: PASS.
- [ ] **Step 5: Commit**: `Cowatch tree: telemetry cards along parent and child links`.

### Task 4: Wiring and the panel

**Files:**
- Modify: `web/src/lib/cowatch/network.ts` (`FilmSwarm.self: CardSelf | null`; `Host` gains `readonly mapping: Mapping;
  readonly reach: Reach | undefined`)
- Modify: `web/src/lib/cowatch/session.svelte.ts` (`host()` getters for `mapping` and `reach`)
- Modify: `web/src/lib/cowatch/mesh-network.svelte.ts`, `web/src/lib/cowatch/tree/network.ts` (set `swarm.self` in the
  constructor: `me` = `host.me!`, `member` = in `host.room?.peers`, `about` = `{ mapping: host.mapping, ...(host.reach && { ip: host.reach }) }`)
- Modify: `web/src/lib/cowatch/Telemetry.svelte`

**Interfaces:**
- Consumes: `Telemetry.cards`, `otherLinks`, `CardSelf`.

- [ ] **Step 1: Wire `self`** in both networks and the two `Host` getters.
- [ ] **Step 2: Panel.** For each room peer `p` (not me), `card = snap?.cards.find((c) => c.id === p._id)`:
  - Not linked, with a card: NAT shows `card.nat ?? card.mapping ?? '—'`, IP `card.ip ?? '—'`, buffer `card.buffer`.
    The kind label stays `cowatch.telemetry.none`.
  - Linked: unchanged columns from this browser's link.
  - Either way, when `otherLinks(card, session.me, inRoom)` is non-empty, one more `.line.dim`: entries joined by
    ` · `, each `{name} {P2P|TURN} {rtt} ms ↓ {rate} ↑ {rate}` (RTT part only when present; TURN with `class:turn`),
    names from the room's peers. Update the component's header comment to say what other peers' cards add.
- [ ] **Step 3: Check** `npx svelte-check --threshold error` and `npx vitest run src/lib/cowatch/`. Expected: 0 errors,
  PASS.
- [ ] **Step 4: Run it**: two browsers on the local dev server in a mesh room plus a third, or the existing two-viewer
  e2e harness if one fits, enough to see a card row filled for a peer this browser isn't linked to. If no three-peer
  setup is cheap, say so in the report and rely on the unit tests.
- [ ] **Step 5: Commit**: `Cowatch telemetry: peers' cards fill the rows of those this browser isn't linked to, and list their links`.
