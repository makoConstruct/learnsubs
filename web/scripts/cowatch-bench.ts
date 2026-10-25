// Watch-together throughput bench: real Swarms in real browsers, on this machine and optionally another one over SSH.
//
//   node --import tsx scripts/cowatch-bench.ts [options]
//
//   --peers "src@local a@local<src b@remote<a"   peers: name@machine, `<parent` for who it downloads from (no parent:
//                                               the one with the file). machine is local or remote.
//   --remote <ssh host>     the other machine: runs its own Google Chrome headless, driven over CDP through SSH;
//                           its pages load this machine's dev server through a reverse tunnel
//   --remote-chrome <path>  Chrome on the remote (default: the macOS install)
//   --mb 256                film size in MiB
//   --seconds 90            give up after this long
//   --bitrate 8             Mbit/s a simulated player plays at on each viewer (0: no player, fetch only)
//   --ahead 30              seconds the player reads ahead of where it plays, like a <video> element
//   --net "rtt=80,loss=0.5,up=40,down=200,queue=100"   impair every peer's access link, through a UDP proxy here:
//                           rtt ms (peer to peer), loss % per packet, up/down Mbit/s, queue ms before tail drop.
//                           Per peer: "a@local<src[up=10,rtt=200]". Unset: browsers connect directly.
//   --raw                   instead of the swarm, blast a bare data channel from each parent to each child: the ceiling
//   --pcs 1                 with --raw, peer connections per pair
//   --lanes <n>             peer connections a child opens to its parent (default: the swarm's LANES)
//   --trace                 print each lane's state every second (blocks owed, rate, time since it last delivered)
//   --json out.json         write the samples and summary
//   --base <url>            use a running dev server instead of starting one (remote pages need it on --port)
//
// No Convex: signalling goes through this script, as in e2e/peer-relay.spec.ts.
import { chromium, type Browser, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import dgram from 'node:dgram';
import { writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({ options: {
	peers: { type: 'string', default: 'src@local a@local<src' },
	remote: { type: 'string' },
	'remote-chrome': { type: 'string', default: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
	mb: { type: 'string', default: '256' },
	seconds: { type: 'string', default: '90' },
	bitrate: { type: 'string', default: '8' },
	ahead: { type: 'string', default: '30' },
	net: { type: 'string' },
	raw: { type: 'boolean', default: false },
	pcs: { type: 'string', default: '1' },
	lanes: { type: 'string' },
	json: { type: 'string' },
	trace: { type: 'boolean', default: false },
	base: { type: 'string' },
	port: { type: 'string', default: '5287' },
	cdp: { type: 'string', default: '9387' }
} });

type Net = { rtt: number; loss: number; up: number; down: number; queue: number };
type Spec = { name: string; machine: 'local' | 'remote'; parent: string | null; net: Net };
const NET: Net = { rtt: 0, loss: 0, up: 0, down: 0, queue: 100 };
function net(text: string | undefined, base: Net): Net {
	const n = { ...base };
	for (const kv of (text ?? '').split(',').filter(Boolean)) {
		const [k, v] = kv.split('=');
		if (!(k in n) || !Number.isFinite(Number(v))) throw new Error(`bad --net entry ${kv}`);
		n[k as keyof Net] = Number(v);
	}
	return n;
}
const impaired = !!opt.net || /\[/.test(opt.peers!);
const defaults = net(opt.net, NET);
const specs: Spec[] = opt.peers!.trim().split(/\s+/).map((p) => {
	const m = /^(\w+)@(local|remote)(?:<(\w+))?(?:\[(.*)\])?$/.exec(p);
	if (!m) throw new Error(`bad peer ${p}`);
	return { name: m[1], machine: m[2] as Spec['machine'], parent: m[3] ?? null, net: net(m[4], defaults) };
});
const source = specs.filter((s) => !s.parent);
if (source.length !== 1) throw new Error('exactly one peer has no parent: the one with the file');
for (const s of specs) if (s.parent && !specs.some((p) => p.name === s.parent)) throw new Error(`${s.name}'s parent ${s.parent} is not a peer`);
if (specs.some((s) => s.machine === 'remote') && !opt.remote) throw new Error('remote peers need --remote <ssh host>');
const SIZE = Number(opt.mb) << 20, PORT = Number(opt.port), CDP = Number(opt.cdp);
const base = opt.base ?? `http://127.0.0.1:${PORT}`;

const children: ChildProcess[] = [];
const cleanup: (() => Promise<unknown> | void)[] = [];
let stopping = false;
async function shutdown() {
	stopping = true;
	for (const c of cleanup.splice(0).reverse()) await Promise.resolve(c()).catch(() => {});
	for (const c of children) c.kill();
}
process.on('SIGINT', () => void shutdown().then(() => process.exit(130)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, ms: number, f: () => Promise<T>): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		try { return await f(); } catch (e) { if (Date.now() > end) throw new Error(`${what}: ${(e as Error).message}`); }
		await sleep(250);
	}
}

// ---- Impairment: every candidate a peer sends is replaced by a proxy port here, shaped by both ends' links. ----

type Link = Net & { upBusy: number; downBusy: number };
const links = new Map(specs.map((s) => [s.name, { ...s.net, upBusy: 0, downBusy: 0 } as Link]));
const stats = { dropped: 0, queued: 0, forwarded: 0 };
function shape(from: string, to: string, size: number, deliver: () => void) {
	const x = links.get(from)!, y = links.get(to)!, now = performance.now();
	if (Math.random() * 200 < x.loss + y.loss) return void stats.dropped++;
	let t = now;
	if (x.up) {
		const start = Math.max(t, x.upBusy);
		if (start - t > x.queue) return void stats.queued++;
		t = x.upBusy = start + size * 8 / (x.up * 1000);
	}
	t += (x.rtt + y.rtt) / 4;
	if (y.down) {
		const start = Math.max(t, y.downBusy);
		if (start - t > y.queue) return void stats.queued++;
		t = y.downBusy = start + size * 8 / (y.down * 1000);
	}
	stats.forwarded++;
	line(`${from}>${to}`, t, deliver);
}
/** Packets on one path leave in the order they came: per-packet timers would reorder them, which SCTP takes for loss. */
const lines = new Map<string, { queue: { at: number; deliver: () => void }[]; timer?: ReturnType<typeof setTimeout> }>();
function line(path: string, at: number, deliver: () => void) {
	let l = lines.get(path);
	if (!l) lines.set(path, l = { queue: [] });
	const q = l.queue, last = q.at(-1);
	q.push({ at: Math.max(at, last?.at ?? 0), deliver });
	const drain = () => {
		l.timer = undefined;
		const now = performance.now();
		while (q.length && q[0].at <= now + 0.5) { const p = q.shift()!; if (!stopping) try { p.deliver(); } catch { /* closed */ } }
		if (q.length) l.timer = setTimeout(drain, q[0].at - now);
	};
	if (!l.timer) { if (at <= performance.now()) drain(); else l.timer = setTimeout(drain, q[0].at - performance.now()); }
}
const ipv4 = (f: (name: string, address: string) => boolean) => Object.entries(networkInterfaces())
	.flatMap(([name, list]) => (list ?? []).filter((a) => a.family === 'IPv4' && !a.internal && f(name, a.address)).map((a) => a.address))[0];
// Peers here reach the proxy on the LAN address; the remote one over Tailscale (macOS blocks this process's LAN sends).
const proxyFor = { local: ipv4(() => true), remote: ipv4((_, a) => a.startsWith('100.')) ?? ipv4(() => true) };

/** "X's candidate as Y sees it": a socket here; what arrives from Y goes on to X from a socket kept per Y address. */
async function proxied(owner: string, viewer: string, address: string, port: number): Promise<number> {
	const listen = dgram.createSocket({ type: 'udp4', recvBufferSize: 8 << 20, sendBufferSize: 8 << 20 }), back = new Map<string, dgram.Socket>();
	listen.on('error', () => {});
	listen.on('message', (msg, from) => {
		const key = `${from.address}:${from.port}`;
		let q = back.get(key);
		if (!q) {
			const sock = q = dgram.createSocket({ type: 'udp4', recvBufferSize: 8 << 20, sendBufferSize: 8 << 20 });
			sock.on('error', () => {});
			sock.on('message', (reply) => shape(owner, viewer, reply.length, () => listen.send(reply, from.port, from.address)));
			sock.bind(0);
			back.set(key, sock);
			cleanup.push(() => void sock.close());
		}
		const sock = q;
		shape(viewer, owner, msg.length, () => sock.send(msg, port, address));
	});
	await new Promise<void>((r) => listen.bind(0, () => r()));
	cleanup.push(() => void listen.close());
	return listen.address().port;
}
/** Which peer gathered each candidate, by address: peers tell the bench theirs as they gather them. */
const owners = new Map<string, string>();
const endpoint = (c: string) => { const p = c.split(' '); return `${p[4]}:${p[5]}`; };
/** A remote candidate as `viewer` should use it: a proxy port here standing for it, or null to drop it. */
async function proxy(viewer: string, c: string): Promise<string | null> {
	const parts = c.split(' ');
	if (parts[2]?.toLowerCase() !== 'udp' || !/^\d+\.\d+\.\d+\.\d+$/.test(parts[4])) return null;
	let owner = owners.get(endpoint(c));
	for (let k = 0; !owner && k < 20; k++) { await sleep(50); owner = owners.get(endpoint(c)); }
	if (!owner || owner === viewer) return null;
	if (process.env.BENCH_DEBUG) console.error(`candidate ${owner}→${viewer}: ${parts[4]}:${parts[5]} ${parts[7]}`);
	const port = await proxied(owner, viewer, parts[4], Number(parts[5]));
	parts[4] = proxyFor[machine(viewer)];
	parts[5] = String(port);
	return parts.join(' ');
}
/** In each page when impaired: every peer connection learns the other end's candidates only through the proxy, whether
 * they came by the bench's signalling or over another data channel (a swarm's further lanes). */
const IMPAIR = `(() => {
	const Native = RTCPeerConnection;
	window.RTCPeerConnection = class extends Native {
		constructor(config) {
			super(config);
			this.addEventListener('icecandidate', (e) => { if (e.candidate && e.candidate.candidate) window.benchMine(e.candidate.candidate); });
		}
		async addIceCandidate(c) {
			if (c && c.candidate) {
				const proxied = await window.benchProxy(c.candidate);
				if (!proxied) return;
				c = { ...c, candidate: proxied };
			}
			return super.addIceCandidate(c);
		}
		setRemoteDescription(d) {
			return super.setRemoteDescription(d && d.sdp ? { type: d.type, sdp: d.sdp.split('\\r\\n').filter((l) => !l.startsWith('a=candidate:')).join('\\r\\n') } : d);
		}
	};
})()`;

// ---- Browsers ----

const machine = (name: string) => specs.find((s) => s.name === name)!.machine;
async function start(): Promise<Record<'local' | 'remote', Browser | null>> {
	if (!opt.base) {
		const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'dev', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
			{ stdio: ['ignore', 'ignore', 'inherit'] });
		children.push(vite);
		vite.on('exit', (code) => { if (!stopping) { console.error(`dev server exited (${code}): is port ${PORT} taken? Try --port`); process.exit(1); } });
	}
	await until('dev server', 60_000, async () => { const r = await fetch(`${base}/robots.txt`); if (!r.ok) throw new Error(String(r.status)); });
	const args = ['--disable-features=WebRtcHideLocalIpsWithMdns'];
	const local = specs.some((s) => s.machine === 'local') ? await chromium.launch({ args }) : null;
	if (local) cleanup.push(() => local.close());
	let remote: Browser | null = null;
	if (specs.some((s) => s.machine === 'remote')) {
		const chrome = opt['remote-chrome']!.replace(/'/g, `'\\''`);
		const ssh = spawn('ssh', ['-o', 'ControlPath=none', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
			'-L', `${CDP}:127.0.0.1:${CDP}`, '-R', `${PORT}:127.0.0.1:${PORT}`, opt.remote!,
			`dir=$(mktemp -d); '${chrome}' --headless=new --remote-debugging-port=${CDP} --user-data-dir="$dir" --no-first-run ` +
			`--no-default-browser-check ${args.join(' ')} about:blank >/dev/null 2>&1 & pid=$!; cat >/dev/null; kill $pid; sleep 1; rm -rf "$dir"`],
			{ stdio: ['pipe', 'inherit', 'inherit'] });
		children.push(ssh);
		cleanup.push(() => { ssh.stdin!.end(); return sleep(1500); });
		remote = await until('remote chrome', 30_000, () => chromium.connectOverCDP(`http://127.0.0.1:${CDP}`));
	}
	return { local, remote };
}

type Player = { pos: number; play: number; started: boolean; startup: number; stalls: number; stalled: number; stalling: boolean; t0: number };
// What the bench uses of the page's Swarm (src/lib/cowatch/swarm.ts), which it loads from the dev server: importing its
// types here would typecheck the app's modules under this script's config.
type BenchLink = { bytesIn: number; bytesOut: number };
type Swarm = { width: number; downloaded: number; uploaded: number; duplicated: number; ready: Promise<void>; parent: BenchLink | null; kids: Set<BenchLink>; welcome: { sizes: [number, number] } | null;
	progress(): number; attach(candidates: string[]): Promise<unknown>; read(r: number, start: number, end: number): Promise<Uint8Array>;
	onSignal(from: string, s: unknown): Promise<void> };
type SwarmClass = new (film: string, signal: (to: string, s: unknown) => Promise<unknown>, source: { meta: Uint8Array; file: File } | null,
	ice: () => Promise<RTCConfiguration>) => Swarm;
type Bench = Window & { swarm: Swarm; player?: Player; raw: Raw; signal: (to: string, s: unknown) => Promise<void>; rawSignal: (to: string, s: unknown) => Promise<void> };
type Raw = { pcs: Map<string, RTCPeerConnection>; got: number; sent: number; onSignal: (from: string, s: RawSignal) => Promise<void>;
	blast: (to: string, n: number, seconds: number) => Promise<void> };
type RawSignal = { id: string; k: 'offer' | 'answer' | 'ice'; sdp?: string; candidates?: (RTCIceCandidateInit | null)[] };

const pages = new Map<string, Page>();
async function peer(spec: Spec, browser: Browser): Promise<Page> {
	const context = await browser.newContext();
	await context.addInitScript('globalThis.__name = (f) => f'); // tsx names the functions this script hands the page
	const page = await context.newPage();
	pages.set(spec.name, page);
	page.on('pageerror', (e) => console.error(`[${spec.name}] ${e.message}`));
	const route = (fn: string) => async (_: unknown, to: string, s: unknown) => {
		const target = pages.get(to), out = s;
		if (!target) return;
		await target.evaluate(({ fn, from, s }) => { void (window as unknown as Record<string, { onSignal(f: string, s: unknown): Promise<void> }>)[fn].onSignal(from, s); },
			{ fn, from: spec.name, s: out }).catch(() => {});
	};
	if (impaired) {
		await page.exposeBinding('benchMine', (_: unknown, candidate: string) => { owners.set(endpoint(candidate), spec.name); });
		await page.exposeBinding('benchProxy', (_: unknown, candidate: string) => proxy(spec.name, candidate));
		await context.addInitScript(IMPAIR);
	}
	await page.exposeBinding('signal', route('swarm'));
	await page.exposeBinding('rawSignal', route('raw'));
	await page.goto(`${base}/robots.txt`);
	await page.evaluate(async ({ source, size, raw, lanes }) => {
		const w = window as unknown as Bench;
		const path = '/src/lib/cowatch/swarm.ts';
		const { Swarm } = await import(/* @vite-ignore */ path) as { Swarm: SwarmClass };
		const ice = async () => ({ iceServers: [] });
		let file: File | null = null;
		if (source) {
			const bytes = new Uint8Array(size);
			for (let i = 0; i < size; i++) bytes[i] = i % 251;
			file = new File([bytes], 'bench.mp4', { type: 'video/mp4' });
		}
		w.swarm = new Swarm('bench', (to, s) => w.signal(to, s), file && { meta: new TextEncoder().encode('{"bench":true}'), file }, ice);
		if (lanes) w.swarm.width = lanes;
		await w.swarm.ready;
		if (!raw) return;
		// A bare data channel per connection, kept as full as the swarm's could ever be.
		const pcs = new Map<string, RTCPeerConnection>();
		const open = (to: string, id: string) => {
			const pc = new RTCPeerConnection({ iceServers: [] });
			pcs.set(id, pc);
			pc.onicecandidate = (e) => void w.rawSignal(to, { id, k: 'ice', candidates: [e.candidate && e.candidate.toJSON()] });
			return pc;
		};
		w.raw = { pcs, got: 0, sent: 0,
			async onSignal(from, s) {
				let pc = pcs.get(s.id);
				if (s.k === 'offer') {
					pc = open(from, s.id);
					pc.ondatachannel = (e) => { e.channel.binaryType = 'arraybuffer'; e.channel.onmessage = (m) => { w.raw.got += (m.data as ArrayBuffer).byteLength; }; };
					await pc.setRemoteDescription({ type: 'offer', sdp: s.sdp! });
					await pc.setLocalDescription(await pc.createAnswer());
					await w.rawSignal(from, { id: s.id, k: 'answer', sdp: pc.localDescription!.sdp });
				} else if (s.k === 'answer') await pc?.setRemoteDescription({ type: 'answer', sdp: s.sdp! });
				else for (const c of s.candidates ?? []) await pc?.addIceCandidate(c ?? undefined).catch(() => {});
			},
			async blast(to, n, seconds) {
				const chunk = new Uint8Array(64 << 10);
				await Promise.all(Array.from({ length: n }, async (_, k) => {
					const id = `${to}-${k}`, pc = open(to, id), dc = pc.createDataChannel('raw', { ordered: true });
					dc.bufferedAmountLowThreshold = 4 << 20;
					await pc.setLocalDescription(await pc.createOffer());
					await w.rawSignal(to, { id, k: 'offer', sdp: pc.localDescription!.sdp });
					await new Promise((r) => { dc.onopen = r; });
					const end = performance.now() + seconds * 1000;
					while (performance.now() < end) {
						while (dc.bufferedAmount < 8 << 20) { dc.send(chunk); w.raw.sent += chunk.length; }
						await new Promise((r) => dc.addEventListener('bufferedamountlow', r, { once: true }));
					}
				}));
			}
		};
	}, { source: !spec.parent, size: SIZE, raw: opt.raw, lanes: Number(opt.lanes ?? 0) });
	return page;
}

// ---- Run ----

type Sample = { t: number; peers: Record<string, { have: number; in: number; out: number; dup: number; kids: number; player?: Player; parent: boolean }> };
async function sample(): Promise<Sample['peers']> {
	const out: Sample['peers'] = {};
	await Promise.all(specs.map(async (s) => {
		out[s.name] = await pages.get(s.name)!.evaluate(() => {
			const w = window as unknown as Bench, sw = w.swarm;
			if (w.raw) return { have: 0, in: w.raw.got, out: w.raw.sent, dup: 0, kids: 0, parent: false };
			// A swarm from before the counters (--base pointing at an older checkout): count what it has.
			return { have: sw.progress(), in: sw.downloaded ?? sw.progress() * (sw.welcome?.sizes[1] ?? 0), out: sw.uploaded ?? 0, dup: sw.duplicated ?? 0,
				kids: sw.kids.size, parent: !!sw.parent, ...(w.player && { player: { ...w.player } }) };
		});
	}));
	return out;
}

const mbit = (bytes: number, s: number) => (bytes * 8 / s / 1e6);
async function main() {
	const browsers = await start();
	for (const s of specs) await peer(s, browsers[s.machine]!);
	const order = [...specs].sort((a, b) => depth(a) - depth(b));
	const t0 = performance.now();
	const bitrate = Number(opt.bitrate), seconds = Number(opt.seconds);
	if (opt.raw) {
		for (const s of order) if (s.parent) void pages.get(s.parent)!.evaluate(({ to, n, seconds }) => (window as unknown as Bench).raw.blast(to, n, seconds),
			{ to: s.name, n: Number(opt.pcs), seconds }).catch((e: Error) => console.error(`[${s.parent}→${s.name}] ${e.message}`));
	} else {
		for (const s of order) {
			if (!s.parent) continue;
			const ok = await pages.get(s.name)!.evaluate(async (parent) => !!(await (window as unknown as Bench).swarm.attach([parent])), s.parent);
			if (!ok) throw new Error(`${s.name} could not attach to ${s.parent}`);
			if (bitrate) await pages.get(s.name)!.evaluate(({ rate, ahead }) => {
				const w = window as unknown as Bench, sw = w.swarm, size = sw.welcome!.sizes[1];
				const p: Player = w.player = { pos: 0, play: 0, started: false, startup: 0, stalls: 0, stalled: 0, stalling: false, t0: performance.now() };
				void (async () => {
					while (p.pos < size) {
						if (p.pos - p.play > ahead * rate) { await new Promise((r) => setTimeout(r, 50)); continue; }
						p.pos += (await sw.read(1, p.pos, size - 1)).length;
					}
				})();
				let last = performance.now();
				const tick = setInterval(() => {
					const now = performance.now(), dt = (now - last) / 1000;
					last = now;
					if (!p.started) { if (p.pos >= Math.min(size, 2 * rate)) { p.started = true; p.startup = (now - p.t0) / 1000; } return; }
					if (p.play >= size) return clearInterval(tick);
					const want = Math.min(size, p.play + rate * dt);
					if (want <= p.pos) { p.play = want; p.stalling = false; }
					else { p.play = p.pos; if (!p.stalling) p.stalls++; p.stalling = true; p.stalled += dt; }
				}, 100);
			}, { rate: bitrate * 1e6 / 8, ahead: Number(opt.ahead) });
			console.log(`${((performance.now() - t0) / 1000).toFixed(1)}s  ${s.name} attached to ${s.parent}`);
		}
	}
	const samples: Sample[] = [];
	const done: Record<string, number> = {};
	let prev = { t: performance.now(), peers: await sample() };
	const kids = specs.filter((s) => s.parent);
	while ((performance.now() - t0) / 1000 < seconds + (opt.raw ? 2 : 0)) {
		await sleep(1000);
		const now = { t: performance.now(), peers: await sample() }, dt = (now.t - prev.t) / 1000;
		const t = (now.t - t0) / 1000;
		samples.push({ t, peers: now.peers });
		const cells = specs.map((s) => {
			const a = now.peers[s.name], b = prev.peers[s.name];
			const down = mbit(Math.max(0, a.in - b.in), dt), up = mbit(Math.max(0, a.out - b.out), dt);
			if (s.parent && a.have >= 1 && !(s.name in done)) done[s.name] = t;
			const player = a.player ? ` ${a.player.started ? '' : 'starting '}${a.player.stalling ? 'STALL ' : ''}buf ${((a.player.pos - a.player.play) / (bitrate * 125_000)).toFixed(0)}s` : '';
			return `${s.name} ${s.parent ? `↓${down.toFixed(0).padStart(4)}` : ''}${a.kids || opt.raw ? ` ↑${up.toFixed(0).padStart(4)}` : ''}${opt.raw ? '' : ` ${(a.have * 100).toFixed(0).padStart(3)}%`}${player}`;
		});
		console.log(`${t.toFixed(0).padStart(4)}s  ${cells.join('  |  ')}${impaired ? `  [proxy fwd ${stats.forwarded} drop ${stats.dropped} queue ${stats.queued}]` : ''}`);
		if (opt.trace) for (const s of specs) console.log(`        ${s.name}: ${await pages.get(s.name)!.evaluate(() => {
			// The swarm's private state, for seeing what each lane is doing.
			const sw = (window as unknown as { swarm: Record<string, unknown> }).swarm, now = performance.now();
			const lanes = (sw.lanes as { link: { dc: RTCDataChannel | null }; owed: Set<string>; last: number; rate: number; stuck: boolean }[])
				.map((l) => `${l.owed.size}${l.stuck ? 'S' : ''} ${(l.rate * 8 / 1e6).toFixed(1)}M ${((now - l.last) / 1000).toFixed(1)}s`);
			const kids = sw.kidLanes as Map<{ asks: unknown[]; sending: string | null; dc: RTCDataChannel | null }, Map<string, { asks: unknown[]; sending: string | null; dc: RTCDataChannel | null }>>;
			const ups = [...(sw.kids as Set<{ asks: unknown[]; sending: string | null; dc: RTCDataChannel | null }>)].flatMap((k) => [k, ...(kids.get(k)?.values() ?? [])])
				.map((l) => `${l.asks.length}${l.sending === 'waiting' ? 'W' : l.sending ? '>' : ''} ${((l.dc?.bufferedAmount ?? 0) / 1024).toFixed(0)}k`);
			return `${lanes.length ? `down [${lanes.join(' | ')}] pending ${(sw.pending as Map<string, unknown>).size} urgent ${(sw.urgent as Set<string>).size}` : ''}${ups.length ? ` up [${ups.join(' | ')}]` : ''}`;
		})}`);
		prev = now;
		if (!opt.raw && kids.every((s) => s.name in done && (!bitrate || (now.peers[s.name].player?.play ?? 0) >= SIZE))) break;
		if (!opt.raw && !bitrate && kids.every((s) => s.name in done)) break;
	}
	const last = samples.at(-1)!;
	console.log('\nsummary');
	const summary = kids.map((s) => {
		// Averaged from the start of the run, connecting included.
		const p = last.peers[s.name], got = p.in, span = done[s.name] ?? last.t;
		const row = { peer: s.name, from: s.parent, machine: s.machine, mbit: +mbit(got, span).toFixed(1), complete: done[s.name] ?? null,
			duplicated: got ? +(p.dup / got * 100).toFixed(1) : 0,
			...(p.player && { startup: +p.player.startup.toFixed(1), stalls: p.player.stalls, stalled: +p.player.stalled.toFixed(1) }) };
		console.log(`  ${s.name.padEnd(6)} ← ${s.parent!.padEnd(6)} ${String(row.mbit).padStart(6)} Mbit/s avg (${row.duplicated}% twice)  ${row.complete ? `complete ${row.complete.toFixed(0)}s` : `${(p.have * 100).toFixed(0)}% at end`}` +
			(p.player ? `  player: startup ${row.startup}s, ${row.stalls} stalls, ${row.stalled}s stalled` : ''));
		return row;
	});
	if (opt.json) writeFileSync(opt.json, JSON.stringify({ options: opt, specs, summary, samples, proxy: stats }, null, 1));
}
const depth = (s: Spec): number => (s.parent ? 1 + depth(specs.find((p) => p.name === s.parent)!) : 0);

setTimeout(() => { console.error('bench timed out'); void shutdown().then(() => process.exit(2)); }, (Number(opt.seconds) + 60) * 1000).unref();
main().then(shutdown, async (e) => { console.error(e); await shutdown(); process.exit(1); });
