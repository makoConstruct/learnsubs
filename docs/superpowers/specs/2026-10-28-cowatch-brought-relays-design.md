# Cowatch relays that controllers bring

After the mesh (main `02ff256`).

## Why

A peer's report from 27 Oct 2026 showed 12 links in a row failing at ICE (`dtlsAtFailure: "new"` on all of them): one
host candidate and two srflx, one per STUN server, so a NAT that maps each destination to its own port (`varies`).
Against peers behind ordinary filtering NATs no direct path exists, and with no relay configured nothing could have
connected it.

Today the relay is ours: `TURN_URLS` and `TURN_SECRET` in Convex sign short-lived coturn credentials
(`convex/cowatchIce.ts`, `iceServers` and `relayAccess` in `convex/cowatch.ts`). Neither is set, and running a relay
means paying for everyone's relayed traffic. The mesh spec (`2026-10-25-cowatch-mesh-design.md`) said "No TURN, now or
later"; this replaces that line.

## The model

- A person saves one relay on their account (`/you`): its URLs, username and password. Static credentials on a fixed
  port are enough, e.g. `turn:free.expressturn.com:3478`.
- In a session, a controller who has one saved can **bring** it. That is the only control in the session: no entry
  form, no test button.
- Everyone in a session where a controller brought a relay may use it. Keeping the credentials safe is a matter of trust
  between the person who brought it and the people they share the session link with. Our server holds no relay of its
  own and signs nothing.
- A relay is used only where a link might need it, and then every relay brought to the session is offered to ICE at
  once, which tests them in parallel and keeps the best pair that works. Direct pairs still win whenever they work.

## Server (Convex)

Database reliance stays minimal: no new tables, no copies of credentials, nothing written per connection.

**`users.relay`** (optional): `{ urls: string[], username: string, credential: string }`. 1 to 4 URLs, each
`turn:` or `turns:` with a host and a port and at most `?transport=udp` or `?transport=tcp`; no credentials in a URL.
Username and password are non-empty, at most 256 characters each. One validator, `checkRelay`, in
`convex/cowatchIce.ts`, used by the server and the `/you` form.

- `relays.mine` (query, `getAuthUserId`): the signed-in user's relay as `{ urls, username }`, or null. The password
  never goes back to the page.
- `relays.save` (mutation, signed in): checks and stores a relay. A blank password keeps the saved one, so the form can
  be re-saved without retyping it.
- `relays.clear` (mutation, signed in): removes it.

**`cowatchPeers.relay`** (optional `Id<'users'>`): set while this peer brings its account's relay.

- `cowatch.bring` (mutation, `{ peer, secret, on }`): `on` needs a controller who is signed in and has `users.relay`;
  it sets `relay` to their user id. Off unsets it. The cowatch client must call it signed in (check that the session's
  Convex client carries the auth token; if not, use the client `/you` uses).
- `cowatch.relays` (query, `{ peer, secret }`): for an online member of the room, the relays of the online peers in it
  that are still controllers and still have `relay` set, read from their users rows when asked: `IceServer[]`, identical
  entries once, at most 4, in the order their bringers joined. Turning the switch off, leaving, losing control or clearing
  the saved relay all stop new handouts at once, because every read checks again.
- `cowatch.room` hides the user id: each peer shows `relay: true` or nothing.
- `rejoin` leaves `relay` as it was; the peer is the same person.

**Removed:** `iceServersFor`, the `iceServers` action, `relayAccess`, and the `TURN_URLS`/`TURN_SECRET` env vars
(`npx convex env list --prod`, then `npx convex env remove --prod` for any that are set). `STUN_SERVERS` stays.

## Client

**Mapping probe.** When a session starts or rejoins, `probeMapping()` (in `webrtc.ts`) gathers on a throwaway
`RTCPeerConnection` with a data channel against the two STUN servers, runs the candidates through the existing
`Candidates.mapping()`, and closes it: about a second, at most 3 s, no other peer involved. The result (`stable`,
`varies`, `unknown`) is kept on the session for this page load.

**Which links get relays.** The swarms' `ice()` becomes `ice(relay: boolean)`. A link asks for relays when:
- this peer's mapping is `varies` (every link it dials or answers, from the first attempt); or
- it is the second attempt of a dial this peer makes (the one with the other end creating the offer), so a failed
  direct dial costs no more time than now.

Otherwise links are STUN only, as now. Only one end of a link needs a relay: its relay address takes checks from any
NAT, and TURN permissions are per IP, so a symmetric NAT on the other end doesn't matter.

**Getting relays.** `session.getIce(relay)` returns STUN only, or STUN plus `cowatch.relays`, fetched once and cached for
30 s (so a newly brought relay reaches the next link soon). There are at most 4 and ICE tests them all at once, so their
order doesn't matter. With no relay brought, `relay: true` gives STUN only.

**Relayed links in the tree.** A tree peer whose link to its parent selected a relay pair (local or remote candidate
type `relay`, from the `stats()` it already takes) answers `attach` with `full`, so the film crosses the relay once per
relayed viewer, not again for its children. The mesh is unchanged: limiting relayed links between neighbours who trade
in both directions needs its own design.

**Session interface.**
- `/you`: a Relay section for signed-in people: URLs (one per line), username, password (shown as saved, replaceable),
  Save and Remove. A line on what a relay is for and that anyone in a session they bring it to can use it.
- Session bar: for a controller signed in with a relay saved, a "Bring my relay" switch. The session bar shows "Relay
  from {name}" for each peer bringing one. The notes that say "no TURN relay is configured" say instead whether anyone
  has brought a relay.
- `cowatch.view.noRelay` (shown when unreachable) says nobody has brought a relay, and that a controller with one saved
  can bring it.
- `cowatch.about.body` says a relay "would have to be a paid feature"; it changes to say people can bring their own.

**Diagnostics.** `relayConfigured` becomes `relays`: how many relays this peer was given. Each link's report gains
`relay` per relay, by position in that list (not host name: a person's relay may be their own server, and reports get
pasted elsewhere): `answered` (gave a relay candidate), `auth` (icecandidateerror 401: wrong username or password),
`unreachable` (701), or `none`. The selected `pair` already shows `relay` as a candidate type when one is in use. The
report also gains this peer's `mapping` from the probe.

## Not in this

- Relays for sessions without a signed-in controller.
- Choosing among relays by anything but ICE's own tests and earlier success.
- Relay limits in the mesh; usage caps (the provider's own caps apply).
- A relay of ours.

## Testing

- `webrtc.spec.ts`: `checkRelay` (good and bad URLs, credentials in a URL, lengths); relay error codes to
  `auth`/`unreachable`; `probeMapping` on fake candidate streams (two ports → `varies`, one → `stable`, timeout →
  `unknown`).
- `convex/cowatch.spec.ts`: `relays.mine` returns no password and only the caller's; `bring` refuses non-controllers,
  signed-out callers and accounts without a relay; `cowatch.relays` refuses non-members, skips offline bringers,
  bringers without control and cleared relays, dedupes and caps at 4; `room` never carries a user id.
- `swarm.spec.ts` and `tree/swarm.spec.ts`: `ice(true)` on every link when the mapping is `varies`, on second attempts
  otherwise, never on first attempts of a `stable` peer; a tree peer on a relayed parent link answers `full`.
- Catalogues: every changed or added message in every language, written and reviewed per CLAUDE.md, and
  `node --import tsx scripts/check-catalogue.ts <code>` at 0 problems for each.
- One live check, if the owner provides relay credentials: two browsers forced to `iceTransportPolicy: 'relay'` connect
  through it, and a wrong password reports `auth`. Without them the relay path is tested only with fakes.
