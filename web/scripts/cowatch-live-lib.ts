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

/** A disc the page bumped: whoever acted on the room (played, paused, seeked, put a film on, gave control), when the
 * page showed it. */
export type Act = { peer: string; name: string | null; t: number };
/** What a page's video did. */
export type MediaEvent = { type: 'play' | 'pause' | 'seeking' | 'seeked'; t: number; pos: number };
const SAME_ACT_MS = 3000; // one act, as the pages see it: within this of the first page to show it
const APPLY_MS = 10_000; // what a page's video does this soon after it showed an act applies it, unless a later act came
/** The room's playback changes, as each sim saw and applied them: one per act (bumps of one peer's disc in several
 * pages within SAME_ACT_MS), with each sim's lag from the first page to show it: to show it (`seenMs`), to apply it
 * (`appliedMs`), and between the two (`applyMs`). A sim's video playing makes it a play, pausing a pause, else a
 * completed seek a seek (where it went: `pos`); none: something else (a film put on, control given) or not applied. */
export function playbackChanges(seen: Record<string, { acts: Act[]; media: MediaEvent[] }>) {
	const all = Object.entries(seen).flatMap(([sim, x]) => x.acts.map((a) => ({ sim, ...a }))).sort((a, b) => a.t - b.t);
	const changes: { peer: string; who: string | null; first: number; seen: Record<string, number> }[] = [];
	for (const a of all) {
		let c = changes.find((x) => x.peer === a.peer && a.t - x.first < SAME_ACT_MS && x.seen[a.sim] == null);
		if (!c) changes.push(c = { peer: a.peer, who: a.name, first: a.t, seen: {} });
		c.seen[a.sim] = a.t;
		c.who ??= a.name;
	}
	return changes.map((c, k) => {
		const sims: Record<string, { seenMs: number; appliedMs: number | null; applyMs: number | null; type: string | null; pos: number | null }> = {};
		for (const [sim, at] of Object.entries(c.seen)) {
			const later = changes.slice(k + 1).find((x) => x.seen[sim] != null)?.seen[sim] ?? Infinity;
			const ms = seen[sim].media.filter((m) => m.t >= at - 500 && m.t < Math.min(at + APPLY_MS, later));
			const e = ms.find((m) => m.type === 'play') ?? ms.find((m) => m.type === 'pause') ?? ms.find((m) => m.type === 'seeked');
			sims[sim] = { seenMs: at - c.first, appliedMs: e ? e.t - c.first : null, applyMs: e ? Math.max(0, e.t - at) : null,
				type: e ? (e.type === 'seeked' ? 'seek' : e.type) : null, pos: e?.pos ?? null };
		}
		const types = Object.values(sims).map((x) => x.type).filter((x): x is string => !!x);
		const type = types.sort((a, b) => types.filter((x) => x === b).length - types.filter((x) => x === a).length)[0] ?? 'other';
		const applied = Object.values(sims).map((x) => x.appliedMs).filter((x): x is number => x != null);
		return { at: c.first, who: c.who, type, pos: Object.values(sims).find((x) => x.type === type)?.pos ?? null,
			worstAppliedMs: applied.length ? Math.max(...applied) : null, sims };
	});
}

export type RosterEntry = { name: string; you: boolean; seed: boolean; where: string };
export type Pc = { labels: string; state: string; rttMs?: number; in?: number; out?: number };
/** One look at a simulated peer's page. `s`: seconds since it started loading; `at`: wall ms. */
export type Sample = { peer: string; s: number; at: number; load: number; calls: Record<string, number>; opened: Record<string, number>;
	roster: RosterEntry[]; video: { t: number; paused: boolean; ready: number; buffered: number } | null; pcs: Pc[];
	totals: { in: number; out: number }; notice: string[]; errors: string[]; acts?: Act[]; media?: MediaEvent[] };
export type Leave = { left: string; droppedMs: Record<string, number>; notDropped: string[] };
export type SummaryInput = {
	names: string[]; began: Record<string, number>; samples: Sample[]; leaves: Leave[];
	proxy: { lateness: Quantiles; through: Record<string, Through> } | null;
	cores: number; link: Net; linkName: string; shaped: boolean; unshapedWhy?: string; cachedTemplate: string;
	pageErrors: Record<string, string[]>; started: number; ended: number; endedBy: string;
};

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
			roomLinkS: at('room/1'), filmLinkS: at('film/8'), videoReadyS: xs.find((s) => (s.video?.ready ?? 0) >= 3)?.s ?? null,
			fullSeedS: seeded?.s ?? null, cachedPercent: seeded ? 100 : reached >= 0 ? reached : null,
			proxyBytes: t ? { in: t.bytesIn, out: t.bytesOut } : null, pageBytes: last?.totals ?? null,
			rttMs: { worst: rtts.length ? Math.max(...rtts) : null, p95: p95(rtts) },
			calls, updates, notices: [...new Set(xs.flatMap((s) => s.notice))], errors: [...new Set([...xs.flatMap((s) => s.errors), ...(i.pageErrors[n] ?? [])])],
			sawAtEnd: last?.roster.filter((r) => !r.you).map((r) => r.name) ?? []
		}];
	}));
	const loads = i.samples.map((s) => ({ t: s.at, load1: s.load }));
	const why = invalid({ proxy: i.proxy?.lateness ?? null, pages: {}, load: { local: { cores: i.cores, samples: loads } } });
	const playback = playbackChanges(Object.fromEntries(i.names.map((n) => { const l = by.get(n)!.at(-1); return [n, { acts: l?.acts ?? [], media: l?.media ?? [] }]; })))
		.map((c) => ({ ...c, at: new Date(c.at).toISOString(), runS: Math.round((c.at - i.started) / 1000) }));
	const others = [...new Set(i.samples.flatMap((s) => s.roster.map((r) => r.name)).filter((n) => !i.names.includes(n)))];
	return {
		shaped: i.shaped, ...(i.unshapedWhy && { unshapedWhy: i.unshapedWhy }), link: i.linkName, net: i.link,
		minutes: +((i.ended - i.started) / 60_000).toFixed(1), endedBy: i.endedBy, valid: why.length === 0, invalid: why,
		load: { ...quantiles(loads.map((l) => l.load1)), cores: i.cores }, proxyLateness: i.proxy?.lateness ?? null,
		others, peers, playback,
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
		...s.playback.map((c) => `${c.runS} s: ${c.who ?? 'someone'} ${c.type}${c.pos != null ? ` at ${c.pos} s` : ''}; applied by ${Object.values(c.sims).filter((x) => x.appliedMs != null).length}/${Object.keys(c.sims).length} sims, the last ${c.worstAppliedMs ?? '-'} ms after the first saw it`),
		...s.leaves.map((l) => `${l.left} left: gone from ${Object.keys(l.droppedMs).length} rosters, worst ${l.worstMs} ms${l.notDropped.length ? `; still shown by ${l.notDropped.join(', ')}` : ''}`)
	];
	const notes = Object.entries(s.peers).flatMap(([n, p]) => [...p.notices, ...p.errors].map((x) => `${n}: ${x}`));
	if (notes.length) lines.push('notices and errors:', ...[...new Set(notes)].slice(0, 20).map((x) => `  ${x.slice(0, 200)}`));
	return lines.join('\n');
}
