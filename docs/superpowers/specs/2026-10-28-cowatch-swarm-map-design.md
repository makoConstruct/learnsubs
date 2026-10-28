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
- No legend, no header strip, one new message only (the ⤢ button's name, "network map"). Labels are names, numbers with units (`ms`, `kb/s`, `Mb/s`, `%`,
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
function swarmGraph(o: { me: string; peers: PeerRow[]; snap: Telemetry | null; rates: Map<string, Rate>; reach?: Reach;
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
  the card with the newer `at`. The round trip comes from the winning report, or, if it has none, from the newest report
  that has one (this browser's path may not be measured yet, and some browsers never report `currentRoundTripTime`).
  `relayed` is true if either report says so. A lane whose rate is 0 is absent. An edge to
  someone not in the room is left out.
- `fastest`: the largest lane rate in the graph (0 if none).

## Layout (`swarm-map.ts`)

```ts
type Placed = Map<string, { x: number; y: number }>;
function meshLayout(graph: MapGraph, h: number, previous: Placed): Placed
function treeLayout(graph: MapGraph, parentOf: (id: string) => string | undefined, source: string | null, h: number): Placed
```

The box is 1000 units wide (`MAP_W`) and `h` tall, with margins for the labels (60 at the sides, 45 above, 75 below).

- **Mesh**: a small force layout (repulsion between nodes, springs along edges, a pull to the centre), a fixed number
  of iterations, deterministic: new nodes start at positions derived from their id, existing ones from `previous`, so
  the drawing settles instead of jumping when someone joins or a link changes. This browser's node is pinned top centre.
  Unlinked nodes keep to the edges of the box. Every node stays inside the box with room for its labels.
- **Tree**: rows by depth from the film's source (a node with no parent; this browser's `Session.parent(p)` gives each
  peer's parent from the room). Children are centred under their parent, in room order. A peer with no parent who isn't
  the source (reconnecting) goes in a row of its own at the bottom.
- The map's height, in the box's units: for a tree, room for its rows 110 apart (`ROW`: a node's labels reach 64 below
  it, the next ring 22 above the next) inside the margins; for a mesh, 340 plus 60 per 8 nodes past 8. Either is clamped
  to 340–640. A tree's rows are spread evenly over the clamped height, so they are at least 110 apart up to five rows
  (fewer than three spread wider; past five they close up).
- **Glide**: each time the layout moves someone more than half a unit from where they are drawn (`shifted`; the mesh
  nudges by less from one measure to the next, and those land without one), or someone joins or leaves, the nodes (and their edges, pills and labels with them) move from where they
  are drawn to their new places over 600 ms, eased out on a cubic (0.875 of the way at half time). A node new to the
  layout appears in place; one that left is dropped. The glide moves the SVG attributes directly on
  `requestAnimationFrame`, not through Svelte. Under `prefers-reduced-motion: reduce` the drawing jumps.

## Drawing (`web/src/lib/cowatch/SwarmMap.svelte`)

Every second while open: take `session.telemetry(measure)` (measuring paths every other second, as the panel does),
compute rates against the previous snapshot (`rates` in `telemetry.ts`), build the graph, lay it out, render SVG.

- **Node**: the person's disc (as `Disc.svelte` draws it, larger), a ring around it filled to their share, this
  browser's node outlined. Beneath: name (sans); `nat · ip`; `share% · +N s` (mono).
  A node that isn't `known` is a hollow dashed disc with `—` for its middle line.
- **Edge**: a faint wide band in the edge's colour; one lane per direction with data, offset to its own side of the
  centre line when there are two; lane width `1.5 + 1.1 × log2(1 + rate / 100 kb/s)`. Colour by round trip: under 50 ms
  `#5fd3b5`, 50–150 ms `#e3c867`, over 150 ms `#ff7a6b`; an edge with no RTT is grey. P2P lanes are dashed `9 3`; relayed
  lanes dotted (`2 10`, round caps).
- **Labels**: on the edge, a pill with `N ms`; beside it, on each lane's side, that lane's rate with an arrow
  (`→ ← ↑ ↓`, by the lane's dominant direction) pointing the way it flows, pushed clear of the pill beside an edge
  running up or down. The pill and the rate labels go together at a share `t` of the way along the edge (`spotsOf`), one
  of 0.5, 0.45, 0.55, 0.4, 0.6, … out to 0.2 and 0.8 (`SPOTS`, tried in that order) where their boxes clear every node (its
  ring and labels) and every other edge's. An edge keeps its spot from the measure before while it is still clear, unless another
  placement labels more edges (spots dropped with the film); otherwise it takes the first clear one; with none, it may take one that a single edge placed
  before it blocks, if that edge can move to another of its own clear of the rest (one move, no further). That is run
  four ways: on `SPOTS` and on the coarser 0.5, 0.4, 0.6, 0.3, 0.7 (`COARSE`, which packs some dense meshes better),
  each with the edges with the fewest spots clear of the nodes first and with them by their ends alone (ties always by
  their ends, so the order holds between measures). The way that labels the most edges wins; on a tie, the one that
  keeps the most at their spots from before, then `SPOTS`, then the fewest first. An edge where
  none clears is drawn without its pill and rate labels (colour, width and moving lanes still show), since piled up
  they can't be read. In a dense mesh that is many of them: a full mesh of four as `meshLayout` lays it out labels 5 of
  its 6 edges (no choice of spots does better); with plain number formatting a full mesh of eight labels 5 of 28,
  and 12 people with 8 links each 8 of 48 (counts shift a little with the locale's number widths).
- **Text halos**: every text has a halo in the ground's colour (`paint-order: stroke; stroke: #0d1014; stroke-width: 4px;
  stroke-linejoin: round`), so lanes stop short of the letters whatever the font; no backing rects. The pill keeps its
  rounded rect. The boxes `spotsOf` places follow the drawn text: mono at 0.6 em a character, names in the sans font at
  0.6 em a letter and a whole em for wide ones (Chinese, Japanese, Korean, emoji), each with the halo's 2 either side.
- **Direction**: the `<svg>` is `direction="ltr"`. The page is right to left in Arabic, Hebrew, Persian and Urdu, and
  SVG inherits it, which would flip `text-anchor` (labels growing over their edges) and move the arrows by bidi. A
  centred name in a right-to-left script still renders correctly.
- **Phone width**: the `<svg>` is at least 720 px wide (scaled to a phone's 375 px, its text would be about 4 px) and
  the map's box scrolls sideways inside itself (`overflow-x: auto`); the page doesn't.
- **Screen readers**: the `<svg>` is `aria-hidden`; the compact telemetry list is the accessible equivalent.
- **Motion**: each lane's dash offset advances by `60 px/s × rate / fastest` on `requestAnimationFrame` (CSS animations
  restart when their duration changes, and rates change every second). Under `prefers-reduced-motion: reduce` the lanes
  don't move. The loop runs only while the map is open, on screen (an `IntersectionObserver` stops and restarts it) and
  the tab visible, and only while something moves: a glide, or a lane with a rate. Otherwise it stops until the next
  measure.
- Colours and type follow the player's dark panel (`#0d1014` ground, the chat's mono font).

## Opening it

- `Chat.svelte`: a ⤢ button beside "telemetry ▾", `aria-label` and `title` `t('cowatch.telemetry.map')` ("network map", the one message this feature adds, approved by
  the user), `aria-expanded`, shown
  only where the map can appear: `CowatchView` sets Chat's `map` prop in the player's `side` snippet, and not over the
  picture in fullscreen (its `overlay` flag); not in the chat drawn alone (no film, or the film unreachable). In
  fullscreen with the chat beside the picture the snippet can't tell, so ⤢ shows there.
- Its state lives in a small module store (`web/src/lib/cowatch/map-open.svelte.ts`), kept in `localStorage` like the
  chat's other choices (`cowatch-map`), since the chat is drawn inside the player and the map below it.
- `CowatchView.svelte` renders `<SwarmMap session={s} />` after the player while it's open and a film is on; opening it
  with ⤢ scrolls it into view (`reveal`, cleared once the map has done so), and coming back with the page doesn't.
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
  - an edge's round trip falls back to the newest report that has one.
  - `spotsOf` moves crossing edges' labels apart, keeps a lone edge's in the middle, labels a full mesh of four as many
    edges as any choice of spots could, a full mesh of eight as many as first fit did, and in a crowded mesh (12 people,
    48 edges) places more than first fit did and
    gives the rest no spot, every placed box clearing every other and the nodes; it is the same whatever order the edges
    come in, and keeps a previous spot while clear; `labelBox` and `nameWidth` measure the drawn text and halo.
  - the glide's easing and its from/to merge; `shifted` ignores moves of half a unit or less.
- One throwaway browser run (as for the cards): a tree session of six, the map opened on the host, screenshots checked.
  The sandbox needs `--disable-features=WebRtcHideLocalIpsWithMdns`.

## Out of scope

- Hover details, a legend, any new text.
- Changing the player, the chat's place, fullscreen, or the compact list.
- History (rates over time) and anything kept after the map closes.
