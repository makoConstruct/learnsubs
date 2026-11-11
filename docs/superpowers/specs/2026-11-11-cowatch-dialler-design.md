# One dialler for watching together: design

2026-11-11. Approach chosen by the user in conversation (one `Dialler` class, three instances). Built the same day
(plan: `docs/superpowers/plans/2026-11-11-cowatch-dialler.md`): `web/src/lib/cowatch/dialler.ts` and its spec. Where
the building departed from this text, "As built" at the end says how.

## What this is for

A peer watching together makes WebRTC connections for three things: room links (`room/links.ts`), a film's links
(`swarm.ts`) and a film neighbour's further lanes (`neighbour.ts`). `Link` (`transport.ts`) already holds what one
connection does. The negotiation around it is written three times, with different rules:

- making the link with a role and a way to send its signals;
- the offer and answer, and the second try in which the other end makes the offer;
- keeping candidates that arrive before their offer;
- remembering link ids that are over, so late signals for them are dropped;
- telling the other end that a dial failed, and at what stage;
- what happens when two peers dial each other at once.

The goal is one place that says how a connection to a peer is made, small enough to read in a sitting. Success is:

- the three files no longer hold offer, answer, candidate or second-try logic;
- the rules for a dial are stated once, and tested once, against real `Link`s on fake connections;
- room state, the film's choice of neighbours and the lanes' counting stay where they are and behave as now, apart
  from the changes listed under "What changes for a viewer".

A faster start is not required. Earlier live runs (2026-11-03 and 2026-11-04, four simulated peers in a production
session) put the first film link 0.1 to 0.6 s after the first room link, and video ready at 10 to 15 s, so on the usual
path there is little to gain.

## Scope

In:

- a `Dialler` class, used by `RoomLinks`, `Swarm` and `Neighbour`;
- one rule for two peers dialling each other;
- one path for a film's signals: the session's (room links, else Convex). The swarm's own relay through film
  neighbours goes.
- a film link mends the room: a film neighbour the room's graph can't reach is dialled a room link, signalled over
  the film link (added 2026-11-11, at the user's question).

Out, each for its own design later:

- a record per peer, kept by the session, of the offer direction that worked and whether relays were needed, shared
  by every dialler. It changes behaviour and should be measured on its own.
- a `Follower` class shared with the bench (the third part of the evaluation's item 10). It doesn't touch dialling.
- carrying a film on the room's connection. The room-mesh design keeps the two on separate connections so a stalled
  film can't hold up a pause, and this design keeps that.

## The dialler

`web/src/lib/cowatch/dialler.ts`. One instance belongs to one owner and ends with it:

| Owner | Lives for | Channel | Its signals go |
|---|---|---|---|
| `RoomLinks` | the session | `room/2`, ordered | over room links hop by hop, else through Convex |
| `Swarm` | one film | `film/10`, ordered | over room links; a `join` also through Convex; an `extra` link over the neighbour's link it is beside |
| `Neighbour` | that film neighbour | `film/10`, unordered | over the neighbour's first link |

### What it holds

- The attempts under way, by link id, and for each peer the one **main** attempt or link (at most one).
- Link ids that are over (bounded), and candidates that came before their offer (bounded, dropped after the dial
  timeout).
- For each peer, the direction of offer that last worked with it, which the next dial to it tries first.

### What its owner gives it

```ts
type DialHost = {
	me: string;
	channel: { label: string; ordered: boolean };
	/** Key order: the lower key's offer wins when two cross. */
	compare(a: string, b: string): number;
	/** A new Link to `remote` whose signals go out through `publish`. `relay`: with the session's relays. */
	make(remote: string, id: string, role: 'offerer' | 'answerer', publish: (s: SignalBody) => Promise<unknown>, relay: boolean, about: { join: boolean; extra: boolean }): Promise<Link>;
	/** One signal for `remote`, about link `id`, of a dial that is a `join`, `extra` or neither. `sure`: a join's
	 * second try, or a reply to what came through Convex, so not by a route that may be gone. Rejects if nothing took
	 * it. The owner decides the path, and so which dials may cost a Convex call ("Convex calls", below). */
	send(remote: string, id: string, s: SignalBody, how: { join: boolean; extra: boolean; sure: boolean }): Promise<unknown>;
	/** Whether that signal would go through Convex, where each is a call: the link's descriptions then go whole. */
	throughConvex(remote: string, id: string, how: { join: boolean; extra: boolean; sure: boolean }): boolean;
	/** A dial from `remote`: taken; refused, and told so (a lane past the limit); or ignored (a banned peer). */
	answers(remote: string, id: string, about: { join: boolean; extra: boolean }): 'take' | 'refuse' | 'ignore';
	/** A link's channel has opened: this end's dial (`mine`) or the other's. */
	opened(link: Link, about: { mine: boolean; join: boolean; extra: boolean }): void;
};
```

### What it offers

```ts
class Dialler {
	/** An open link to `remote`: this dial's, or the other end's if its offer crossed this one and won (`mine` false).
	 * Rejects with the failure of the last try. */
	dial(remote: string, how?: { join?: boolean; extra?: boolean; once?: boolean; ask?: boolean; group?: Group }): Promise<{ link: Link; mine: boolean }>;
	/** A signal from `from` about link `id`. `seq`: its place among `from`'s signals, where they have one. `convex`:
	 * it came through Convex. */
	onSignal(from: string, id: string, s: SignalBody, seq?: number, convex?: boolean): Promise<void>;
	/** Whether a main dial to `remote` is under way. */
	dialling(remote: string): boolean;
	close(): void;
}
```

### The rules, each stated once

1. **A dial.** The dialling end makes the link and an offer; the other end answers. The link is the dial's once its
   channel opens: within 10 s when its signals went over links, 15 s when they went through Convex.
2. **The second try.** A dial that fails before its channel opens is tried once more the other way: this end asks,
   and the other end makes the offer. A `join`'s second try is sent `sure`. It asks for the session's relays only if the first
   try found no network path. Not tried: when the other end said it failed at the welcome, when another dial of the
   same group has already won, or when the dial was made `once` (a lane).
3. **Two peers dialling each other.** For the main link to a peer, when an offer arrives while this end's own offer
   to that peer is unanswered, the lower key's offer wins: the higher key drops its own and answers. Whoever waits on
   the dropped dial gets the winning link. One connection is made.
4. **Old and new offers.** Where signals carry a sequence number, an offer older than the signal that made the present
   link is a dial the other end has since dropped, and is ignored. A newer one means it let the link go or reloaded:
   the new offer replaces the link.
5. **Extra links.** A dial marked `extra` is alongside the main link (a lane; the link that replaces a relayed one).
   Rules 3 and 4 don't apply to it, and its offer says so.
6. **Candidates.** With signals over links, candidates trickle. With signals through Convex, a description goes
   whole, its candidates in it, and none follow. Candidates that arrive before their offer wait for it.
7. **Telling the other end.** An attempt that ends before its channel opens tells the other end: the stage it failed
   at if it has one, else that it was cancelled. Not when the other end said so first, and not when it lost to a
   crossing offer.
8. **Afterwards.** A link id that is over is remembered, and signals for it are ignored.

Backing off after a failed dial stays with each owner: the room's doubling wait and bans, the swarm's resting and
unreachable pairs, the lanes' reopen delay.

### What an offer says

A film's offer, and its request for one, gain two optional flags, carried in the signal:

- `join`: this is a peer's way into the film (its bootstrap, or a dial back to the source). A film peer at its limit
  still takes it, and lets a neighbour go instead. Today it tells such a dial by the path it came by.
- `extra`: rule 5.

The film's own check for room stays in its hello, as now: it depends on what the peer holds when the channel opens.

## The three owners afterwards

**`RoomLinks`** keeps flooding, sync, budgets, bans, the door list and the graph. It keeps a record per live link
(its packer, budget and waiting records), made when a link opens, whichever end dialled. Its `Attempt` type, `onOffer`,
`onOwnSignal`, `offer`, `reverse`, `tryAgain`, `holdIce` and the retired and early sets go.

**`Swarm`** keeps the hello, choosing and adopting neighbours, resting and unreachable pairs, the dial back to the
source and the replacement of a relayed link. `connect`'s negotiation, `attempt`, the negotiation half of `onSignal`,
`reversed`, `earlyIce`, `retired`, `preferred`, `relay`, `hop`, `back` and the `Via` type go. `adopt` no longer
chooses between two links from crossed dials, since rule 3 makes one; it still replaces a neighbour's link with a
`direct` one.

**`Neighbour`** keeps how many lanes it wants, which are surplus, stalled or refused, and when to reopen. `openLane`,
`accept` and `signal` shrink to calls on its dialler: every lane is `extra` and `once`, and `accepts` is the lane
limit.

**The session** passes each incoming film signal's sequence number to the swarm with it. Its `sendFilmSignal` is the
one path for a film's main dials: over room links if they know a way; for a `join`, else through Convex, and through
Convex when `sure` or when replying to what came through Convex.

**The protocol** loses the `relay` message, which went hop by hop, and `MAX_TTL`. In its place a `signal` message
carries an `extra` link's signals one hop, over the neighbour's link it is beside, as a lane's already go. The film
channel becomes `film/10`. `room/2` stays: nothing a room link carries changes.

## A film link mends the room

With the relay gone, a film's further neighbours are found over the room's links, so a room split in two would keep
its two parts from finding each other's film peers until the door list healed it through Convex (15 to 30 s, and
several calls). Where a film link already crosses the split, the two peers on it can heal the room themselves.

- **When.** This peer has an open film link to a peer, the room's graph as this peer sees it shows no way to that
  peer, and that has been so for 3 s. The wait is for a joiner, whose status has not flooded yet in its first moments.
  Not to a peer the room is backing off from or has banned, and one such dial at a time, the lowest key first.
- **What.** An ordinary room dial to that peer. Once it opens it is a room link like any other: statuses flood, and
  the room's repair and its trimming of surplus links go on as now.
- **How its signals go.** Over the film link the two share, in a one-hop message of their own (`room`), as the same
  signed records the room would send through Convex. Replies go back the same way. Never through Convex: if the film link
  goes, the dial fails, and so has its reason.
- **Both ends see the same thing**, so both may dial: rule 3 makes one link.
- **Where the pieces are.** The room's `send` gains one step ("over a film link to that very peer, if the session
  offers one"). The swarm hands a `room` message up to the session, which gives it to the room's links. The session, which already joins the two, watches for the condition. `RoomLinks` still
  knows nothing of the swarm, and no room record travels on a film connection: only the signals that make the link.

It does nothing where the film's graph is split the same way, or with no film on: the door list heals those, as now.

## Convex calls

The room mesh exists to keep a session off Convex, so the rule is: **the dials that may cost a Convex call are the
ones that may today, and no others.**

| Dial | Today | After |
|---|---|---|
| A room dial | over room links if they know a way, else Convex | the same |
| A film `join` (a bootstrap, the dial back to the source) | over room links if they know a way, else Convex; its second try through Convex | the same |
| A film's further neighbour | over the film's own links, hop by hop; never Convex | over room links; never Convex. If the room knows no way the dial fails and the peer rests, as it does today when the film's links know no way |
| The link that replaces a relayed one | over the link it replaces | the same |
| A lane | over the neighbour's first link | the same |
| A room link to a film neighbour the room can't reach | not made: the door list heals a split, through Convex | over the film link; never Convex |

Two differences in count, both small:

- **Crossed joins cost fewer.** Two peers that dial each other through Convex send two offers and two answers today
  (four calls); with rule 3 the higher key drops its dial and answers (three calls, and one connection).
- **A room dial that starts with the other end offering costs one more** when it goes through Convex: the request,
  the offer and the answer, against an offer and an answer. This happens only on a later dial to a peer with which
  that direction worked before, since the first dial to a peer always offers.

For scale: in the two live runs (2026-11-03 and 2026-11-04) a peer made 3 to 12 `cowatch:signal` calls in a whole
session, 4 each in the cleaner run, nearly all while joining. The design is expected to leave that as it is. The
dialler's spec holds the table above: a further-neighbour dial, an `extra` dial and a lane never reach the Convex
path, whatever the room's graph.

## What changes for a viewer

Intended, and each covered by a test:

- **Crossed film dials make one connection.** Today both are made and one is closed 3 s after the hello.
- **A room dial remembers the direction that worked** with a peer, as the film's does, for as long as the session.
- **Timeouts follow the path, for all three**: 10 s over links, 15 s through Convex. A room dial over links had 15 s.
- **A film's further neighbours are signalled over room links**, not over the film's own links, and still never
  through Convex.
- **A room split that a film link crosses heals in a few seconds**, without Convex ("A film link mends the room").
- **Pages from before the change can't join a film with pages from after it** (`film/10`), until they reload. A hard
  cutover, as the project's rule is.

Nothing else is meant to change. In particular: relays only after a dial found no path; lanes, and the link that
replaces a relayed one, signalled over the neighbour's own link; which dials may cost a Convex call; a full peer's refusal; a film peer taking a joiner at its limit.

## Errors

- A signal that can't be delivered fails its attempt at the signalling stage, at once, so the other end's own offer is
  not held up by a dial nobody heard of (as the room's dial does today).
- A signal for an unknown or retired link, from the wrong peer, or of the wrong kind for the attempt's state, is
  dropped. It never closes another link.
- A failure keeps its stage and code (`FailureCode`), so Connection diagnostics read as now.
- A dialler that is closed rejects its dials, closes links not yet open, and leaves open links to its owner.

## Order of work

Each stage leaves everything working and its tests green.

1. **The dialler, under room links.** The dial tests in `room/links.spec.ts`, and its fixture of real `Link`s on fake
   connections, move to `dialler.spec.ts` and are extended to the rules above. `RoomLinks` is rebuilt on it.
2. **Lanes.** `Neighbour` uses a dialler for its further lanes.
3. **The film swarm.** `Swarm` uses a dialler; the flags; the sequence number from the session; `film/10`.
4. **One signal path.** The swarm's relay, the `relay` message and `Via` are removed; the bench and the live script
   follow (their counts of relayed signals go).
5. **A film link mends the room.**

The stages are for building and testing, not for release: the user doesn't need this staged in production, and it
may disrupt sessions under way (2026-11-11). It is deployed once, when all five are done.

## Testing

- **`dialler.spec.ts`**: every rule above, between two or more in-process peers with real `Link`s on fake
  connections and fake timers. Each of the six intended changes has a test that fails on today's behaviour, and the table under
  "Convex calls" is a test.
- **Mending**, in process: two parts of a room with no way between them and a film link across. One room link is
  made after 3 s, with no Convex call, and then the rest reach each other; none is made while the room knows a way,
  for a joiner's first seconds, to a banned peer, or once the film link has gone; both ends dialling make one link.
- **The existing unit specs** for room links, the swarm and neighbours stay green at each stage. Tests of
  negotiation there move to the dialler's spec; tests of the relay are removed in stage 4.
- **Browser tests**, once, at the end: the cowatch and peer-relay tests that cover joining, a guest who needs a
  relay, a reload, and a peer that leaves and comes back. The plan names them and says how long they take before any
  is run.
- **The bench**, one run of one scenario before and after, to see that start and stalls are inside its noise. Not a
  search for gains.
- **A live run** before and after, if the user gives a session link: about 6 minutes each. It reports first room
  link, first film link and video ready per peer, and Convex calls.

## Risks

- **This is the most delicate code in the site**, and its emergent failures (circular waits, rejoin loops) show only
  with several peers. The in-process tests cover the negotiation; the browser tests and the bench run cover the rest,
  once.
- **A film's further neighbours depend on the room's graph being whole**, where today they depend on the film's own.
  Mending covers a split that a film link crosses. In a split it doesn't cross, those dials fail and are tried again
  once the door list has healed the room; a peer's way in (`join`) still has Convex. How often a room splits is not
  measured.
- **Mending adds room links.** A wrong reading of the graph would make links the room then trims. The 3 s wait and
  one dial at a time bound that.
- **Crossed dials are settled earlier.** The swarm's choice between two links after the hello covered every way two
  links could arise. Settling at the offer covers crossed dials; a second main link arising any other way must be
  impossible, and the dialler's spec has to show that.

## As built

- **Links are known by peer and id**, not id alone, so one peer can't take or block another's link by using its id.
- **"This end is dialling" covers asking too.** Rule 3 applies when this end's own dial has had nothing back, whether
  it offered or asked the other end to. Under the room's old reading, an ask crossing an offer made both ends drop
  their dial.
- **The other end is told of a failed attempt only if it heard of it.** A lane this side decides against before
  offering says nothing.
- **A lane that closes after it opened is still told by its neighbour**, on the first lane, as before. The dialler
  tells only of an attempt that never opened.
- **A hello that fails is not retried the other way at once.** The dialler's second try covers a channel that never
  opened; the swarm's own redial picks the peer up afterwards.
- **The swarm asks the session whether it can signal a peer over room links** before dialling it as a further
  neighbour, where it used to ask its own relay for a route.
- **The session looks for a split to mend once a second** while a film is on, not on each change of neighbours.
- **`Overlay.route` is still there**, unused by the swarm: the overlay's own tests read reachability through it.
- **Whoever waits on the other end's dial learns only that it didn't open**, not the stage it failed at: the other end
  may yet try the other way, and the stage would be read as this pair's.
- **A room takes only its one link to a peer**: an offer that says `extra` or `join` is ignored there. A film takes a
  main link's dial only by the session, never over a neighbour's link.
- **Crossing dials: what can be heard comes before key order** (found by the browser tests). A dial whose signals
  go through Convex wins over one sent over links; between two of a kind, the lower key's. With key order alone, a
  further-neighbour dial lost on a dead room route kept winning over the other end's way in through Convex, and the
  two never connected. Both ends see the same of each dial, so they still agree.
- **Left as it is:** a `join` that finds a further-neighbour dial to the same peer under way waits on it, and has its
  own `sure` second try only after that one has failed.
- **Run, 2026-11-11:**
  - the unit suite, and the fifteen browser tests the plan names;
  - the Convex calls of one session (4 people, 2 minutes): 63 on `main` and 63 here, the same name by name;
  - the bench, 8 peers at 50/50 Mbit/s, three runs each, turn about: start 13.2, 13.2, 17.7 s on `main` and 14.0, 12.5,
    11.6 s here, no stall in any, least buffer 27 to 32 s in all. Five of the six were marked invalid for load on the
    machine (the last run here was valid), so they show no difference, not a measured gain.
  - Not run: a live session on real networks.
- **The bench's fixture was broken for shaped room links** since their first dial began carrying its candidates in the
  description (2026-11-03): bench pages dropped those. It now gives them to the link proxy.
