# Cowatch brought relays Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a signed-in controller bring the TURN relay saved on their account to a cowatch session, and let peers
that might need it offer every brought relay to ICE, replacing the server-signed coturn setup.

**Architecture:** The relay lives on the bringer's `users` row; `cowatchPeers.relay` points at it while they bring it,
and `cowatch.relays` reads it on demand for online members. The session probes its own NAT mapping once; the swarms'
`ice(relay)` asks for relays on links that might need them, and the session adds them when the mapping varies.

**Tech Stack:** SvelteKit 5 (runes), Convex (+ `@convex-dev/auth`, `convex-test`), vitest, WebRTC.

**Spec:** `docs/superpowers/specs/2026-10-28-cowatch-brought-relays-design.md`

Work on a branch `feat/cowatch-brought-relays` (not `main`). All commands run in `web/`.

## Global Constraints

- Relay URLs: 1 to 4, each `turn:` or `turns:` with a host and a port, optionally `?transport=udp` or `?transport=tcp`;
  no credentials in a URL. Username and password non-empty, at most 256 characters each.
- At most 4 relays handed to a peer, identical entries once, in the order their bringers joined.
- The password is never returned to a page, logged, or put in a diagnostic report. Reports name relays by position,
  never by host or URL.
- The public `cowatch.room` query never carries a user id.
- Relay list cached 30 s per page; mapping probe at most 3 s.
- No new tables. Nothing written per connection.
- Translations follow CLAUDE.md "Translating the site": written by Claude, `messages/sources/<code>.json` kept equal to
  the English, `node --import tsx scripts/check-catalogue.ts <code>` at 0 problems.
- Never push to `main` or run `./deploy`.

## Review Focus

1. A controller who brought a relay loses control or leaves: `cowatch.relays` must stop handing theirs out
   immediately (Task 3 test `stops handing out a relay when its bringer loses control, leaves or clears it`).
2. A relay with a wrong password: reported as `auth` on the link, not as a generic ICE failure (Task 4 test
   `classifies relay errors by position`).
3. A peer re-saves the `/you` form without retyping the password: the saved password stays (Task 2 test
   `keeps the saved password when saved with a blank one`).
4. A tree viewer whose parent link went through a relay: refuses children, so the film doesn't cross the relay twice
   (Task 5 test `answers full while its parent link is relayed`).
5. Lanes of a relayed neighbour: they must ask for relays too, or every lane after the first fails (Task 5 test
   `opens lanes with relays when the first link asked for them`).

---

### Task 1: Relay validation, old relay setup removed

**Files:**
- Modify: `convex/cowatchIce.ts` (replace `iceServersFor` with `checkRelay`)
- Modify: `convex/cowatch.ts:17-35` (delete `relayAccess` and `iceServers`)
- Test: `convex/relays.spec.ts` (create)

**Interfaces:**
- Produces: `type Relay = { urls: string[]; username: string; credential: string }`;
  `checkRelay(r: Relay): Relay` (trimmed copy, throws `userError('relay.invalid')` on anything outside Global
  Constraints); `MAX_RELAYS = 4`. `IceServer` and `STUN_SERVERS` unchanged.

- [ ] **Step 1: Write the failing tests** in `convex/relays.spec.ts`, `describe('checkRelay')`:
  - accepts `{ urls: ['turn:free.expressturn.com:3478', 'turn:free.expressturn.com:3478?transport=tcp'], username: 'u', credential: 'p' }` unchanged.
  - accepts `turns:relay.example.org:443` and `turn:[2001:db8::1]:3478`.
  - throws for: no URLs; 5 URLs; `stun:x:3478`; `turn:x` (no port); `turn:user:pw@x:3478`; `turn:x:3478?transport=sctp`; empty username; empty password; a 257-character username.
  - trims whitespace around each URL and drops blank lines.
- [ ] **Step 2: Run** `npx vitest run convex/relays.spec.ts` → FAIL (`checkRelay` not exported).
- [ ] **Step 3: Implement `checkRelay`** in `convex/cowatchIce.ts`; delete `iceServersFor`; delete `relayAccess` and `iceServers` from `convex/cowatch.ts`. Use the URL regex already in `iceServersFor` as the base, adding the required `:port`.
- [ ] **Step 4: Run** `npx vitest run convex/relays.spec.ts` → PASS. `npm run check` will fail on `api.cowatch.iceServers` in `session.svelte.ts`; leave that for Task 6.
- [ ] **Step 5: Commit** `git commit -m "Cowatch relays: checkRelay; the server-signed coturn relay is gone"`

### Task 2: A relay saved on the account

**Files:**
- Modify: `convex/schema.ts:58-66` (add `relay` to `users`)
- Create: `convex/relays.ts`
- Test: `convex/relays.spec.ts` (modules list includes `'./relays.ts'`; sign in with `t.withIdentity({ subject: \`${userId}|session\` })` as `convex/economy.spec.ts` does)

**Interfaces:**
- Consumes: `checkRelay`, `Relay` (Task 1).
- Produces: `users.relay: v.optional(v.object({ urls: v.array(v.string()), username: v.string(), credential: v.string() }))`;
  `api.relays.mine` (query, no args) → `{ urls: string[]; username: string } | null`;
  `api.relays.save` (mutation, `{ urls: string[]; username: string; credential: string }`, blank `credential` keeps the saved one);
  `api.relays.clear` (mutation, no args).

- [ ] **Step 1: Write the failing tests:**
  - `returns the caller's relay without its password`: save as Ana, `mine` as Ana equals `{ urls, username }` and has no `credential` key.
  - `shows nobody else's relay`: `mine` as Bo is `null`; `mine` signed out is `null`.
  - `keeps the saved password when saved with a blank one`: save with `'p1'`, save again with `''` and new URLs, the `users` row has `credential: 'p1'` and the new URLs.
  - `refuses a blank password when none is saved` and `refuses to save signed out`.
  - `clears it`: after `clear`, `mine` is `null` and the row has no `relay`.
- [ ] **Step 2: Run** `npx vitest run convex/relays.spec.ts` → FAIL.
- [ ] **Step 3: Implement** `convex/relays.ts` with `getAuthUserId`; `save` runs `checkRelay` on the merged relay.
- [ ] **Step 4: Run** `npx vitest run convex/relays.spec.ts` → PASS.
- [ ] **Step 5: Commit** `git commit -m "Relays: one saved on the account; its password never goes back to the page"`

### Task 3: Bringing a relay to a session

**Files:**
- Modify: `convex/schema.ts:300-318` (add `relay` to `cowatchPeers`)
- Modify: `convex/cowatch.ts` (`bring`, `relays`; `room` maps `relay` to a boolean)
- Test: `convex/cowatch.spec.ts` (add `'./relays.ts'` to `modules` if the tests save relays through `api.relays.save`)

**Interfaces:**
- Consumes: `users.relay`, `MAX_RELAYS`, `IceServer`.
- Produces: `cowatchPeers.relay: v.optional(v.id('users'))`;
  `api.cowatch.bring` (mutation, `{ peer, secret, on: boolean }`);
  `api.cowatch.relays` (query, `{ peer, secret }`) → `IceServer[]` (`{ urls, username, credential }` each);
  `api.cowatch.room` peers carry `relay?: true`.

- [ ] **Step 1: Write the failing tests:**
  - `lets a signed-in controller with a saved relay bring it`: Ana (controller, signed in, relay saved) brings; Bo's `relays` returns her relay; `room` shows Ana with `relay: true` and no user id anywhere in the result (`JSON.stringify(room)` doesn't contain her user id).
  - `refuses to bring for a non-controller, a signed-out caller, or an account without a relay` (three cases, each throws).
  - `stops handing out a relay when its bringer loses control, leaves or clears it` (three cases: `grant` control false, `leaveNow`, `relays.clear`; Bo's `relays` returns `[]` after each).
  - `refuses relays to someone not in the session` (a peer of another room, an offline peer).
  - `hands out identical relays once and at most four`: five controllers bring, two with identical relays → 4 entries, in bring order.
  - `bring off unsets it`.
- [ ] **Step 2: Run** `npx vitest run convex/cowatch.spec.ts` → FAIL.
  - `keeps a brought relay across rejoin`.
- [ ] **Step 3: Implement.** `bring` uses the existing `controller(ctx, peer, secret)` and `getAuthUserId`. `relays` uses `me`, requires `p.online`, reads `onlineIn(ctx, room)`, keeps peers with `control && relay`, in the peers' `_creationTime` order (the order their bringers joined; no bring time is stored). `room` strips `relay` the same way it strips `secret`.
- [ ] **Step 4: Run** `npx vitest run convex/` → PASS.
- [ ] **Step 5: Commit** `git commit -m "Cowatch: a controller brings their relay; members read it from their account while they do"`

### Task 4: Diagnostics and the mapping probe

**Files:**
- Modify: `src/lib/cowatch/webrtc.ts` (`Candidates` relay tracking, `Diagnostic.relay`, `probeMapping`)
- Modify: `src/lib/cowatch/transport.ts:60`, `src/lib/cowatch/tree/transport.ts:35` (build `Candidates` in the constructor from `pc.getConfiguration().iceServers`)
- Test: `src/lib/cowatch/webrtc.spec.ts`

**Interfaces:**
- Produces: `type RelayAnswer = 'answered' | 'auth' | 'unreachable' | 'none'`; `Diagnostic.relay?: readonly RelayAnswer[]`
  (present only when the link was given relays; position = position in its `iceServers` among `turn:`/`turns:` entries);
  `probeMapping(config: RTCConfiguration, make?: (c: RTCConfiguration) => RTCPeerConnection, ms = 3000): Promise<Mapping>`.
- `Candidates.gathered` records `answered` for a `relay` candidate whose `url` matches a relay's URL; `error(code, url)`
  records `auth` for 401 and `unreachable` for 701 on the matching relay, never downgrading `answered`.

- [ ] **Step 1: Write the failing tests:**
  - `classifies relay errors by position`: `new Candidates([...STUN_SERVERS, { urls: 'turn:a.example:3478', username: 'u', credential: 'p' }, { urls: 'turn:b.example:3478', username: 'u', credential: 'p' }])`; `error(401, 'turn:a.example:3478')`, `error(701, 'turn:b.example:3478')` → `report('complete').relay` equals `['auth', 'unreachable']`; then a relay candidate gathered with url `turn:a.example:3478` → `['answered', 'unreachable']`.
  - `has no relay field without relays`: default `Candidates()` → `report(...)` has no `relay` key.
  - `never puts relay hosts or credentials in a report`: `JSON.stringify(report)` contains neither `a.example` nor `'p'` as a value.
  - `probeMapping` with a fake `make` emitting two srflx lines with one address and two ports from two STUN URLs → `'varies'`; one srflx → `'stable'`; no end-of-candidates within `ms` → `'unknown'` (fake timers); the fake connection is closed in all three.
- [ ] **Step 2: Run** `npx vitest run src/lib/cowatch/webrtc.spec.ts` → FAIL.
- [ ] **Step 3: Implement**, then switch both transports' `Candidates` to `new Candidates(pc.getConfiguration().iceServers ?? STUN_SERVERS)` built in the constructor, and include `relay` in `update()` via `candidates.report`.
- [ ] **Step 4: Run** `npx vitest run src/lib/cowatch/` → PASS.
- [ ] **Step 5: Commit** `git commit -m "Cowatch reports: each relay's answer by position; a NAT mapping probe"`

### Task 5: Which links ask for relays

**Files:**
- Modify: `src/lib/cowatch/swarm.ts` (`ice` type; `gather()` → `ice(false)`; `attempt(..., reverse)` passes `relay` on the second attempt; lanes; incoming)
- Modify: `src/lib/cowatch/tree/swarm.ts` (same; refuse kids on a relayed parent link at line 452)
- Modify: `src/lib/cowatch/transport.ts`, `src/lib/cowatch/tree/transport.ts` (`Link.relay: boolean` readonly, set from the constructor; `Link.relayed(): boolean` = selected `pair` has `relay` on either side)
- Modify: `src/lib/cowatch/mesh-network.svelte.ts:34`, `src/lib/cowatch/tree/network.ts:28` (`ice` type)
- Test: `src/lib/cowatch/swarm.spec.ts`, `src/lib/cowatch/tree/swarm.spec.ts`

**Interfaces:**
- Produces: `type Ice = (relay: boolean) => Promise<RTCConfiguration>` exported from `webrtc.ts`; both swarms'
  constructors take `ice: Ice` (default `async () => DEFAULT_ICE`); `connect(..., relay: boolean)` calls `this.ice(relay)`
  and passes `relay` to the `Link`.
- Rules: a dial's first attempt `relay = false`, its second (`!reverse` retry) `relay = true`; incoming links
  `relay = false` (the session adds relays when the mapping varies); a lane `relay = neighbour's main link.relay`;
  the mesh's NAT `gather()` `relay = false`.

- [ ] **Step 1: Write the failing tests** (record the `relay` argument the `ice` stub receives):
  - mesh `asks for relays on the second attempt of a dial, not the first`: first attempt fails → calls `[false, true]`.
  - mesh `opens lanes with relays when the first link asked for them`.
  - mesh `gathers its NAT class without relays`.
  - tree, same three for `attach`/`dial` and `openLane`.
  - tree `answers full while its parent link is relayed`: a parent link whose `relayed()` is true; an incoming `attach` gets `{ t: 'full' }`.
- [ ] **Step 2: Run** `npx vitest run src/lib/cowatch/swarm.spec.ts src/lib/cowatch/tree/swarm.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/lib/cowatch/` → PASS.
- [ ] **Step 5: Commit** `git commit -m "Cowatch: second attempts and their lanes ask for relays; a tree peer on a relayed parent takes no children"`

### Task 6: The session: probe, relays, interface

**Files:**
- Modify: `src/lib/cowatch/session.svelte.ts:96,119,197-206,350` (`mapping`, `relayCount`, `relayBrought`, `getIce(relay)`, `bring(on)`)
- Modify: `src/lib/cowatch/SessionBar.svelte` (switch, relay marks, notes)
- Modify: `src/lib/cowatch/CowatchView.svelte:70,124`, `src/lib/cowatch/ConnectionDiagnostics.svelte:8,21`
- Modify: `src/lib/i18n/messages/en/cowatch.json` (English only; other languages in Task 8)

**Interfaces:**
- Consumes: `api.cowatch.relays`, `api.cowatch.bring`, `api.relays.mine`, `probeMapping`, `Ice`.
- Produces on `Session`: `mapping = $state<Mapping>('unknown')`; `relayCount = $state(0)` (relays in the last
  config handed out); `relayBrought` (derived: some online controller in the room has `relay`); `bring(on: boolean): Promise<void>`.
- `getIce(relay)`: `relay || mapping === 'varies'` → STUN plus `await relays()`, else STUN only;
  `relays()` cached 30 s, refetched after expiry or after `bring`. The probe runs in `begin()` (start and rejoin) with `{ iceServers: STUN_SERVERS }`.
- Report top level: `relays: relayCount` and `mapping` replace `relayConfigured`.
- English messages (exact copy):
  - `cowatch.bar.bring`: `Bring my relay`
  - `cowatch.bar.bringHint`: `Anyone in this session can use it while you bring it.`
  - `cowatch.bar.relayFrom`: `Relay from {name}`
  - `cowatch.bar.noteDirect`: `Films go between browsers, each passing them on to at most four more. Everyone’s browser fetches the whole film as fast as it can. Connections are direct; nobody has brought a TURN relay. Chat, signalling and playback state use the server.`
  - `cowatch.bar.noteRelay`: `Films go between browsers, each passing them on to at most four more. Everyone’s browser fetches the whole film as fast as it can. A TURN relay someone brought can carry the encrypted film when a direct connection is unavailable. Chat, signalling and playback state use the server.`
  - `cowatch.diag.direct`: `Direct connections only; nobody has brought a TURN relay. Details omit addresses, session links, SDP and credentials.`
  - `cowatch.diag.relay`: `A TURN relay was brought; direct connections are preferred. Details omit addresses, session links, SDP and credentials.`
  - `cowatch.view.noRelay`: `Neither negotiation direction reached an available supplier or peer bridge. Nobody has brought a TURN relay; a controller with one saved on their account can bring it.`
  - `cowatch.about.body`: replace the last two sentences with `The workaround is a relay, which anyone who has one can save on their account and bring to a session. We’re not ready to fully polish this yet.`

- [ ] **Step 1: Implement** the session changes and interface (no unit test harness exists for `Session`; the logic it
  owns beyond wiring is in `probeMapping`, tested in Task 4, and the swarms' rules, tested in Task 5).
- [ ] **Step 2: Run** `npm run check` → 0 errors; `npm test` → PASS; `node --import tsx scripts/check-catalogue.ts en` → 0 problems (other languages will report the changed English as stale until Task 8).
- [ ] **Step 3: Check in a browser** (`npm run dev`, two windows): the switch shows only for a signed-in controller with a relay saved; turning it on shows "Relay from <name>" to the other window; the diagnostics report shows `mapping` and `relays`.
- [ ] **Step 4: Commit** `git commit -m "Cowatch: bring a relay from the session bar; the session probes its mapping and hands relays to links that might need them"`

### Task 7: The Relay section on `/you`

**Files:**
- Modify: `src/routes/you/+page.svelte` (a section after the account section, signed in only)
- Modify: `src/lib/i18n/messages/en/site.json`

**Interfaces:**
- Consumes: `api.relays.mine`, `api.relays.save`, `api.relays.clear`, `checkRelay` (client-side check before saving, same messages).
- English messages (exact copy):
  - `site.you.relay`: `Relay`
  - `site.you.relayIntro`: `A TURN relay connects people in a cowatch session whose networks can’t reach each other directly. Save one here, then bring it to a session you control. Anyone in that session can use it while you bring it.`
  - `site.you.relayUrls`: `Relay URLs, one per line`
  - `site.you.relayUsername`: `Username`
  - `site.you.relayPassword`: `Password`
  - `site.you.relayPasswordSaved`: `Saved; type a new one to replace it`
  - `site.you.relaySave`: `Save relay`
  - `site.you.relayRemove`: `Remove relay`
  - `site.you.relaySaved`: `Relay saved.`
  - `site.you.relayInvalid`: `Use 1 to 4 turn: or turns: URLs with a host and port, and a username and password.`

- [ ] **Step 1: Implement** the form: URLs textarea pre-filled from `mine`, username pre-filled, password empty with `relayPasswordSaved` as its placeholder when one is saved; Save calls `save` (errors show `relayInvalid`), Remove calls `clear`.
- [ ] **Step 2: Run** `npm run check` → 0 errors; `node --import tsx scripts/check-catalogue.ts en` → 0 problems.
- [ ] **Step 3: Check in a browser:** save expressturn's URLs, reload, URLs and username come back and the password field is empty; save again without a password keeps it (bringing still works); Remove empties the form.
- [ ] **Step 4: Commit** `git commit -m "You: save a relay on your account"`

### Task 8: Every other catalogue

**Files:**
- Modify: `src/lib/i18n/messages/<code>.json` and `src/lib/i18n/messages/sources/<code>.json` for every code in `src/lib/i18n/messages/` (76)

Batches of about 15 languages, each batch its own commit, per CLAUDE.md "Translating the site". Every changed or
added key from Tasks 6 and 7 (9 cowatch, 10 site), read against the English with the language's grammar and
terminology (TURN stays TURN; "relay" one term throughout; `{name}` placement).

- [ ] **Step 1: Per batch:** write the messages, set `sources/<code>.json` to the English each was written from, run
  `node --import tsx scripts/check-catalogue.ts <code>` for each → 0 problems.
- [ ] **Step 2: Commit per batch** `git commit -m "Catalogues: brought relays (<codes>)"`.
- [ ] **Step 3: Report** the languages where the translation is least certain.

### Task 9: Whole-branch verification

- [ ] **Step 1: Run** `npm run check` → 0 errors; `npm test` → all pass; `../deploy --status` lists `web` as changed.
- [ ] **Step 2: Live check (only if the owner gives relay credentials):** two browsers with
  `iceTransportPolicy: 'relay'` forced in a local build connect through it; a wrong password gives `relay: ['auth']`.
  Otherwise say the relay path was tested only with fakes.
- [ ] **Step 3: Tell the owner** it's ready to push, and to run `npx convex env list --prod` and
  `npx convex env remove --prod TURN_URLS` / `TURN_SECRET` for any that are set.
