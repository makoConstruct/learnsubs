// The live cowatch test: simulated peers join a real session (prod or any deployment), each in its own Chromium, each
// with its WebRTC traffic shaped to one link by the bench's proxy (cowatch-proxy.ts), watched through the tap
// (cowatch-tap-lib.ts), the pages' own counters and the proxy's. See docs/cowatch-live.md. It joins visibly, under the
// names "Sim 1"…: run it only when the session's owner asks.
//
//   node --import tsx scripts/cowatch-live.ts <session url> [options]
//
//   --n 4                simulated peers, "Sim 1" to "Sim n", joining --stagger seconds apart (default 4)
//   --minutes 5          at most this long; it ends sooner once every sim is a full seed and --after minutes (2) passed
//   --link e50           each sim's link: a scenario of cowatch-chaos.ts (e50, c20, tight, ...) or "up=20,down=20,rtt=40"
//   --chat               Sim 1 says once that it is one of n simulated peers, when it first has a room link
//   --seeks 0            seeks made over the run, evenly spread, each by the first sim that has control (the session's
//                        owner grants it, or turns on "everyone"): to a random place in what it holds from where it
//                        plays, then past that, in turn
//   --out <dir>          default: work/cowatch-live/<time>/ at the repo's root
//   --unshaped           no proxy: the sims' traffic goes as it would
//   --force              run even when the machine is already loaded past the bench's limit
//   --iface <name>       the interface the proxy listens on (default: the default route's)
//   --proxy-ip <ipv4>    the address the sims reach the proxy at (default: --iface's IPv4 address)
//   --v6 <addr>|none     the gates' IPv6 address (default: --iface's first global one)
//   --stun <host:port>   where a gate learns its IPv4 mapping (default: the session's first STUN server); none: no IPv4 face
//
// How a sim's candidates go: each one it gathers leaves the page as an unreachable stand-in (standIn) that only this
// script maps back to its owner; each one it receives, in a description or trickled, is replaced by a proxy port here
// standing for it, shaped by both ends' links. A peer outside (a person's browser) has no link here: unlimited. It can't
// be reached through a proxy port it never sent to (its NAT, or its router's missing hairpin, filters it), so each sim
// peer connection also offers a gate: a socket here with a public face (its IPv4 mapping, learnt by STUN, and/or an
// IPv6 address) that punches toward the outside peer's candidates and passes what comes in on into the proxy. With no
// gate face the sims could reach only each other; it then runs unshaped, and says so. TURN servers are stripped
// from every peer connection: no relay is ever used.
//
// Every 10 s it samples each sim: roster, chat, video, live connections and their round trips, Convex calls by name;
// and the proxy's counts. Each page also keeps the room's film and playback as its session told the tap (each change:
// who made it, on the room's clock) and what its video did (play, pause, seeking, seeked, playing, waiting, canplay, with
// its readyState): the summary has each play, pause and seek, and how long each sim took to apply it. It ends softly,
// also on Ctrl-C or SIGTERM (a second one stops at once): a last sample, the
// sims leave one by one (their pages close, so goodbyes go) while the rest are watched for how soon each drops from
// their roster; then the proxy, the tap's collector and the browsers stop. Into --out: samples.jsonl, events.jsonl,
// proxy.jsonl, candidates.jsonl (types and owners only: no outside peer's addresses), tap/tap.jsonl, playback.json,
// summary.json.
import { chromium, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { STUN_SERVERS } from '../convex/cowatchIce';
import { LIMITS } from './cowatch-bench-lib';
import { MAX_SEGMENT_SECONDS, READ_AHEAD_SECONDS } from '../src/lib/render/read-ahead';
import { gateCandidates, isStandIn, isV4, linkSpec, localSdp, parseCandidate, proxyName, seekTarget, standIn, stunMapped, stunRequest, summarize,
	summaryText, through, withAddress, type Leave, type MediaEvent, type RoomSeen, type Sample, type SimSeek } from './cowatch-live-lib';
import { LinkProxy, type ProxyStats } from './cowatch-proxy';
import { startTap } from './cowatch-tap-lib';

const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
	n: { type: 'string', default: '4' },
	minutes: { type: 'string', default: '5' },
	after: { type: 'string', default: '2' },
	stagger: { type: 'string', default: '4' },
	link: { type: 'string', default: 'e50' },
	chat: { type: 'boolean', default: false },
	seeks: { type: 'string', default: '0' },
	out: { type: 'string' },
	unshaped: { type: 'boolean', default: false },
	force: { type: 'boolean', default: false },
	iface: { type: 'string' },
	'proxy-ip': { type: 'string' },
	v6: { type: 'string' },
	stun: { type: 'string' }
} });
const url = positionals[0];
if (!url || !/^https?:\/\/[^/]+\/watch\?cowatch=/.test(url)) throw new Error('usage: cowatch-live.ts <session url (…/watch?cowatch=…)> [options]: see the head of this file');
const N = Number(opt.n), MINUTES = Number(opt.minutes), AFTER = Number(opt.after), STAGGER = Number(opt.stagger), SEEKS = Number(opt.seeks);
const link = linkSpec(opt.link!);
const names = Array.from({ length: N }, (_, i) => `Sim ${i + 1}`);
const cores = cpus().length, limit = LIMITS.loadPerCore * cores;
const EN = JSON.parse(readFileSync(fileURLToPath(new URL('../src/lib/i18n/messages/en/cowatch.json', import.meta.url)), 'utf8')) as Record<string, string>;

// ---- before anything starts ----
if (loadavg()[0] > limit && !opt.force) {
	console.error(`The machine's 1-minute load is ${loadavg()[0].toFixed(1)}, over the bench's limit of ${limit.toFixed(1)} (${LIMITS.loadPerCore} × ${cores} cores): wait, or --force.`);
	process.exit(2);
}
const out = opt.out ?? fileURLToPath(new URL(`../../work/cowatch-live/${new Date().toISOString().replace(/[:.]/g, '-')}/`, import.meta.url));
mkdirSync(out, { recursive: true });
const write = (file: string, o: object) => appendFileSync(join(out, file), `${JSON.stringify({ t: new Date().toISOString(), ...o })}\n`);
const event = (o: Record<string, unknown>) => { write('events.jsonl', o); console.log(JSON.stringify(o)); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The interface, the proxy's address on it, and the gates' faces. */
function detectNet() {
	let iface = opt.iface;
	if (!iface) try { iface = /interface:\s*(\S+)/.exec(execFileSync('route', ['-n', 'get', 'default'], { encoding: 'utf8' }))?.[1]; } catch { /* not macOS */ }
	if (!iface) try { iface = /\bdev\s+(\S+)/.exec(execFileSync('ip', ['route', 'show', 'default'], { encoding: 'utf8' }))?.[1]; } catch { /* no ip */ }
	const addrs = (iface && networkInterfaces()[iface]) || [];
	const ip = opt['proxy-ip'] ?? addrs.find((a) => a.family === 'IPv4' && !a.internal)?.address;
	const v6 = opt.v6 === 'none' ? null : opt.v6 ?? addrs.find((a) => a.family === 'IPv6' && !a.internal && !a.address.startsWith('fe80'))?.address ?? null;
	const stunUrl = opt.stun ?? String([STUN_SERVERS[0].urls].flat()[0]).replace(/^stun:/, '');
	const [stunHost, stunPort] = stunUrl === 'none' ? [null, 0] : [stunUrl.split(':')[0], Number(stunUrl.split(':')[1] ?? 3478)];
	return { iface: iface ?? null, ip: ip ?? null, v6, stunHost, stunPort };
}
const netInfo = detectNet();

/** A socket's IPv4 mapping, by STUN. */
function stun(sock: dgram.Socket, ms = 2000): Promise<{ ip: string; port: number } | null> {
	if (!netInfo.stunHost) return Promise.resolve(null);
	return new Promise((resolve) => {
		const tx = randomBytes(12), req = stunRequest(tx);
		const send = () => sock.send(req, netInfo.stunPort, netInfo.stunHost!, () => {});
		const done = (v: { ip: string; port: number } | null) => { clearInterval(again); clearTimeout(timer); sock.off('message', on); resolve(v); };
		const on = (m: Buffer) => { const v = stunMapped(m, tx); if (v) done(v); };
		const again = setInterval(send, 300), timer = setTimeout(() => done(null), ms);
		sock.on('message', on);
		send();
	});
}
const bound = (type: 'udp4' | 'udp6', address?: string) => new Promise<dgram.Socket>((resolve, reject) => {
	const s = dgram.createSocket({ type, ipv6Only: type === 'udp6' });
	s.once('error', reject);
	s.bind(0, address, () => resolve(s));
});

// ---- the gates ----
type Gate = { id: number; sim: string; v4: dgram.Socket | null; v6: dgram.Socket | null; faces: { id: number; v4: { ip: string; port: number } | null; v6: { ip: string; port: number } | null };
	inner: Map<string, dgram.Socket>; proxyPort: number | null; used: boolean };
const gates = new Map<number, Gate>(), gateFaces = new Set<string>();
let gateSeq = 0, links: LinkProxy | null = null;
async function newGate(sim: string): Promise<Gate['faces'] | null> {
	const id = ++gateSeq;
	const s4 = netInfo.stunHost ? await bound('udp4') : null;
	const s6 = netInfo.v6 ? await bound('udp6', netInfo.v6).catch(() => null) : null;
	const mapped = s4 ? await stun(s4) : null;
	if (s4 && !mapped) s4.close();
	const faces = { id, v4: mapped, v6: s6 ? { ip: netInfo.v6!, port: s6.address().port } : null };
	if (!faces.v4 && !faces.v6) { s6?.close(); return null; }
	const g: Gate = { id, sim, v4: mapped ? s4 : null, v6: s6, faces, inner: new Map(), proxyPort: null, used: false };
	const take = (via: dgram.Socket) => (m: Buffer, r: dgram.RemoteInfo) => {
		if (via === g.v4 && r.address !== netInfo.ip && r.port === netInfo.stunPort) return; // STUN's late answers
		const key = `${r.address}|${r.port}`;
		let inner = g.inner.get(key);
		if (!inner) {
			inner = dgram.createSocket('udp4');
			inner.bind(0);
			inner.on('message', (back) => via.send(back, r.port, r.address, () => {}));
			g.inner.set(key, inner);
			if (!g.used) write('candidates.jsonl', { gate: id, sim, used: true, family: r.family });
			g.used = true;
		}
		if (g.proxyPort) inner.send(m, g.proxyPort, netInfo.ip!, () => {});
	};
	g.v4?.on('message', take(g.v4));
	g.v6?.on('message', take(g.v6));
	gates.set(id, g);
	if (faces.v4) gateFaces.add(`${faces.v4.ip}:${faces.v4.port}`);
	if (faces.v6) gateFaces.add(`${faces.v6.ip}:${faces.v6.port}`);
	return faces;
}
/** A few gates kept open per sim, so a peer connection has one before its description goes. */
const pool = new Map<string, { ready: Gate['faces'][]; opening: number }>();
function refill(sim: string) {
	const p = pool.get(sim) ?? pool.set(sim, { ready: [], opening: 0 }).get(sim)!;
	while (p.ready.length + p.opening < 8) {
		p.opening++;
		void newGate(sim).then((g) => { p.opening--; if (g) p.ready.push(g); if (!stopping) refill(sim); });
	}
}
async function openGate(sim: string) {
	const g = pool.get(sim)?.ready.shift();
	refill(sim);
	return g ?? (await newGate(sim));
}
/** The gate's traffic goes on to its sim's peer connection, at its host candidate here, through the proxy. */
async function bindGate(id: number, real: string) {
	const g = gates.get(id);
	if (!g || g.proxyPort || !links) return;
	const [a, p] = real.split(':');
	g.proxyPort = await links.proxied(proxyName(g.sim), 'ext', a, Number(p)).catch(() => null);
}
function punch(id: number | undefined, address: string, port: number) {
	const g = id ? gates.get(id) : undefined, via = address.includes(':') ? g?.v6 : g?.v4;
	if (via) for (const ms of [0, 300, 1000, 2500]) setTimeout(() => via.send(Buffer.from([0]), port, address, () => {}), ms);
}

// ---- the proxy's side of a candidate ----
const owners = new Map<string, { owner: string; real: string }>();
const resolved = new Map<string, Promise<string | null>>();
const resolveLocal = (host: string) => {
	if (!resolved.has(host)) resolved.set(host, Promise.race([lookup(host, { family: 4 }).then((r) => r.address), sleep(2000).then(() => null)]).catch(() => null));
	return resolved.get(host)!;
};
/** A candidate `viewer` received, as it is to use it: a proxy port here standing for it, or null to drop it. */
async function proxy(viewer: string, line: string, gate?: number): Promise<string | null> {
	const c = parseCandidate(line);
	const drop = (why: string) => { write('candidates.jsonl', { viewer, type: c?.type, dropped: why }); return null; };
	if (!c || c.protocol !== 'udp') return drop('not udp');
	if (gateFaces.has(`${c.address}:${c.port}`)) return null; // another sim's gate: for outside peers only
	let owner = 'ext', address = c.address, port = c.port;
	if (isStandIn(address)) {
		let o = owners.get(`${address}:${port}`);
		for (let k = 0; !o && k < 40; k++) { await sleep(50); o = owners.get(`${address}:${port}`); }
		if (!o) return drop('unknown stand-in');
		if (o.owner === viewer) return null;
		owner = o.owner;
		[address, port] = [o.real.split(':')[0], Number(o.real.split(':')[1])];
	} else {
		if (address.endsWith('.local')) address = (await resolveLocal(address)) ?? address;
		punch(gate, address, port);
		if (!isV4(address)) return drop(address.endsWith('.local') ? 'mdns unresolved' : 'not ipv4 (gate punched)');
	}
	const p = await links!.proxied(proxyName(owner), proxyName(viewer), address, port).catch(() => null);
	write('candidates.jsonl', { viewer, owner, type: c.type, proxied: !!p });
	return p ? withAddress(line, netInfo.ip!, p) : null;
}

// ---- in each page ----
/** Counts Convex calls by name, keeps every peer connection for sampling, strips TURN; and when shaped, sends stand-ins
 * and a gate's candidates and has every candidate it receives replaced by the proxy's. */
const PAGE = (sim: number, shaped: boolean, proxyIp: string | null, tap: string, tapPort: number) => `(() => {
	globalThis.__name ??= (f) => f;
	const standIn = ${standIn.toString()}, localSdp = ${localSdp.toString()}, gateCandidates = ${gateCandidates.toString()};
	window.liveSeekTarget = ${seekTarget.toString()};
	const sim = ${sim}, shaped = ${shaped}, proxyIp = ${JSON.stringify(proxyIp)};
	try { localStorage.setItem('cowatch-tap', ${JSON.stringify(tap)}); } catch { /* none */ }
	const w = window;
	w.probe = { calls: {}, pcs: [], opened: {}, errors: [], turnStripped: 0 };
	const count = (k) => { w.probe.calls[k] = (w.probe.calls[k] ?? 0) + 1; };
	const known = new Map();
	let port = 20000;
	const next = () => port++;
	const rewrite = (rec) => (line) => {
		const r = standIn(line, sim, known, next);
		if (!r) return null;
		if (r.fresh) void w.liveMine(r.fake, r.real);
		if (line.includes(' typ host') && r.real.split(':')[0] === proxyIp) { rec.host = r.real; bind(rec); }
		return r.line;
	};
	const bind = (rec) => { if (rec.gate && rec.host && !rec.bound) { rec.bound = true; void w.liveBindGate(rec.gate.id, rec.host); } };
	const Native = RTCPeerConnection;
	window.RTCPeerConnection = class extends Native {
		constructor(c) {
			const turn = (s) => [s.urls].flat().some((u) => /^turns?:/i.test(String(u)));
			if (c?.iceServers?.some(turn)) { w.probe.turnStripped++; c = { ...c, iceServers: c.iceServers.filter((s) => !turn(s)) }; }
			super(c);
			const rec = this.rec = { at: Date.now(), labels: [], pc: this, last: null };
			w.probe.pcs.push(rec);
			this.addEventListener('datachannel', (e) => { rec.labels.push(e.channel.label); e.channel.addEventListener('open', () => { w.probe.opened[e.channel.label] ??= Date.now(); }); });
			if (shaped) rec.gateP = w.liveGate().then((g) => { if (g) { rec.gate = g; bind(rec); rec.flushGate?.(); } return g; }).catch(() => null);
		}
		createDataChannel(label, init) {
			const dc = super.createDataChannel(label, init);
			this.rec.labels.push(label);
			dc.addEventListener('open', () => { w.probe.opened[label] ??= Date.now(); });
			return dc;
		}
		async setLocalDescription(d) {
			if (shaped) await this.rec.gateP; // so the gate's candidates are in it
			return d === undefined ? super.setLocalDescription() : super.setLocalDescription(d);
		}
		get localDescription() {
			const d = super.localDescription;
			if (!shaped || !d) return d;
			return new RTCSessionDescription({ type: d.type, sdp: localSdp(d.sdp, rewrite(this.rec), this.rec.gate ? gateCandidates(this.rec.gate) : []) });
		}
		get onicecandidate() { return this._oic ?? null; }
		set onicecandidate(fn) {
			this._oic = fn;
			const rec = this.rec;
			super.onicecandidate = !fn || !shaped ? fn : (e) => {
				const c = e.candidate;
				if (!c || !c.candidate) return fn({ candidate: c, url: e.url });
				const line = rewrite(rec)(c.candidate);
				if (!line) return;
				const ev = (l, type) => { const init = { candidate: l, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment };
					return { url: e.url, candidate: { ...init, type, url: c.url, protocol: c.protocol, toJSON: () => init } }; };
				fn(ev(line, c.type));
				// The gate's candidates trickle once there is a candidate to model them on and the gate is open.
				rec.flushGate = () => {
					if (rec.gateSent || !rec.gate || this._oic !== fn) return;
					rec.gateSent = true;
					for (const l of gateCandidates(rec.gate)) fn(ev(l, l.includes(' typ host') ? 'host' : 'srflx'));
				};
				rec.flushGate();
			};
		}
		async addIceCandidate(c) {
			if (shaped && c && c.candidate) {
				const g = await this.rec.gateP;
				const proxied = await w.liveProxy(c.candidate, g?.id);
				if (!proxied) return;
				c = { candidate: proxied, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment };
			}
			return super.addIceCandidate(c);
		}
		async setRemoteDescription(d) {
			if (shaped && d && d.sdp) {
				const g = await this.rec.gateP;
				const lines = await Promise.all(d.sdp.split('\\r\\n').map(async (l) => l.startsWith('a=candidate:') ? (await w.liveProxy(l.slice(2), g?.id).then((x) => x && 'a=' + x)) : l));
				d = { type: d.type, sdp: lines.filter((l) => l !== null).join('\\r\\n') };
			}
			return super.setRemoteDescription(d);
		}
	};
	// The room as the session tells the tap (playback: each change; sample and snapshot: every 2 s, kept when it moved),
	// and what it holds from where it plays.
	w.probe.room = []; w.probe.media = []; w.probe.held = null;
	const tapUrl = 'ws://127.0.0.1:${tapPort}/';
	const tapped = (j) => {
		const d = j.data, r = j.kind === 'playback' ? d : (j.kind === 'sample' || j.kind === 'snapshot') && d && d.room;
		if (d && d.telemetry && d.telemetry.buffer !== undefined && d.video) w.probe.held = { heldTo: d.video.at + d.telemetry.buffer, t: j.at };
		if (!r || w.probe.room.length >= 2000) return;
		const last = w.probe.room[w.probe.room.length - 1];
		if (j.kind !== 'playback' && last && ['paused', 'pos', 'rate', 'epoch'].every((k) => last[k] === r[k]) && (r.film === undefined || last.film === r.film)) return;
		w.probe.room.push(j.kind === 'playback' ? { t: j.at, via: 'playback', ...r } : { t: j.at, via: 'sample', ...(r.film !== undefined && { film: r.film }), paused: r.paused, pos: r.pos, rate: r.rate, epoch: r.epoch, ctrlTs: r.ctrlTs });
	};
	const send = WebSocket.prototype.send, ids = new WeakMap();
	WebSocket.prototype.send = function (d) {
		if (typeof d === 'string' && this.url.startsWith(tapUrl)) { try { tapped(JSON.parse(d)); } catch { /* not ours to break */ } return send.call(this, d); }
		let m = ids.get(this);
		if (!m) {
			ids.set(this, m = new Map());
			this.addEventListener('message', (e) => {
				if (typeof e.data !== 'string' || !e.data.includes('"QueryUpdated"')) return;
				for (const x of JSON.parse(e.data).modifications ?? []) if (x.type === 'QueryUpdated') count('result ' + (m.get(x.queryId) ?? '?'));
			});
		}
		if (typeof d === 'string') try {
			const j = JSON.parse(d);
			if (j.type === 'Mutation' || j.type === 'Action') count(j.type.toLowerCase() + ' ' + j.udfPath);
			for (const x of j.type === 'ModifyQuerySet' ? j.modifications ?? [] : []) if (x.type === 'Add') { m.set(x.queryId, x.udfPath); count('query ' + x.udfPath); }
		} catch { /* not JSON */ }
		return send.call(this, d);
	};
	addEventListener('error', (e) => w.probe.errors.push(String(e.message)));
	// What its video did.
	for (const type of ['play', 'pause', 'seeking', 'seeked', 'playing', 'waiting', 'canplay'])
		document.addEventListener(type, (e) => { const v = e.target; if (v instanceof HTMLVideoElement && w.probe.media.length < 5000)
			w.probe.media.push({ type, t: Date.now(), pos: Math.round(v.currentTime * 10) / 10, ready: v.readyState, seeking: v.seeking, paused: v.paused }); }, true);
})()`;

type Rec = { at: number; labels: string[]; pc: RTCPeerConnection; last: { in: number; out: number; rttMs?: number } | null; reported?: boolean };
type Probe = { calls: Record<string, number>; pcs: Rec[]; opened: Record<string, number>; errors: string[]; turnStripped: number; room: RoomSeen[]; media: MediaEvent[];
	held: { heldTo: number; t: number } | null };
/** In the page: what `Sample` holds, but its peer, times and load. */
async function look() {
	const w = window as unknown as { probe: Probe }, pcs = [];
	for (const r of w.probe.pcs) {
		if (r.pc.connectionState !== 'closed') try {
			const stats = await r.pc.getStats();
			let rttMs: number | undefined, tin = 0, tout = 0;
			for (const s of stats.values()) {
				if (s.type !== 'transport') continue;
				tin += s.bytesReceived ?? 0; tout += s.bytesSent ?? 0;
				const p = s.selectedCandidatePairId && stats.get(s.selectedCandidatePairId);
				if (p && p.currentRoundTripTime != null) rttMs = Math.round(p.currentRoundTripTime * 1000);
			}
			r.last = { in: tin, out: tout, rttMs };
		} catch { /* closed */ }
		if (r.pc.connectionState === 'closed' && r.reported) continue;
		if (r.pc.connectionState === 'closed') r.reported = true;
		pcs.push({ labels: [...new Set(r.labels)].join(','), state: r.pc.connectionState, ...r.last });
	}
	const totals = w.probe.pcs.reduce((a, r) => ({ in: a.in + (r.last?.in ?? 0), out: a.out + (r.last?.out ?? 0) }), { in: 0, out: 0 });
	const v = document.querySelector('video'), text = (e: Element | null) => e?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
	return {
		calls: w.probe.calls, opened: w.probe.opened, errors: w.probe.errors.slice(-5), turnStripped: w.probe.turnStripped, totals, pcs, room: w.probe.room, media: w.probe.media,
		roster: [...document.querySelectorAll('.roster li')].filter((li) => li.querySelector('b')).map((li) => ({
			name: text(li.querySelector('b')), you: !!li.querySelector('.t'), seed: (li as HTMLElement).dataset.seed === 'true', where: text(li.querySelector('.where')) })),
		chat: [...document.querySelectorAll('.msg')].map(text).slice(-3),
		notice: [...document.querySelectorAll('.notice, .error')].map((n) => text(n).slice(0, 300)).filter(Boolean),
		video: v && { t: Math.round(v.currentTime * 10) / 10, paused: v.paused, ready: v.readyState,
			buffered: v.buffered.length ? Math.round((v.buffered.end(v.buffered.length - 1) - v.currentTime) * 10) / 10 : 0 }
	};
}

// ---- the run ----
let stopping = false, wake = () => {};
const stopSoon = () => { stopping = true; wake(); };
const nap = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; });
let signals = 0;
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => {
	if (++signals > 1) { console.error('stopping at once'); void hardStop().then(() => process.exit(1)); return; }
	console.error('stopping: the sims leave, then everything stops (again to stop at once)');
	stopSoon();
});

let shaped = !opt.unshaped, unshapedWhy: string | undefined = opt.unshaped ? '--unshaped' : undefined;
if (shaped && !netInfo.ip) { shaped = false; unshapedWhy = `no IPv4 address on ${netInfo.iface ?? 'the default interface'} for the proxy (--iface, --proxy-ip)`; }
if (shaped) {
	const probe = await newGate('probe');
	if (!probe) { shaped = false; unshapedWhy = `no gate: STUN ${netInfo.stunHost ?? 'off'} gave no IPv4 mapping and there is no IPv6 address (--stun, --v6); outside peers couldn't be reached through the proxy`; }
	else event({ gate: { v4: !!probe.v4, v6: !!probe.v6 } });
}
if (!shaped) console.error(`UNSHAPED RUN: ${unshapedWhy}`);
event({ start: { n: N, link: opt.link, net: link, shaped, unshapedWhy, iface: netInfo.iface, cores, load: loadavg()[0] } });

const tokenFile = join(homedir(), '.cowatch-tap', 'token');
mkdirSync(join(homedir(), '.cowatch-tap'), { recursive: true, mode: 0o700 });
if (!existsSync(tokenFile)) writeFileSync(tokenFile, randomBytes(24).toString('hex'), { mode: 0o600 });
const tap = await startTap({ port: 0, token: readFileSync(tokenFile, 'utf8').trim(), out: join(out, 'tap') });
if (shaped) {
	links = new LinkProxy();
	for (const n of names) links.link(proxyName(n), link);
}

type Sim = { name: string; browser: Browser; page: Page; began: number; closed: boolean; errors: string[] };
const sims: Sim[] = [], samples: Sample[] = [];
const ARGS = ['--disable-features=WebRtcHideLocalIpsWithMdns,LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults',
	'--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'];
async function launch(k: number) {
	const name = names[k];
	if (shaped) refill(name);
	const browser = await chromium.launch({ args: ARGS, handleSIGINT: false, handleSIGTERM: false }); // a signal ends the run softly, below
	const context = await browser.newContext({ locale: 'en-GB' });
	if (shaped) {
		await context.exposeBinding('liveMine', (_, fake: string, real: string) => { owners.set(fake, { owner: name, real }); });
		await context.exposeBinding('liveGate', () => openGate(name));
		await context.exposeBinding('liveBindGate', (_, id: number, real: string) => bindGate(id, real));
		await context.exposeBinding('liveProxy', (_, line: string, gate?: number) => proxy(name, line, gate).catch(() => null));
	}
	await context.addInitScript('globalThis.__name = (f) => f'); // tsx names the functions this script hands the page
	await context.addInitScript(PAGE(k + 1, shaped, netInfo.ip, JSON.stringify({ port: tap.port, token: readFileSync(tokenFile, 'utf8').trim() }), tap.port));
	const page = await context.newPage();
	const sim: Sim = { name, browser, page, began: Date.now(), closed: false, errors: [] };
	sims.push(sim);
	page.on('console', (m) => { if (m.type() === 'error') write('events.jsonl', { peer: name, console: m.text().slice(0, 400) }); });
	page.on('pageerror', (e) => { sim.errors.push(String(e).slice(0, 300)); event({ peer: name, pageerror: String(e).slice(0, 300) }); });
	await page.goto(url);
	await page.getByLabel(EN['cowatch.identity.name']).fill(name);
	await page.getByRole('button', { name: EN['cowatch.view.join'] }).click();
	event({ peer: name, joined: (Date.now() - sim.began) / 1000 });
}

let chatted = !opt.chat;
const proxyStats: { last: ProxyStats | null } = { last: null };
async function sampleAll() {
	if (links) {
		const st = proxyStats.last = await links.stats();
		write('proxy.jsonl', { forwarded: st.forwarded, dropped: st.dropped, queued: st.queued, downDrops: st.downDrops,
			failed: st.failed, lateness: st.lateness, through: through(st.sockets),
			gates: Object.fromEntries(names.map((n) => [n, [...gates.values()].filter((g) => g.sim === n && g.used).length])) });
	}
	const load = loadavg()[0];
	await Promise.all(sims.filter((x) => !x.closed).map(async (x) => {
		const r = await x.page.evaluate(look).catch((e: unknown) => ({ failed: String(e).slice(0, 200) }));
		if ('failed' in r) return write('events.jsonl', { peer: x.name, sampleFailed: r.failed });
		const s: Sample = { peer: x.name, s: Math.round((Date.now() - x.began) / 1000), at: Date.now(), load, ...r, video: r.video ?? null };
		samples.push(s);
		const { room, media, ...kept } = s;
		write('samples.jsonl', { ...kept, room: room?.length, media: media?.length, chat: r.chat, turnStripped: r.turnStripped });
		if (!chatted && x.name === names[0] && r.pcs.some((p) => p.labels.includes('room/2') && p.state === 'connected')) {
			chatted = true;
			await x.page.getByLabel(EN['cowatch.chat.message'], { exact: true }).fill(`${x.name}: one of ${N} simulated test peers`).catch(() => {});
			await x.page.keyboard.press('Enter').catch(() => {});
			event({ peer: x.name, chatSent: s.s });
		}
	}));
}
const seeded = () => sims.length === N && sims.every((x) => samples.some((s) => s.peer === x.name && s.roster.some((r) => r.you && r.seed)));

/** In a sim's page: a seek to a random place (`rnd`) in what it holds from where it plays (`inside`), or past that
 * (seekTarget), if it has control (the roster's "everyone" button is enabled), a film, and the tap has said what it
 * holds. Past it means past what the player reads ahead (`readAhead`). */
async function seekIn({ inside, rnd, everyone, readAhead }: { inside: boolean; rnd: number; everyone: string; readAhead: number }): Promise<{ why: string } | Omit<SimSeek, 't' | 'by'>> {
	const probe = (window as unknown as { probe: Probe }).probe, asked = Date.now();
	for (let k = 0; k < 30 && !(probe.held && probe.held.t >= asked); k++) await new Promise((r) => setTimeout(r, 100)); // the next sample's, if it comes soon
	const v = document.querySelector('video'), h = probe.held, held = h && { heldTo: h.heldTo, ageS: (Date.now() - h.t) / 1000 };
	const ctl = [...document.querySelectorAll('.roster button.ctl')].find((b) => b.getAttribute('aria-label') === everyone) as HTMLButtonElement | undefined;
	if (!ctl || ctl.disabled) return { why: 'no control' };
	if (!v || v.readyState < 1 || !Number.isFinite(v.duration)) return { why: 'no film' };
	const seed = !!document.querySelector('.roster li[data-seed="true"] .t'), from = v.currentTime;
	const target = (window as unknown as { liveSeekTarget: typeof seekTarget }).liveSeekTarget(from, v.duration, held, seed, inside, rnd, readAhead);
	if (!target) return { why: 'what it holds not yet known' };
	v.currentTime = target.to;
	return { from: Math.round(from * 10) / 10, ...target, heldTo: held && Math.round(held.heldTo * 10) / 10, heldAgeS: held && +held.ageS.toFixed(1) };
}
const simSeeks: SimSeek[] = [];
let seeksLeft = SEEKS;

const started = Date.now();
let endedBy = 'time', allSeedAt: number | null = null;
const launching = (async () => {
	for (let k = 0; k < N && !stopping; k++) {
		await launch(k).catch((e: unknown) => event({ peer: names[k], launchFailed: String(e).slice(0, 300) }));
		if (k < N - 1) await sleep(STAGGER * 1000);
	}
})();
// --seeks: evenly over the run, each by the first sim that can.
const seeking = (async () => {
	for (let k = 0; k < SEEKS && !stopping; k++, seeksLeft--) {
		const due = started + ((k + 1) * MINUTES * 60_000) / (SEEKS + 1);
		while (Date.now() < due && !stopping) await sleep(Math.min(500, due - Date.now()));
		if (stopping) break;
		const why: string[] = [];
		for (const x of sims.filter((y) => !y.closed)) {
			const r = await x.page.evaluate(seekIn, { inside: k % 2 === 0, rnd: Math.random(), everyone: EN['cowatch.chat.everyone'], readAhead: READ_AHEAD_SECONDS + MAX_SEGMENT_SECONDS })
				.catch((e: unknown) => ({ why: String(e).slice(0, 100) }));
			if ('to' in r) { simSeeks.push({ t: Date.now(), by: x.name, ...r }); event({ peer: x.name, seek: k + 1, ...r }); break; }
			why.push(`${x.name}: ${r.why}`);
		}
		if (why.length === sims.filter((y) => !y.closed).length) event({ seek: k + 1, skipped: why.join('; ') });
	}
	seeksLeft = 0;
})();
while (Date.now() - started < MINUTES * 60_000 && !stopping) {
	await nap(10_000);
	await sampleAll();
	if (!allSeedAt && seeded()) { allSeedAt = Date.now(); event({ allFullSeed: Math.round((allSeedAt - started) / 1000) }); }
	if (allSeedAt && Date.now() - allSeedAt >= AFTER * 60_000 && seeksLeft <= 0) { endedBy = `every sim a full seed, then ${AFTER} min`; break; }
}
if (stopping) endedBy = 'signal';
stopping = true;
await launching;
await seeking;
await sampleAll();
const ended = Date.now();

// ---- leaving: last first; how soon each other sim's roster drops it ----
const leaves: Leave[] = [];
const rosterNames = (x: Sim) => x.page.evaluate(() => [...document.querySelectorAll('.roster li b')].map((b) => b.textContent?.trim() ?? '')).catch(() => null);
for (const x of [...sims].reverse()) {
	const others = sims.filter((y) => !y.closed && y !== x), closedAt = Date.now(), droppedMs: Record<string, number> = {};
	await x.page.close().catch(() => {});
	x.closed = true;
	while (Date.now() - closedAt < 20_000 && Object.keys(droppedMs).length < others.length && signals < 2) {
		await Promise.all(others.filter((y) => droppedMs[y.name] == null).map(async (y) => {
			const r = await rosterNames(y);
			if (r && !r.includes(x.name)) droppedMs[y.name] = Date.now() - closedAt;
		}));
		await sleep(100);
	}
	const l = { left: x.name, droppedMs, notDropped: others.filter((y) => droppedMs[y.name] == null).map((y) => y.name) };
	leaves.push(l);
	event(l);
	await sleep(1500);
}

async function hardStop() {
	for (const x of sims) await x.browser.close().catch(() => {});
	links?.close();
	for (const g of gates.values()) for (const s of [g.v4, g.v6, ...g.inner.values()]) try { s?.close(); } catch { /* closed */ }
	await tap.close();
}
await hardStop();

const summary = summarize({
	names: sims.map((x) => x.name), began: Object.fromEntries(sims.map((x) => [x.name, x.began])), samples, leaves,
	proxy: proxyStats.last && { lateness: proxyStats.last.lateness, through: through(proxyStats.last.sockets) },
	cores, link, linkName: opt.link!, shaped, unshapedWhy, cachedTemplate: EN['cowatch.peer.cached'],
	pageErrors: Object.fromEntries(sims.map((x) => [x.name, x.errors])), started, ended, endedBy, seeks: simSeeks
});
// What each page knew of the room and what its video did, as the summary's playback was worked out from.
writeFileSync(join(out, 'playback.json'), `${JSON.stringify(Object.fromEntries(sims.map((x) => {
	const l = samples.filter((s) => s.peer === x.name).at(-1);
	return [x.name, { began: x.began, room: l?.room ?? [], media: l?.media ?? [] }];
})))}\n`);
writeFileSync(join(out, 'summary.json'), `${JSON.stringify(summary, null, 1)}\n`);
console.log(`\n${summaryText(summary)}\n\n${out}`);
process.exit(0);
