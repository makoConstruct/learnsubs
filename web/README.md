# The learnsubs Archive (web)

SvelteKit 3 single-page app (static files, `build/`) with Convex as the backend and Cloudflare R2 for files.

```
npm install
npx convex dev        # keep running: pushes convex/ and writes PUBLIC_CONVEX_URL to .env.local
npx convex run seed   # once: puts prod's Tange Sazen entry in the local archive (convex/seed.ts)
npm run dev
npm test              # the renderer port against render.py's output, and the fingerprint
```

- `src/lib/render/`: `plan.ts` is a port of `learnsubs/render.py`'s timing and layout. `Subtitles.svelte` draws it over
  the video every frame, so theme changes apply instantly. The theme defaults are `../themes/default.json`.
  After changing `render.py`, regenerate `fixtures/B_kaworu.ref.json` and run the tests.
- `src/lib/render/timings.ts`: rebuilds a learnsub from the archive's timings file (`learnsubs/timings.py`) and the
  viewer's subtitle files, finding each cue by crc32 of its text. `src/lib/subs/parse.ts` reads SRT, WebVTT and ASS
  into the same canonical text as pysubs2.
- `src/lib/fingerprint.ts`: identifies a video file from its size and 16 sampled 64 KB chunks (BLAKE3).
- `src/lib/cowatch/`: watching together (`../cowatch design.md`). Whoever puts a film on sends it and its learnsub
  down a tree of WebRTC data channels (`swarm.ts`, `tree.ts`: at most four children per peer, STUN by default,
  optional TURN); `src/service-worker.ts` turns the arriving bytes into a URL the `<video>` plays.
  Convex (`convex/cowatch.ts`) carries signaling, presence, chat and the playback state. Nobody waits for anyone:
  `convex/cowatchRules.ts` has how peers follow, fall behind, catch up at pauses and join ahead. The session lives on
  while its tab browses the site, so a controller can find another film and put it on. `e2e/cowatch.spec.ts` covers it
  with real browsers.
- `convex/`: `entries` (the archive), `files` (fingerprint → entry), `jobs` + `jobLog` (making an entry).
  The pipeline gets jobs at `PIPELINE_URL` and reports progress to `POST <CONVEX_SITE_URL>/pipeline`.

To ship, run `../deploy` (see the root CLAUDE.md). It runs the tests, then `npm run deploy`, which pushes `convex/` to the
production deployment, builds the site against it, and deploys the Worker (`wrangler.jsonc`) serving `build/` at
learnsubs.dreamshrine.org. It also checks that the site serves the new build.

Deployment env (`npx convex env set ...`): `R2_BUCKET R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_TOKEN`,
`PIPELINE_URL PIPELINE_SECRET`.

## Cowatch connectivity and diagnostics

Offers and answers are sent immediately; ICE candidates trickle through the same Convex signalling mailbox,
including candidates discovered after three seconds. Signals that arrive before the matching film is ready stay
unacknowledged until it can process them. Both browsers should reload after deploying this protocol change.

Connection negotiation and film ownership are independent. A viewer first tries creating the offer; if setup,
signalling or connectivity fails, it asks the supplier to offer on a fresh connection and answers that instead.
The supplier sends the film over the same bidirectional data channel in either case. Successful negotiation
direction is remembered for that pair within the film's swarm. Failed/racing attempts are cancelled, and late
signals cannot revive them. Trying both directions can take about a minute for a completely unreachable pair;
it is not a replacement for TURN when neither direction can establish a direct path.

Viewers already act as peer bridges: they forward cached pieces or fetch missing ones upstream, with urgent
playback requests first. Parent selection prefers available capacity, durable storage and complete seeds, then
races actual connections rather than inferring reachability from a public/static IP. If a new supplier/bridge
becomes available after a failed attachment, the viewer tries it automatically. Each supplier still has at most
four children, and parent changes are checked server-side for availability and cycles.

A viewer becomes an independent seed only after its complete video **and learnsub metadata** have been committed
to browser-private disk storage. The cached descriptor lets it reload and serve new viewers even after the
original file owner leaves. Restored piece lengths are checked before advertising a seed; incomplete caches,
storage failures and memory-only buffering do not claim independence. Caches retain the existing one-day expiry
after last use and remain subject to browser eviction. The file owner remains the film's original source and
playback control is unchanged; being an offerer or a seed does not grant control.

The session footer has a collapsed **Connection diagnostics** panel on hosts and viewers. It includes the failed
stage (setup, signalling, answer, ICE, channel, welcome or transfer), browser, candidate-type counts, numeric STUN
errors, selected candidate-pair types/protocol/RTT when available, and negotiated message size. Copy it from both
ends after a failure. Each link also distinguishes negotiation role from upload/download direction. It stays
in memory, is bounded to the latest twelve links, and omits session tokens, peer
names, addresses, SDP and credentials. For lower-level browser details, open `brave://webrtc-internals` or
`chrome://webrtc-internals` **before** reproducing; those browser dumps are not redacted.

### Optional TURN

Without a relay, some network pairs still cannot connect. To enable a Coturn-compatible TURN REST service, set
both **server-side Convex** environment variables: `TURN_URLS` (comma-separated `turn:`/`turns:` URLs, optionally
`?transport=udp` or `?transport=tcp`) and `TURN_SECRET` (the relay's shared `static-auth-secret`). Configure the
relay separately with TURN REST authentication; setting variables does not provision a relay or open ports.
For networks that block UDP, offer a working TURN-over-TLS/TCP endpoint, commonly on port 443.

Never put the signing secret in `PUBLIC_*` variables or browser code. The `cowatch:iceServers` action verifies
the calling session member and mints one-hour HMAC-SHA1 credentials; browsers refresh configuration for new
connections after five minutes. Session membership is invite-link based, not a paid-service account or an
abuse-prevention boundary: anyone who can create/join a session can obtain temporary relay credentials. Apply
appropriate relay quotas/access policy before enabling it. No relay is used unless configured, and partial or
invalid configuration fails visibly rather than silently disabling the fallback.

`npm test` covers framing limits, signalling readiness/acknowledgements, error redaction, close/backpressure
cleanup and TURN credential signing. Against a local development server and backend:

```sh
PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/cowatch.spec.ts e2e/transport.spec.ts e2e/peer-relay.spec.ts --workers=1
```

The transport tests import development source modules (use Vite, not the static preview). They exercise real
data channels in both directions with a 64 KiB negotiated message limit, exact byte reconstruction, delayed
and out-of-order ICE, reversed negotiation after failure, and forwarding through a partially buffered peer in
isolated browser contexts. Seed checks cover source departure, cache recovery, incomplete/truncated metadata
and storage failure. Session tests also cover metadata-transfer reconnection and copyable redacted diagnostics.
