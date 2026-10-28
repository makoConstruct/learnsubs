# Cowatch swarm map

After telemetry cards (main `155e3a0`).

## Why

Telemetry cards (`2026-10-28-cowatch-telemetry-cards-design.md`) bring every reachable peer's status and links to each
browser, but the panel in the chat lists them row by row. Seeing the whole swarm at once (who is linked to whom, which
links are slow or relayed, where the film flows and how fast) needs a picture.

## The model

- A **map** of the session's swarm opens under the player, full width, from a small ⤢ button beside "telemetry ▾" in the
  chat. The same button closes it. Player, chat and the compact telemetry list stay as they are.
- People are nodes; links are lines. Colour is round trip, width and movement speed are bit rate, dotted is a relay,
  and each direction that carries data has its own lane moving towards whoever receives it.
- No legend, no header strip, no new translatable text. Labels are names, numbers with units (`ms`, `kb/s`, `Mb/s`, `%`,
  `s`), arrows, and the untranslated NAT and IP terms the compact list already shows.
- Mockups: `.superpowers/brainstorm/66201-1793152731/content/flow-v2.html` (the drawing) and `page.html` (the page).

## What is drawn (`web/src/lib/cowatch/swarm-map.ts`)

A pure function builds the graph from what the session already has:

```ts
type MapNode = { id: string; name: string; hue: number; angle: number; me: boolean; known: boolean;
	nat?: string; ip?: Reach; share?: number; buffer?: number };
type MapLane = { rate: number }; // bits per second, one direction
type MapEdge = { a: string; b: string; rtt?: number; relayed: boolean; ab?: MapLane; ba?: MapLane };
type MapGraph = { nodes: MapNode[]; edges: MapEdge[]; fastest: number };
function swarmGraph(o: { me: string; peers: PeerRow[]; snap: Telemetry; rates: Map<string, Rate>;
	progress: (p: PeerRow) => number | undefined }): MapGraph
```

- **Nodes**: one per room peer, in room order. `me`: this browser. `known`: this browser has a link to them, holds
  their card, or it is this browser. `nat`, `ip`, `buffer` as the compact panel shows them (this browser's own value
  first, the card's second; this browser's own row from `snap.nat`, `session.reach`, `snap.buffer`); `share` from
  `session.progress(p)`.
- **Edges**: one per unordered pair that is linked, from two sources:
  - this browser's links (`snap.links`): RTT and relayed from the link's path; `ab`/`ba` rates from this browser's
    measurement (`rates`, as the panel computes them);
  - every held card's links: for the card's author `x` and each `CardLink` to `y`, an edge `x–y` with `rtt`, `relayed`,
    `x→y` = `up`, `y→x` = `down`.

  Merging the two reports of one pair: this browser's measurement wins where it is one end; otherwise the report from
  the card with the newer `at`. `relayed` is true if either report says so. A lane whose rate is 0 is absent. An edge to
  someone not in the room is left out.
- `fastest`: the largest lane rate in the graph (0 if none).

## Layout (`swarm-map.ts`)

```ts
type Placed = Map<string, { x: number; y: number }>;
function meshLayout(graph: MapGraph, size: { w: number; h: number }, previous: Placed): Placed
function treeLayout(graph: MapGraph, parentOf: (id: string) => string | undefined, size: { w: number; h: number }): Placed
```

- **Mesh**: a small force layout (repulsion between nodes, springs along edges, a pull to the centre), a fixed number
  of iterations, deterministic: new nodes start at positions derived from their id, existing ones from `previous`, so
  the drawing settles instead of jumping when someone joins or a link changes. This browser's node is pinned top centre.
  Unlinked nodes keep to the edges of the box. Every node stays inside the box with room for its labels.
- **Tree**: rows by depth from the film's source (a node with no parent; this browser's `Session.parent(p)` gives each
  peer's parent from the room). Children are centred under their parent, in room order. A peer with no parent who isn't
  the source (reconnecting) goes in a row of its own at the bottom.
- The map's height is 340 px, growing by 60 px per row past four (tree) or per 8 nodes past 8 (mesh), up to 640 px.

## Drawing (`web/src/lib/cowatch/SwarmMap.svelte`)

Every second while open: take `session.telemetry(measure)` (measuring paths every other second, as the panel does),
compute rates against the previous snapshot (`rates` in `telemetry.ts`), build the graph, lay it out, render SVG.

- **Node**: the person's disc (as `Disc.svelte` draws it, larger), a ring around it filled to their share, this
  browser's node outlined. Beneath, on a dark backing so lines don't cross the text: name; `nat · ip`; `share% · +N s`.
  A node that isn't `known` is a hollow dashed disc with `—` for its middle line.
- **Edge**: a faint wide band in the edge's colour; one lane per direction with data, offset to its own side of the
  centre line when there are two; lane width `1.5 + 1.1 × log2(1 + rate / 100 kb/s)`. Colour by round trip: under 50 ms
  `#5fd3b5`, 50–150 ms `#e3c867`, over 150 ms `#ff7a6b`; an edge with no RTT is grey. P2P lanes are dashed `9 3`; relayed
  lanes dotted (`2 10`, round caps).
- **Labels**: at the edge's middle, a pill with `N ms`; beside it, on each lane's side, that lane's rate with an arrow
  (`→ ← ↑ ↓`, by the lane's dominant direction) pointing the way it flows.
- **Motion**: each lane's dash offset advances by `60 px/s × rate / fastest` on `requestAnimationFrame` (CSS animations
  restart when their duration changes, and rates change every second). Under `prefers-reduced-motion: reduce` the lanes
  don't move. The loop runs only while the map is open and the tab visible.
- Colours and type follow the player's dark panel (`#0d1014` ground, the chat's mono font).

## Opening it

- `Chat.svelte`: a ⤢ button beside "telemetry ▾", `aria-label={t('cowatch.telemetry.open')}`, `aria-expanded`.
- Its state lives in a small module store (`web/src/lib/cowatch/map-open.svelte.ts`), kept in `localStorage` like the
  chat's other choices (`cowatch-map`), since the chat is drawn inside the player and the map below it.
- `CowatchView.svelte` renders `<SwarmMap session={s} />` after the player while it's open and a film is on; opening it
  scrolls it into view.
- Fullscreen and the expanded player are unchanged: the map is part of the page, not the player.

## Testing

- `swarm-map.spec.ts`:
  - edges merge this browser's links and both ends' cards; this browser's measurement wins where it's an end, else
    the newer card; `relayed` if either says so; zero lanes absent; edges to people not in the room left out; `fastest`.
  - a room peer with no card and no link is a node with `known: false`.
  - `treeLayout` puts the source on the first row and each child below its parent; a parentless non-source peer on the
    last row.
  - `meshLayout` is deterministic for the same input, pins this browser top centre, keeps every node inside the box,
    and moves an existing node little when one node is added.
- One throwaway browser run (as for the cards): a tree session of six, the map opened on the host, screenshots checked.
  The sandbox needs `--disable-features=WebRtcHideLocalIpsWithMdns`.

## Out of scope

- Hover details, a legend, any new text.
- Changing the player, the chat's place, fullscreen, or the compact list.
- History (rates over time) and anything kept after the map closes.
