# Cowatch telemetry cards

After the telemetry panel (main `4bb0319`).

## Why

The telemetry panel (`Telemetry.svelte`) shows what this browser measures on its own links. For anyone it isn't linked
to, it shows "not connected" and dashes: the mesh's overlay gossip carries NAT classes but no IP families, buffers or
links, and the tree tells nothing beyond parent and children. In a session of more than two, the person reading the
panel can't see how the others are connected to each other, or whether someone is stuck behind a relay.

## The model

- Each peer writes a **card** about itself every 5 s: its NAT, IP families, buffer, and a summary of each of its own
  links. Cards spread peer to peer over the swarm's existing links, in the mesh and the tree alike, with one shared
  module and one message.
- Nothing goes through Convex. Peers with no chain of links between them (two full seeds, say) don't see each other's
  cards; their rows stay as today.
- Cards are telemetry only. Nothing that decides dialling, routing, attaching or fetching reads them; the mesh overlay
  (`overlay.ts`) stays as it is.
- No new translatable text.

## The card (`web/src/lib/cowatch/cards.ts`)

```ts
type CardLink = { peer: string; relayed: boolean; rtt?: number; down: number; up: number; lanes: number };
type Card = { id: string; at: number; nat?: Nat; mapping?: Mapping; ip?: Reach; buffer?: number; links: CardLink[] };
```

- `id`: the author. Only the author writes its card; others pass it on unchanged.
- `at`: the author's `Date.now()` when it wrote the card. Of two cards for one peer the newer `at` wins, which holds
  across the author's reloads.
- `nat`: the mesh's class for this peer (`Swarm.natNow`); absent in the tree, which doesn't classify. `mapping` and `ip`:
  the session's STUN probe (`Session.mapping`, `Session.reach`), given to the swarm by its network. `buffer`: seconds held
  without a gap from where it plays, as its own telemetry row shows it, to 0.1 s.
- `links`: one per peer it is linked to (neighbour, parent or child), as its `telemetry()` shows them. `relayed`: either
  end of the link's selected pair is a relay candidate. `rtt`: ms, when measured. `down`, `up`: bits per second
  received from and sent to that peer, averaged over the 5 s since its previous card (`rates` in `telemetry.ts`), rounded
  to 2 significant figures. `lanes`: the link's lane count.
- No addresses, ports, candidate lines or film data.

Limits (`cards.ts` constants): 32 links per card, 16 cards per message. A card over them or malformed is left out of
its message; a message over them, or whose `cards` isn't a list, gives no cards. Neither fails the link, so a newer
peer's card format can't break film links. The message parsers check it field by field like the swarm's other messages.

## The store

A `Cards` class in `cards.ts`, one per swarm:

- `own(card)`: this peer's card, replacing the previous one.
- `merge(cards, from)`: takes each card that is newer than the one held, for a peer the room has (a `member(id)` check
  the network supplies from `host.room`), and not claiming to be this peer. Records which link it came from, and counts
  each version received from a link as sent to it, taken or not.
- `changed(to)`: the cards held that became newer since they were last sent on (or received from) link `to`, other than
  those that came from `to` and `to`'s own; marks them sent.
- `all()`: every card held but the link peer's own, for a link that just opened.
- `expire(now)`: forgets cards not refreshed for 30 s (counted from when this peer received them, not the author's `at`).
- `list()`: the cards held, other than this peer's, for telemetry.

Each version of a card crosses each link at most once each way and is never sent on a link it has come over, and no
peer is sent its own card, so loops in the mesh die out and no hop limit is needed.

## Spreading

Every 5 s each swarm builds its card from `telemetry(true)` and the previous one (for rates), stores it with `own`,
expires, and sends `{ t: 'cards', cards }` (split into messages of 16) on each live link with what `changed` gives it.
A link that opens gets `all()` once.

Mixed versions during a rollout: an older peer treats an unknown message as a failure. A peer sends cards only on links
whose other end said it takes them: `cards: true` in the mesh's `hello`, and in the tree's `attach` and `welcome`. Older
peers drop the extra field: both parsers (`protocol.ts` and `tree/swarm.ts` `message`) rebuild these messages field by
field.

Mesh: on each neighbour's main link (`Neighbour`), not its extra lanes. Tree: on the parent link and each child's main
link.

## Telemetry and the panel

`Telemetry` gains `cards: readonly Card[]` (from `list()`).

In `Telemetry.svelte`, for each room peer:

- Linked to this browser: as today, from this browser's own measurement of the link. Their card, if held, adds one line:
  their other links.
- Not linked, with a card: the kind label stays "not connected". NAT, IP family and buffer come from the card (NAT shows
  `mapping` when there is no class). One line lists their links.
- Not linked, no card: as today.

A links line: for each of the card's links whose peer is in the room, other than this peer, the peer's name, `P2P` or
`TURN` (TURN in the panel's relay colour), its RTT in `ms`, and `↓` / `↑` rates in the panel's units, separated by ` · `.
A link to someone not in the room is left out.

## Testing

- `cards.spec.ts`: newer `at` wins and older is ignored; a card claiming this peer's id or a non-member's is dropped;
  `changed` leaves out what came from that link and gives each version once; `expire` after 30 s by receipt time; the
  parser drops a card with 33 links and a message with 17 cards; rates rounded to 2 significant figures.
- Mesh (`swarm.spec.ts`, the existing in-memory links): A–B–C in a line; A's telemetry gets C's card with C's link to B.
  A link whose hello lacks `cards: true` is sent no cards.
- Tree (`tree/swarm.spec.ts`): A parent of B parent of C; C gets A's card and A gets C's.
- No new e2e.

## Out of scope

- Cards for peers with no chain of links to this one (that would need the server).
- Any use of cards in dialling, routing or attaching.
- Cards from peers no longer in the room.
