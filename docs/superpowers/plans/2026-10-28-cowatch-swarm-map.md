# Cowatch Swarm Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A map of the cowatch swarm under the player. People are nodes and links are lines. Colour shows round trip, width and moving dashes show bit rate per direction, and relayed links are dotted. A ⤢ button in the chat opens and closes it.

**Architecture:** One pure module, `swarm-map.ts`, holds the graph builder, the layouts and the drawing geometry, all unit-tested. A thin `SwarmMap.svelte` samples `session.telemetry()` every second and draws SVG, with the dashes moved by `requestAnimationFrame`. A tiny rune store carries the open state from the chat, which is drawn inside the player, to `CowatchView`, which draws the map below the player.

**Tech Stack:** TypeScript, Svelte 5 runes, SVG, vitest.

**Spec:** `docs/superpowers/specs/2026-10-28-cowatch-swarm-map-design.md`

## Global Constraints

- **No new translatable text.** No new keys in `web/src/lib/i18n/messages/**`.
  - Labels may only be names, numbers with `ms`, `kb/s`, `Mb/s`, `%` or `s`, the arrows `→ ← ↑ ↓`, `—`, and the NAT and IP terms the compact panel already prints.
  - The ⤢ button's `aria-label` is `t('cowatch.telemetry.open')`.
  - No legend and no header strip.
- **Colours.**
  - Round trip under 50 ms is `#5fd3b5`, 50–150 ms is `#e3c867`, over 150 ms is `#ff7a6b`, and no RTT is grey `#7d858e`.
  - The map's ground is `#0d1014`.
- **Lines.**
  - Lane width is `1.5 + 1.1 × log2(1 + rate / 100_000)`, with the rate in bits per second.
  - P2P dashes are `9 3`; relayed dashes are `2 10` with round caps.
  - Dash speed is `60 px/s × rate / fastest`, and 0 when `fastest` is 0.
  - Under `prefers-reduced-motion: reduce` the lanes don't move. The animation loop runs only while the map is open and the tab is visible.
- **Size.**
  - The map is 1000 units wide in its viewBox and drawn at the page's full width.
  - Height is 340 px, plus 60 px per tree row past four or per 8 people past 8 in a mesh, up to 640 px.
- **Cards don't feed anything else.** The map is display-only, and nothing in the swarms changes.
- **Style.** Match the surrounding code: tabs, the dense one-line style, and doc comments in the same voice.
- **Testing.**
  - Run tests with `npx vitest run <file>` from `web/`.
  - svelte-check in a worktree with a symlinked `node_modules` needs a temporary tsconfig with `rootDirs` pointed at the worktree's `.svelte-kit/types`, deleted afterwards.

## Review Focus

1. **No film yet, or the network isn't up.** `session.telemetry()` returns null. The map must still draw everyone in the room as nodes, without throwing. Test in Task 1.
2. **Only this browser in the room, or no data flowing.** With one node, or with `fastest` at 0, the layout must have no NaN positions and the dash speed must be 0, not Infinity. Tests in Tasks 2 and 3.
3. **A loop in the room's parent data.** Stale rows during a reattach can form one, for example a→b and b→a. `treeLayout` must still end and place everyone. Test in Task 2.
4. **A link this browser has but hasn't measured a rate for yet.** This happens on the first sample. The edge is still drawn, with no lanes. Test in Task 1.
5. **A card naming someone who has left, or a card's link to this browser.** The first is left out. The second merges with this browser's own measurement and is not drawn twice. Test in Task 1.

---

### Task 1: The graph (`swarmGraph`)

**Files:**
- Create: `web/src/lib/cowatch/swarm-map.ts`
- Create: `web/src/lib/cowatch/swarm-map.spec.ts`

**Interfaces:**
- Consumes:
  - `Telemetry`, `LinkTelemetry`, `Rate` from `./telemetry`;
  - `Card` from `./cards`;
  - `PeerRow` from `./session.svelte` (fields used: `_id`, `name`, `hue`, `angle`);
  - `Reach` from `./webrtc`.
- Produces:
  ```ts
  export type MapNode = { id: string; name: string; hue: number; angle: number; me: boolean; known: boolean; nat?: string; ip?: Reach; share?: number; buffer?: number };
  export type MapLane = { rate: number };
  export type MapEdge = { a: string; b: string; rtt?: number; relayed: boolean; ab?: MapLane; ba?: MapLane };
  export type MapGraph = { nodes: MapNode[]; edges: MapEdge[]; fastest: number };
  export function swarmGraph(o: { me: string; peers: readonly PeerRow[]; snap: Telemetry | null; rates: ReadonlyMap<string, Rate>;
  	reach?: Reach; progress: (p: PeerRow) => number | undefined }): MapGraph
  ```
  - Edge `a`/`b` order is `a < b`. `ab` is the lane a→b.
  - `fastest` is the largest lane rate, or 0 when there are none.

- [ ] **Step 1: Write the failing tests** in `swarm-map.spec.ts`. Build helpers in the test:
  - `peer(id)`: a `PeerRow`-shaped literal cast `as PeerRow`, with `_id`, `name` and `hue`/`angle` numbers.
  - `card(id, at, links)`, as in `cards.spec.ts`.
  - `link(peer, path?)`: a `LinkTelemetry` with `kind: 'neighbour'`.

  Then:
  - `it('merges this browser’s links with both ends’ cards: its own measurement wins where it is an end, else the newer card')`:
    - Inputs:
      - `me = 'a'`; peers `a b c`;
      - `snap.links` has a link to `b` with `path.rttMs: 20`, local `host`, remote `srflx`;
      - `rates` is `b → { down: 1_000_000, up: 50_000 }`;
      - `snap.cards`: `b@1` with links `[{ peer: 'a', rtt: 99, down: 7, up: 7, relayed: false }, { peer: 'c', rtt: 40, down: 300_000, up: 2_000_000, relayed: false }]`, and `c@2` with links `[{ peer: 'b', rtt: 45, down: 2_100_000, up: 290_000, relayed: true }]`.
    - Expect:
      - edge `a–b`: `rtt: 20`, `ab: { rate: 50_000 }`, `ba: { rate: 1_000_000 }`, `relayed: false`;
      - edge `b–c`: `rtt: 45` (c's card is newer), `ab: { rate: 2_100_000 }` (b→c is c's `down`), `ba: { rate: 290_000 }`, `relayed: true`;
      - `fastest`: `2_100_000`;
      - exactly 2 edges.
  - `it('leaves out lanes of rate 0 and edges to people not in the room')`:
    - A card link with `up: 0` gives no `ab`.
    - A card from `b` linking `gone` adds no edge and no node.
  - `it('draws a link this browser has not measured yet as an edge without lanes')`: `rates` is empty, so edge `a–b` exists with no `ab` and no `ba`.
  - `it('draws everyone in the room when there is no telemetry')`:
    - `snap: null` gives three nodes and no edges.
    - Node `a` has `me: true, known: true`; the others have `known: false`.
  - `it('fills a node from this browser first and the card second')`:
    - `snap.nats.b = 'cone'` and b's card has `nat: 'symmetric', mapping: 'stable', ip: 'v4', buffer: 12`, so node b has `nat: 'cone'`, `ip: 'v4'`, `buffer: 12`, `known: true`.
    - Node a takes `snap.nat`, `reach` and `snap.buffer`.
    - `share` comes from `progress`.
- [ ] **Step 2: Run** `npx vitest run src/lib/cowatch/swarm-map.spec.ts`. Expected: FAIL, because the module is missing.
- [ ] **Step 3: Implement `swarmGraph`** per the Interfaces block and the spec's "What is drawn" section.
  - Each node's NAT is `snap.nats[id] ?? card.nat ?? card.mapping`; its own NAT is `snap.nat`.
  - IP comes from the link's `ip`, then the card's `ip`.
  - Buffer comes from the link's `buffer`, then the card's `buffer`.
  - RTT and relayed for this browser's links come from `link.path`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `swarm-map.ts` and `swarm-map.spec.ts` with the message `Cowatch swarm map: the graph of who is linked to whom, from this browser's links and everyone's cards`.

### Task 2: Layouts (`meshLayout`, `treeLayout`, `mapHeight`)

**Files:**
- Modify: `web/src/lib/cowatch/swarm-map.ts`
- Test: `web/src/lib/cowatch/swarm-map.spec.ts`

**Interfaces:**
- Consumes: `MapGraph` from Task 1.
- Produces:
  ```ts
  export type Placed = Map<string, { x: number; y: number }>;
  export const MAP_W = 1000;
  export const MARGIN = { x: 60, top: 45, bottom: 75 }; // room for a node's labels
  export function mapHeight(graph: MapGraph, rows?: number): number // rows: a tree's row count; omitted for a mesh
  export function meshLayout(graph: MapGraph, h: number, previous: Placed): Placed
  export function treeLayout(graph: MapGraph, parentOf: (id: string) => string | undefined, source: string | null, h: number): Placed
  export function treeRows(graph: MapGraph, parentOf: (id: string) => string | undefined, source: string | null): string[][]
  ```

- [ ] **Step 1: Write the failing tests:**
  - `mapHeight`:
    - a mesh of 8 gives 340, and a mesh of 9 gives 400;
    - a tree with 4 rows gives 340, and with 6 rows gives 460;
    - a mesh of 100 gives 640.
  - `treeRows`:
    - source `s`; `a` and `b` have parent `s`; `c` has parent `a`; `x` has no parent and isn't the source.
    - Expect `[['s'], ['a', 'b'], ['c'], ['x']]`, with rows in room (graph node) order.
    - With a parent loop (`p → q`, `q → p`), both end up on the last row, and the call returns.
  - `treeLayout`:
    - each child's `y` is greater than its parent's;
    - a lone child's `x` equals its parent's `x`;
    - every node is inside the margins.
  - `meshLayout`:
    - Same input twice gives equal results (`toEqual`).
    - This browser's node is at `{ x: MAP_W / 2, y: MARGIN.top }`.
    - Every node satisfies `MARGIN.x ≤ x ≤ MAP_W − MARGIN.x` and `MARGIN.top ≤ y ≤ h − MARGIN.bottom`.
    - With no NaN anywhere, including a graph of one node.
    - Lay out a 6-node graph, then add a 7th node linked to one of them, passing the first result as `previous`. No existing node moves more than 150.
    - A node with no edges ends farther from the box's centre than the median of the linked nodes.
- [ ] **Step 2: Run** `npx vitest run src/lib/cowatch/swarm-map.spec.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - `mapHeight` follows the spec's rule: 340, plus 60 per tree row past 4 or per 8 people past 8 in a mesh, capped at 640.
  - `treeRows` does a breadth-first search from `source` over children ordered by node order. Nodes it never reaches go on the last row, in node order.
  - `treeLayout` spaces rows evenly between the margins. Leaves are spread across the width, and each parent is centred over its children.
  - `meshLayout` is a fixed-iteration force layout (200 iterations):
    - pairwise repulsion;
    - springs along edges;
    - a weak pull towards the centre for nodes with edges only;
    - this browser pinned to its spot.
  - New nodes seed from a deterministic position derived from a hash of their id, on a circle around the centre. Existing nodes seed from `previous`.
  - Clamp to the margins after every iteration. Use no randomness.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** with the message `Cowatch swarm map: mesh and tree layouts`.

### Task 3: Drawing geometry (pure)

**Files:**
- Modify: `web/src/lib/cowatch/swarm-map.ts`
- Test: `web/src/lib/cowatch/swarm-map.spec.ts`

**Interfaces:**
- Consumes: `MapEdge` and `Placed` from Tasks 1 and 2.
- Produces:
  ```ts
  export const rttColour: (rtt?: number) => string // '#5fd3b5' | '#e3c867' | '#ff7a6b' | '#7d858e'
  export const laneWidth: (rate: number) => number // 1.5 + 1.1 * Math.log2(1 + rate / 100_000)
  export const laneSpeed: (rate: number, fastest: number) => number // px/s: 60 * rate / fastest, 0 if fastest is 0
  export type LaneShape = { from: string; to: string; x1: number; y1: number; x2: number; y2: number; width: number; rate: number;
  	label: { x: number; y: number; text: string } }
  export function lanesOf(edge: MapEdge, at: Placed, radius: number): LaneShape[]
  export function rateText(bits: number): string // '40 kb/s', '2.1 Mb/s'
  ```
  - Each lane is shortened by `radius + 6` at both ends.
  - When the edge has two lanes, each is offset 4 units to its own side of the centre line. A single lane sits on the centre line.
  - The label goes 19 units to the lane's side of the edge's midpoint. Its text is `rateText(rate)` with an arrow for the lane's dominant direction: `→` or `↓` after the text, `←` or `↑` before it.
  - `rateText` uses the panel's units: under 1 Mb/s, whole kb/s; from 1 Mb/s up, one decimal.

- [ ] **Step 1: Write the failing tests:**
  - `rttColour(undefined)`, `(49)`, `(50)`, `(150)` and `(151)` give the four colours, with 50 and 150 both in the middle band.
  - `laneWidth(0)` is `1.5`, and `laneWidth(100_000)` is `2.6`.
  - `laneSpeed(1, 0)` is `0`; `laneSpeed(50, 100)` is `30`.
  - `lanesOf`, for an edge `a–b` laid out horizontally with `a` at (100, 100) and `b` at (300, 100), radius 15:
    - with `ab` and `ba`, there are two lanes;
    - the a→b lane runs from x=121 to x=279, and its label text ends `' →'`;
    - the two lanes' `y` values differ by 8;
    - with only `ab`, there is one lane on y=100.
  - `rateText(40_000)` is `'40 kb/s'`; `rateText(2_100_000)` is `'2.1 Mb/s'`.
- [ ] **Step 2: Run.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement** per the Interfaces block.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** with the message `Cowatch swarm map: lane geometry, colours and speeds`.

### Task 4: The map on the page

**Files:**
- Create: `web/src/lib/cowatch/map-open.svelte.ts`
- Create: `web/src/lib/cowatch/SwarmMap.svelte`
- Modify: `web/src/lib/cowatch/Chat.svelte` (the button beside "telemetry ▾")
- Modify: `web/src/lib/cowatch/CowatchView.svelte` (draw the map after the player)

**Interfaces:**
- Consumes:
  - from Tasks 1–3: `swarmGraph`, `meshLayout`, `treeLayout`, `treeRows`, `mapHeight`, `lanesOf`, `rttColour`, `laneSpeed`, `MAP_W`, `Placed`;
  - `rates` from `./telemetry`;
  - `hueColor` from `./Disc.svelte`;
  - `session.telemetry(measure)`, `session.room`, `session.me`, `session.reach`, `session.progress(p)`, `session.parent(p)`.
- Produces:
  - `export const mapView: { open: boolean }`, a `$state` object in `map-open.svelte.ts`, initialised from `localStorage['cowatch-map'] === 'open'`. Writes are wrapped in try/catch, like Chat's `kept` and `keep`.

- [ ] **Step 1: The store and the button.**
  - `map-open.svelte.ts` exports `mapView`, persisted on change.
  - In `Chat.svelte`, add next to the existing telemetry toggle a `<button type="button" class="people" aria-label={t('cowatch.telemetry.open')} aria-expanded={mapView.open} onclick={() => (mapView.open = !mapView.open)}>⤢</button>`. Match the toggle's style and size. The glyph is `aria-hidden` if it's in a span.
- [ ] **Step 2: `SwarmMap.svelte`.**
  - Every 1 s, take `session.telemetry(ticks++ % 2 === 0)` and compute `rates(before, next)`, as `Telemetry.svelte` does. Then build the graph.
  - Lay it out:
    - in a mesh room (`session.room.mode === 'mesh'`), with `meshLayout(graph, h, previous)`, keeping `previous` across ticks;
    - in a tree room, with `treeLayout(graph, (id) => session.parent(row(id)), session.room.film?.source ?? null, h)`.
  - Render an SVG with `viewBox="0 0 {MAP_W} {h}"`, width 100%, and ground `#0d1014`, drawn in this order:
    1. **Edges.** For each edge, a faint band (stroke-opacity .1, width 10 or 18 with two lanes, round caps) in `rttColour(edge.rtt)`.
    2. **Lanes.** Each lane from `lanesOf`, with dasharray `9 3`, or `2 10` with round caps when relayed.
    3. **Round-trip pills.** An `N ms` pill at each edge's midpoint (rect `rx` 8, ground fill, stroke in the edge colour at .5 opacity). Leave it out when `rtt` is undefined.
    4. **Rate labels,** on a ground backing.
    5. **Nodes:**
       - a ring, radius 20, filled to `share` with `stroke-dasharray`;
       - a disc, radius 15, half in `hueColor(hue)`, rotated as `Disc.svelte` does;
       - a white outline when `me`;
       - a hollow dashed disc when not `known`.
       - Three label lines under the node on a backing: name; `nat · ip` (`—` when unknown); `share% · +N s`, leaving out parts that are missing.
  - Motion:
    - One `requestAnimationFrame` loop advances each lane's `stroke-dashoffset` by `laneSpeed(rate, graph.fastest) × dt`, keyed by `from>to`. Set offsets through element refs, not reactive state, so Svelte doesn't re-render at 60 fps.
    - Skip the loop when `matchMedia('(prefers-reduced-motion: reduce)').matches` or `document.hidden` is true.
    - Stop everything on destroy.
  - Use `{@const}` and `$derived` only as `Telemetry.svelte` does.
  - Write a header comment in the voice of `Telemetry.svelte`'s.
- [ ] **Step 3: Wire the view.**
  - In `CowatchView.svelte`, after the `{#key s.film.id}` player block (inside the branch where the player shows), render `{#if mapView.open}<SwarmMap session={s} />{/if}`.
  - When it opens, scroll it into view once (`scrollIntoView({ block: 'nearest', behavior: 'smooth' })` on mount).
- [ ] **Step 4: Check.**
  - From `web/`, run `npx vitest run src/lib/cowatch/` and svelte-check with the temporary tsconfig. Expected: PASS, and 0 errors.
  - `git diff --stat -- src/lib/i18n` must be empty.
- [ ] **Step 5: Run it.** Budget: one throwaway Playwright script, kept outside `web/e2e` and deleted afterwards, at most 3 runs.
  - Base it on `web/e2e/cowatch.spec.ts`: a tree session of six, plus a mesh session of four if time allows. Launch Chromium with `--disable-features=WebRtcHideLocalIpsWithMdns`.
  - Open the map on the host and take a screenshot. Check:
    - every person appears;
    - links have lanes and labels;
    - no node overlaps another;
    - the console shows no errors.
  - Save the screenshots to `/private/tmp/claude-501/-Users-jmz-git-learnsubs/17b314ab-4555-47a8-925c-178b61f9dcb3/scratchpad/` and give their paths in the report.
- [ ] **Step 6: Commit** with the message `Cowatch swarm map: under the player, opened by ⤢ beside telemetry in the chat`.
