// Pure helpers for the live cowatch test (cowatch-live.ts): the stand-in candidates a simulated peer sends, the proxy's
// view of a candidate it receives, STUN's answer, the proxy's counts per peer, and the run's summary.
import { invalid, net, NET, PLAIN, quantiles, type Net, type Quantiles } from './cowatch-bench-lib';

// ---- in the page (each runs there from its source: it uses nothing outside itself) ----

/** A candidate line ("candidate:…", with or without "a=") as a simulated peer sends it: its address replaced by a
 * stand-in nobody can reach (TEST-NET: host, srflx and the rest in separate ranges, so the NAT class still tells host
 * from srflx) and a port of its own per real endpoint (so a mapping that varies still looks so); raddr and rport stay.
 * `known` maps each real endpoint to its stand-in, `next` gives fresh ports. Null: not UDP over IPv4, which isn't sent. */
export function standIn(line: string, sim: number, known: Map<string, string>, next: () => number): { line: string; real: string; fake: string; fresh: boolean } | null {
	const p = line.replace(/^a=/, '').split(' ');
	if ((p[2] || '').toLowerCase() !== 'udp' || !/^\d+\.\d+\.\d+\.\d+$/.test(p[4] || '')) return null;
	const type = p[p.indexOf('typ') + 1], real = `${p[4]}:${p[5]}`;
	let fake = known.get(real);
	const fresh = !fake;
	if (!fake) {
		fake = `${type === 'host' ? '192.0.2' : type === 'srflx' ? '198.51.100' : '203.0.113'}.${sim}:${next()}`;
		known.set(real, fake);
	}
	[p[4], p[5]] = fake.split(':');
	return { line: p.join(' '), real, fake, fresh };
}

/** A local description as it is sent: each candidate line rewritten (or dropped, on null), and `extra` lines after the
 * last of them (or at the end of the description, when it has none yet: it trickles). */
export function localSdp(sdp: string, rewrite: (line: string) => string | null, extra: string[]): string {
	const out: string[] = [];
	for (const l of sdp.split('\r\n')) {
		if (!l.startsWith('a=candidate:')) { out.push(l); continue; }
		const r = rewrite(l.slice(2));
		if (r) out.push(`a=${r}`);
	}
	let last = -1;
	for (let k = 0; k < out.length; k++) if (out[k].startsWith('a=candidate:')) last = k;
	const at = last >= 0 ? last + 1 : out.length - (out[out.length - 1] === '' ? 1 : 0);
	out.splice(at, 0, ...extra.map((x) => `a=${x}`));
	return out.join('\r\n');
}

/** A gate's candidates: its IPv4 mapping as a srflx, its IPv6 address as a host. */
export function gateCandidates(g: { id: number; v4: { ip: string; port: number } | null; v6: { ip: string; port: number } | null }): string[] {
	const out: string[] = [];
	if (g.v4) out.push(`candidate:77${g.id} 1 udp 1677729535 ${g.v4.ip} ${g.v4.port} typ srflx raddr 0.0.0.0 rport 0 generation 0`);
	if (g.v6) out.push(`candidate:78${g.id} 1 udp 2113939711 ${g.v6.ip} ${g.v6.port} typ host generation 0`);
	return out;
}

/** Where a sim seeks (--seeks), from `from` s in a film of `duration` s, short of its last 5 s, at `rnd` (0 to 1) of
 * the way: anywhere once it holds the film (`seed`); else, by what the tap's last telemetry said it held without a gap
 * from where it played (`held`: until `heldTo` s of the film, `ageS` ago; null: unknown, and it doesn't seek), in that
 * (`inside`), or past it by more than the player can have read since (`readAhead` s of it, and as many seconds again as
 * the telemetry's age: what came meanwhile, at up to the film's own pace). Past it is inside too when it holds to there. */
export function seekTarget(from: number, duration: number, held: { heldTo: number; ageS: number } | null, seed: boolean, inside: boolean, rnd: number,
	readAhead: number): { to: number; fetched: 'inside' | 'outside' | 'all' } | null {
	const end = Math.max(0, duration - 5);
	if (seed) return { to: Math.round(rnd * end * 10) / 10, fetched: 'all' };
	if (!held) return null;
	const top = Math.min(end, held.heldTo), past = Math.min(end, held.heldTo + readAhead + held.ageS);
	const fetched = inside || past >= end ? 'inside' : 'outside', lo = Math.min(from, top);
	const to = fetched === 'inside' ? lo + rnd * Math.max(0, top - lo) : past + rnd * (end - past);
	return { to: Math.round(to * 10) / 10, fetched };
}

// ---- in the script ----

export type Candidate = { protocol: string; address: string; port: number; type: string };
export function parseCandidate(line: string): Candidate | null {
	const p = line.replace(/^a=/, '').split(' ');
	const t = p.indexOf('typ');
	if (p.length < 8 || t < 0 || !Number.isInteger(Number(p[5]))) return null;
	return { protocol: p[2].toLowerCase(), address: p[4], port: Number(p[5]), type: p[t + 1] };
}
export const isV4 = (a: string) => /^\d+\.\d+\.\d+\.\d+$/.test(a);
/** One of the addresses `standIn` gives. */
export const isStandIn = (a: string) => /^(192\.0\.2|198\.51\.100|203\.0\.113)\./.test(a);
/** The line with another address and port. */
export function withAddress(line: string, address: string, port: number): string {
	const p = line.replace(/^a=/, '').split(' ');
	p[4] = address;
	p[5] = String(port);
	return p.join(' ');
}
/** A name as the proxy's line protocol takes it (one word). */
export const proxyName = (name: string) => name.replace(/\s+/g, '_');

/** --link: a scenario of cowatch-chaos.ts (e50, c20, ...) or a link as --net gives one ("up=20,down=20,rtt=40"). */
export function linkSpec(text: string): Net {
	return net(PLAIN[text]?.link ?? text, NET).net;
}

/** A STUN binding request with this transaction id (12 bytes). */
export function stunRequest(tx: Uint8Array): Buffer {
	const b = Buffer.alloc(20);
	b.writeUInt16BE(0x0001, 0);
	b.writeUInt32BE(0x2112a442, 4);
	Buffer.from(tx).copy(b, 8);
	return b;
}
/** The IPv4 XOR-MAPPED-ADDRESS of a binding success for `tx`, or null. */
export function stunMapped(m: Buffer, tx: Uint8Array): { ip: string; port: number } | null {
	if (m.length < 20 || m.readUInt16BE(0) !== 0x0101 || !m.subarray(8, 20).equals(Buffer.from(tx))) return null;
	for (let o = 20; o + 4 <= m.length;) {
		const type = m.readUInt16BE(o), len = m.readUInt16BE(o + 2);
		if (type === 0x0020 && m[o + 5] === 1 && o + 12 <= m.length) {
			const a = (m.readUInt32BE(o + 8) ^ 0x2112a442) >>> 0;
			return { ip: [a >>> 24, (a >>> 16) & 255, (a >>> 8) & 255, a & 255].join('.'), port: m.readUInt16BE(o + 6) ^ 0x2112 };
		}
		o += 4 + len + ((4 - (len % 4)) % 4);
	}
	return null;
}

/** The proxy's socket counts ([port, from, to, forwarded, dropped, bytes]) per peer: what it sent and was sent. */
export type Through = { bytesOut: number; bytesIn: number; packetsOut: number; packetsIn: number; dropsOut: number; dropsIn: number };
export function through(sockets: [number, string, string, number, number, number][]): Record<string, Through> {
	const out: Record<string, Through> = {};
	const of = (n: string) => (out[n] ??= { bytesOut: 0, bytesIn: 0, packetsOut: 0, packetsIn: 0, dropsOut: 0, dropsIn: 0 });
	for (const [, from, to, fwd, drop, bytes] of sockets) {
		const f = of(from), t = of(to);
		f.bytesOut += bytes; f.packetsOut += fwd; f.dropsOut += drop;
		t.bytesIn += bytes; t.packetsIn += fwd; t.dropsIn += drop;
	}
	return out;
}

/** The percentage in a roster status, by its English message ("cached {percent}%"). */
export function cachedPercent(where: string, template: string): number | null {
	const [before, after] = template.split('{percent}');
	const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const m = new RegExp(`${esc(before)}(\\d+)${esc(after ?? '')}`).exec(where);
	return m ? Number(m[1]) : null;
}

/** The room's film and playback as a sim's page knew it, at `t` (its own clock, ms): what its tap sent, a `playback`
 * message (each change: `acted`, who last acted, and `now`, the room's clock then) or the room of a `sample` or
 * `snapshot` (every 2 s; no film, who or clock). */
export type RoomSeen = { t: number; via: 'playback' | 'sample'; film?: string | null; paused: boolean; pos: number; rate: number; epoch: number;
	ctrlTs?: number; at?: number; acted?: { peer: string; at: number; name: string | null } | null; now?: number };
/** What a page's video did (`t` its clock), where it was, and its readyState, seeking and paused then. */
export type MediaEvent = { type: string; t: number; pos: number; ready?: number; seeking?: boolean; paused?: boolean };
export type PlaybackType = 'play' | 'pause' | 'seek' | 'rate' | 'film';
export const APPLY_MS = 60_000; // a sim's video applies a change this soon after it knew it, or before the next one, or not at all

/** What changed from `a` to `b`, or null: nothing that counts (a film put on, a seek and so on, by the room's state). */
export function classify(a: RoomSeen, b: RoomSeen): PlaybackType | null {
	if (a.film !== undefined && b.film !== undefined && a.film !== b.film) return 'film'; // a sample from before the tap said, none
	if (a.epoch !== b.epoch) return 'seek';
	if (a.paused !== b.paused) return b.paused ? 'pause' : 'play';
	if (a.rate !== b.rate) return 'rate';
	return null;
}
/** When a change was made, on the room's clock: its statement's time (a seek's is the room's epoch); null if the page
 * didn't say (a sample's play or pause). */
const madeAt = (type: PlaybackType, b: RoomSeen) => type === 'film' ? b.epoch : b.ctrlTs ?? (type === 'seek' ? b.epoch : null);

type Applied = { seenMs: number; appliedMs: number | null; applyMs: number | null; seekedMs?: number | null; playableMs?: number | null; playingMs?: number | null;
	pausedMs?: number | null; pos: number | null; alreadyPaused?: true; supersededMs?: number };
const NEAR_S = 1.5; // a video this near where the room is plays in step with it
/** Where the room is at the page's time `t` as `o` has it (`clock`: the room's clock less the page's); null: playing,
 * from a sample, which doesn't say since when. */
function roomAt(o: RoomSeen, t: number, clock: number): number | null {
	if (o.paused) return o.pos;
	return o.at == null ? null : o.pos + (Math.max(0, t + clock - o.at) / 1000) * o.rate;
}
/** How a sim applied a change it knew at `o.t`, from what its video did by `until` (the next change it knew), at most
 * APPLY_MS on: a seek, its video's `seeked` there (in a playing room, at or past where the room is: it aims ahead and
 * comes in as the room gets there), when it could play there (readyState 3 or more, not seeking), and then `playing` in
 * step with the room if the room plays; a play, `playing` in step with the room; a pause, `pause` at the pause point
 * (none, as its video was paused already: `alreadyPaused`). Not applied before the next change: `supersededMs`, when it
 * knew that. `ms` puts a time of the page's on the change's. */
export function applied(type: PlaybackType, o: RoomSeen, media: MediaEvent[], until: number, clock: number, ms: (t: number) => number): Applied {
	const end = Math.min(until, o.t + APPLY_MS), xs = media.filter((m) => m.t >= o.t - 100 && m.t < end); // its own seek's events come just before it knows it
	const first = (f: (m: MediaEvent) => boolean, after = -Infinity) => xs.find((m) => m.t >= after && f(m)) ?? null;
	const near = (m: MediaEvent) => { const p = roomAt(o, m.t, clock); return p == null || Math.abs(m.pos - p) <= NEAR_S; };
	const at = (m: MediaEvent | null) => (m ? ms(m.t) : null);
	let e: MediaEvent | null = null, out: Partial<Applied> = {};
	if (type === 'seek') {
		const seeked = first((m) => m.type === 'seeked' && (o.paused ? Math.abs(m.pos - o.pos) <= NEAR_S : m.pos >= (roomAt(o, m.t, clock) ?? -Infinity) - NEAR_S));
		const playable = seeked && first((m) => (m.ready ?? 0) >= 3 && !m.seeking && Math.abs(m.pos - seeked.pos) <= NEAR_S, seeked.t);
		const playing = !o.paused && seeked ? first((m) => m.type === 'playing' && near(m), seeked.t) : null;
		out = { seekedMs: at(seeked), playableMs: at(playable), ...(!o.paused && { playingMs: at(playing) }) };
		e = playable && { ...playable, pos: seeked!.pos };
	} else if (type === 'play') {
		e = first((m) => m.type === 'playing' && near(m));
		out = { playingMs: at(e) };
	} else if (type === 'pause') {
		e = first((m) => m.type === 'pause' && near(m));
		const before = media.filter((m) => m.t < o.t).at(-1);
		out = { pausedMs: at(e), ...(!e && before?.paused && { alreadyPaused: true as const }) };
	}
	const seenMs = ms(o.t), appliedMs = at(e);
	return { seenMs, appliedMs, applyMs: appliedMs == null ? null : Math.max(0, appliedMs - seenMs), ...out, pos: e?.pos ?? null,
		...(appliedMs == null && !out.alreadyPaused && until < o.t + APPLY_MS && { supersededMs: ms(until) }) };
}

/** The room's playback changes, as each sim came to know and applied them: per sim, its room as its page knew it in
 * turn (the first, what it found) and what its video did. One per change (its statement's time, else its state), with
 * who made it (`acted`, when it is this change), what and where to, and per sim when it knew it and applied it
 * (applied), in ms from the change on the room's clock (`from: 'change'`), or, for a change no page timed, from the first
 * sim to know it (`from: 'first sim'`). A change from before a sim joined (`began`) is what it found, not one it saw. */
export function playbackChanges(seen: Record<string, { began?: number; room: RoomSeen[]; media: MediaEvent[] }>, ended = Infinity) {
	type Seen = { sim: string; type: PlaybackType; o: RoomSeen; made: number | null; until: number };
	const all: Seen[] = [];
	for (const [sim, x] of Object.entries(seen)) {
		const os = [...x.room].sort((a, b) => a.t - b.t), mine: Seen[] = [];
		let prev: RoomSeen | null = null;
		for (const o of os) {
			const type = prev && classify(prev, o), made = type ? madeAt(type, o) : null;
			if (o.via === 'sample' && prev && o.film === undefined) o.film = prev.film; // a sample doesn't say
			prev = o;
			if (!type || (made != null && x.began != null && made < x.began)) continue;
			mine.push({ sim, type, o, made, until: Infinity });
		}
		mine.forEach((m, k) => { m.until = mine[k + 1]?.o.t ?? Infinity; });
		all.push(...mine);
	}
	const key = (s: Seen) => (s.made != null ? `${s.type}@${s.made}` : `${s.type}@${s.o.epoch}:${s.o.pos}:${s.o.paused}`);
	const groups = new Map<string, Seen[]>();
	for (const s of all.sort((a, b) => a.o.t - b.o.t)) groups.get(key(s))?.push(s) ?? groups.set(key(s), [s]);
	return [...groups.values()].map((g) => {
		const made = g[0].made, firstT = g[0].o.t, o = g.find((s) => s.o.via === 'playback')?.o ?? g[0].o;
		const acted = g.map((s) => s.o.acted).find((a) => a && made != null && a.at === made);
		const sims: Record<string, Applied> = {};
		for (const s of g) {
			const clock = s.o.now != null ? s.o.now - s.o.t : 0; // the room's clock less the page's
			const ms = (t: number) => Math.round(made != null ? t + clock - made : t - firstT);
			sims[s.sim] = applied(s.type, s.o, seen[s.sim].media, s.until, clock, ms);
		}
		// Only a play, pause or seek is applied by a video; one a sim knew too near the end of the run to apply isn't counted.
		const counted = ['play', 'pause', 'seek'].includes(g[0].type);
		const late = new Set(g.filter((s) => s.until === Infinity && s.o.t + APPLY_MS > ended && sims[s.sim].appliedMs == null).map((s) => s.sim));
		const done = Object.values(sims).map((x) => x.appliedMs).filter((x): x is number => x != null);
		const which = (f: (x: Applied) => boolean) => (counted ? Object.entries(sims).filter(([n, x]) => !late.has(n) && f(x)).map(([n]) => n) : []);
		return { at: made ?? firstT, from: made != null ? 'change' as const : 'first sim' as const, who: acted?.name ?? null, type: g[0].type,
			pos: o.pos, paused: o.paused, worstAppliedMs: done.length ? Math.max(...done) : null,
			applied: which((x) => x.appliedMs != null || !!x.alreadyPaused), notApplied: which((x) => x.appliedMs == null && !x.alreadyPaused && x.supersededMs == null),
			superseded: which((x) => x.supersededMs != null), tooLate: [...late], sims };
	});
}

export type RosterEntry = { name: string; you: boolean; seed: boolean; where: string };
export type Pc = { labels: string; state: string; rttMs?: number; in?: number; out?: number };
/** One look at a simulated peer's page. `s`: seconds since it started loading; `at`: wall ms. */
export type Sample = { peer: string; s: number; at: number; load: number; calls: Record<string, number>; opened: Record<string, number>;
	roster: RosterEntry[]; video: { t: number; paused: boolean; ready: number; buffered: number } | null; pcs: Pc[];
	totals: { in: number; out: number }; notice: string[]; errors: string[]; room?: RoomSeen[]; media?: MediaEvent[] };
export type Leave = { left: string; droppedMs: Record<string, number>; notDropped: string[] };
export type SummaryInput = {
	names: string[]; began: Record<string, number>; samples: Sample[]; leaves: Leave[];
	proxy: { lateness: Quantiles; through: Record<string, Through> } | null;
	cores: number; link: Net; linkName: string; shaped: boolean; unshapedWhy?: string; cachedTemplate: string;
	pageErrors: Record<string, string[]>; started: number; ended: number; endedBy: string; seeks?: SimSeek[];
};
/** A seek a sim made (--seeks): who, from and to where, and whether `to` was in what it held without a gap from where
 * it played (`inside`; until `heldTo`, as the tap said `heldAgeS` before), past that and what its player reads ahead
 * (`outside`), or anywhere, as it held the whole film (`all`). */
export type SimSeek = { t: number; by: string; from: number; to: number; fetched: 'inside' | 'outside' | 'all'; heldTo: number | null; heldAgeS: number | null };

const p95 = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.ceil(0.95 * xs.length) - 1] : null);
/** The run: per simulated peer, when it had a room link, a film link, a playable video and the whole film (or how much
 * of it), its bytes, its round trips, its Convex calls; when each departure reached the others; load and validity. */
export function summarize(i: SummaryInput) {
	const by = new Map<string, Sample[]>(i.names.map((n) => [n, []]));
	for (const s of i.samples) by.get(s.peer)?.push(s);
	const peers = Object.fromEntries(i.names.map((n) => {
		const xs = by.get(n)!, last = xs.at(-1), began = i.began[n]; // calls and bytes add up: the last look has them all
		const at = (label: string) => { const t = last?.opened[label]; return t && began != null ? +((t - began) / 1000).toFixed(1) : null; };
		const self = (s: Sample) => s.roster.find((r) => r.you);
		const seeded = xs.find((s) => self(s)?.seed);
		const reached = Math.max(-1, ...xs.map((s) => cachedPercent(self(s)?.where ?? '', i.cachedTemplate) ?? -1));
		const rtts = xs.flatMap((s) => s.pcs.filter((p) => p.state === 'connected' && p.rttMs != null).map((p) => p.rttMs!));
		const calls: Record<string, number> = {}, updates: Record<string, number> = {};
		for (const [k, v] of Object.entries(last?.calls ?? {})) (k.startsWith('result ') ? updates : calls)[k.replace(/^result /, '')] = v;
		const t = i.proxy?.through[proxyName(n)];
		return [n, {
			roomLinkS: at('room/2'), filmLinkS: at('film/10'), videoReadyS: xs.find((s) => (s.video?.ready ?? 0) >= 3)?.s ?? null,
			fullSeedS: seeded?.s ?? null, cachedPercent: seeded ? 100 : reached >= 0 ? reached : null,
			proxyBytes: t ? { in: t.bytesIn, out: t.bytesOut } : null, pageBytes: last?.totals ?? null,
			rttMs: { worst: rtts.length ? Math.max(...rtts) : null, p95: p95(rtts) },
			calls, updates, notices: [...new Set(xs.flatMap((s) => s.notice))], errors: [...new Set([...xs.flatMap((s) => s.errors), ...(i.pageErrors[n] ?? [])])],
			sawAtEnd: last?.roster.filter((r) => !r.you).map((r) => r.name) ?? []
		}];
	}));
	const loads = i.samples.map((s) => ({ t: s.at, load1: s.load }));
	const why = invalid({ proxy: i.proxy?.lateness ?? null, pages: {}, load: { local: { cores: i.cores, samples: loads } } });
	const seeks = i.seeks ?? [];
	const playback = playbackChanges(Object.fromEntries(i.names.map((n) => { const l = by.get(n)!.at(-1); return [n, { began: i.began[n], room: l?.room ?? [], media: l?.media ?? [] }]; })), i.ended)
		.map((c) => {
			const mine = c.type === 'seek' ? seeks.find((x) => x.by === c.who && Math.abs(x.to - c.pos) < 0.5) : undefined; // one of --seeks
			return { ...c, at: new Date(c.at).toISOString(), runS: Math.round((c.at - i.started) / 1000), ...(mine && { fetched: mine.fetched }) };
		});
	const others = [...new Set(i.samples.flatMap((s) => s.roster.map((r) => r.name)).filter((n) => !i.names.includes(n)))];
	return {
		shaped: i.shaped, ...(i.unshapedWhy && { unshapedWhy: i.unshapedWhy }), link: i.linkName, net: i.link,
		minutes: +((i.ended - i.started) / 60_000).toFixed(1), endedBy: i.endedBy, valid: why.length === 0, invalid: why,
		load: { ...quantiles(loads.map((l) => l.load1)), cores: i.cores }, proxyLateness: i.proxy?.lateness ?? null,
		others, peers, playback, seeks: seeks.map((x) => ({ ...x, runS: Math.round((x.t - i.started) / 1000) })),
		leaves: i.leaves.map((l) => ({ ...l, worstMs: Math.max(0, ...Object.values(l.droppedMs)) }))
	};
}
export type Summary = ReturnType<typeof summarize>;

/** The summary as a few lines for the terminal. */
export function summaryText(s: Summary): string {
	const mb = (b: number | undefined) => (b == null ? '-' : (b / 1e6).toFixed(0));
	const v = (x: unknown) => (x == null ? '-' : String(x));
	const lines = [
		`${s.shaped ? `shaped: ${s.link} (${s.net.up}/${s.net.down} Mbit/s, rtt ${s.net.rtt} ms) each; outside peers unlimited` : `UNSHAPED${s.unshapedWhy ? `: ${s.unshapedWhy}` : ''}`}`,
		`${s.valid ? 'valid' : `INVALID: ${s.invalid.join('; ')}`}  ·  load p50 ${s.load.p50.toFixed(1)} max ${s.load.max.toFixed(1)} on ${s.load.cores} cores  ·  ${s.minutes} min, ended by ${s.endedBy}`,
		`others in the session: ${s.others.join(', ') || 'none seen'}`,
		'peer    room s  film s  ready s  seed s (%)   MB in/out (proxy)   MB in/out (page)  rtt p95/worst  calls',
		...Object.entries(s.peers).map(([n, p]) => [
			n.padEnd(7), v(p.roomLinkS).padStart(6), v(p.filmLinkS).padStart(7), v(p.videoReadyS).padStart(8),
			`${v(p.fullSeedS)} (${v(p.cachedPercent)}%)`.padStart(12),
			`${mb(p.proxyBytes?.in)}/${mb(p.proxyBytes?.out)}`.padStart(19), `${mb(p.pageBytes?.in)}/${mb(p.pageBytes?.out)}`.padStart(18),
			`${v(p.rttMs.p95)}/${v(p.rttMs.worst)}`.padStart(14), ` ${Object.values(p.calls).reduce((a, b) => a + b, 0)}`
		].join(' ')),
		...s.playback.map((c) => `${c.runS} s: ${c.who ?? 'someone'} ${c.type}${c.type === 'seek' ? ` to ${+c.pos.toFixed(1)} s` : c.type === 'pause' ? ` at ${+c.pos.toFixed(1)} s` : ''}${'fetched' in c && c.fetched ? ` (${c.fetched} what it held)` : ''}; `
			+ (c.type === 'film' || c.type === 'rate' ? `known to ${Object.keys(c.sims).length} sims` : `applied by ${c.applied.length}/${c.applied.length + c.notApplied.length + c.superseded.length} sims`
				+ `${c.superseded.length ? ` (${c.superseded.length} superseded first)` : ''}${c.tooLate.length ? `, ${c.tooLate.length} too near the end to count` : ''}, `
				+ `the last ${c.worstAppliedMs ?? '-'} ms after ${c.from === 'change' ? 'it was made' : 'the first knew it'}`)),
		...s.leaves.map((l) => `${l.left} left: gone from ${Object.keys(l.droppedMs).length} rosters, worst ${l.worstMs} ms${l.notDropped.length ? `; still shown by ${l.notDropped.join(', ')}` : ''}`)
	];
	const notes = Object.entries(s.peers).flatMap(([n, p]) => [...p.notices, ...p.errors].map((x) => `${n}: ${x}`));
	if (notes.length) lines.push('notices and errors:', ...[...new Set(notes)].slice(0, 20).map((x) => `  ${x.slice(0, 200)}`));
	return lines.join('\n');
}
