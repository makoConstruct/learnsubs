# Cowatch tap: a local socket for an agent to watch a live session

## Goal

Someone in a live cowatch session on a machine runs Claude Code on that same machine. Claude sees the session's
telemetry, connection reports and stall logs as they happen, changes what is sent, and keeps it in a file, without
anyone pasting from the console. It works on the deployed site, in the person's normal Chrome.

## Scope

- One browser, one machine: the page connects to `127.0.0.1` only. Other machines' browsers are out of scope.
- Reads and log control only. No playback control and no way to run code in the page.
- No translatable text.

## Pieces

**`web/src/lib/cowatch/tap-setting.ts`**: reads `localStorage['cowatch-tap']` (`{"port":n,"token":"..."}`), else null.
There is no URL switch, so a link can't turn it on.

**`web/src/lib/cowatch/tap.ts`**: loaded with `import()` only when the setting exists. `Tap` connects to
`ws://127.0.0.1:<port>/?token=<token>`, reconnects (1 s doubling to 10 s), and sends JSON `{kind, at, data}`. It drops
events rather than queueing: not connected, or over 1 MiB buffered. Everything it calls is caught, so it can't disturb
the session. `parseCommand` is the fixed list of commands, checked at both ends.

| Kind | When | Contents |
|---|---|---|
| `hello` | on connecting | peer id, mode, role, film, browser |
| `sample` | every 2 s by default | telemetry, link state, video and room position, NAT mapping, relay count |
| `snapshot` | on connecting, and on command | a sample, plus connection reports, stream reads, the piece at the head, recent video events, room peers |
| `diagnostic` | each connection report | the report, with the remote peer's id |
| `stall` | a stuck video or frozen picture | what the console line says, as data |
| `media` | the video's data events | event type and position |
| `log` | page errors and unhandled rejections | the message |
| `ack` | after a command | the command |

Commands: `{cmd:"interval",ms}` (250 to 60000), `{cmd:"kinds",off:[...]}`, `{cmd:"snapshot"}`, `{cmd:"measure"}`.

The session's token, secret and link and the chat are never sent. Film title, file name and fingerprint can be: they
stay on the person's machine.

**`web/scripts/cowatch-tap-lib.ts`, `web/scripts/cowatch-tap.ts`**: the collector. It listens on `127.0.0.1` only and
refuses a wrong token on the socket and on HTTP (`x-tap-token`, so a web page can't call it cross-origin without a
preflight, which it doesn't answer). It appends every message, with its client number, to `<out>/tap.jsonl`.
`GET /state`, `GET /last?kind=`, `POST /cmd`. The token is kept in `~/.cowatch-tap/token`, outside the repo, so a
browser's setting survives restarts.

## Testing

Unit: reconnecting, dropping, commands, kinds (`tap.spec.ts`); the token and HTTP (`scripts/cowatch-tap-lib.spec.ts`).
One real-browser test (`e2e/cowatch-tap.spec.ts`): a mesh host and guest stream to the collector and obey a command.

## Plan

1. Collector and its tests.
2. `tap-setting.ts`, `tap.ts` and tests.
3. Session wiring; `ondiagnostic` also gets the remote peer.
4. The real-browser test, and a check of whether Chrome blocks or prompts from the public site.
5. How-to in `docs/cowatch-tap.md`.
