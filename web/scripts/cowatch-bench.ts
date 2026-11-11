// Watch-together throughput bench: real Swarms in real browsers, on this machine and optionally another one over SSH.
//
//   node --import tsx scripts/cowatch-bench.ts [options]
//
//   --peers "src@local[up=30] a@local b@remote[nat=symmetric]"   peers: name@machine[link], machine local or remote.
//                           The first has the file; each other joins the mesh in turn, through the source and then
//                           the peers before it shuffled, as the session's bootstrap does (again, backing off, if it
//                           can't).
//   --remote <ssh host>     the other machine: runs its own Google Chrome headless, driven over CDP through SSH;
//                           its pages load this machine's dev server through a reverse tunnel
//   --remote-chrome <path>  Chrome on the remote (default: the macOS install)
//   --backend proxy|kernel  proxy (default): the UDP proxy here shapes links. kernel: each peer is a Chromium in its own
//   --topology <file>       network namespace, shaped by the kernel, driven over CDP: run by scripts/fixture/run.sh
//   --mb 256                film size in MiB
//   --seconds 90            give up after this long
//   --bitrate 8             Mbit/s a simulated player plays at on each viewer (0: no player, fetch only); also the
//                           film's duration the swarms are told. The players start together, as someone with control
//                           presses play once everyone shows the buffer: START_DELAY after every viewer has the meta
//                           and holds JOIN_BUFFER contiguous seconds from the playhead. After that each runs on its
//                           own clock: a stall holds up only that viewer.
//   --meta 2                MiB of meta (the learnsub and details) the source has, besides the film. As the session,
//                           the player reads the video only once it has every meta piece (`piece(META, i)`, extra
//                           critical, as the session asks it); the summary gives that time separately (0: a few
//                           bytes). The meta is part of the start prefix B the bounds are for.
//
// Before the run and in the summary it prints the scenario's conditions (film length, windows, links, upload budget
// against playback demand), with a WARNING where no protocol could meet them, and the start-speed bounds of the design
// note §1 for a start prefix of B = bitrate × JOIN_BUFFER + the meta: per viewer T_star = B / min(dᵢ, U/N) (an even
// fan-out of the source's upload U) and T* = max(B/U, B/d_min, N·B/(U + Σuᵢ)) (the fluid optimum). Assumption: a link
// with no up= or down= cap is unlimited (∞), so its terms drop out; a bound of 0 (nothing capped) gives no ratio. The
// summary gives each viewer's startup, from when it began joining (connection setup included) to when it first held
// that buffer, and that as multiples of T_star and T*; and when they all did, which is when they started playing.
//   --ahead 30              seconds the player reads ahead of where it plays, like a <video> element
//   --vbr "20:2,40:0.5"     a VBR film: its bytes over time follow "seconds:multiplier,..." of the average bitrate,
//                           repeated over the film and scaled to --mb (cowatch-bench-lib vbrMap). The players read and
//                           play by that map. The buffer is what the swarm `covers`
//   --index                 tell each swarm the film's index (`index`, as the session does from the meta): an entry every
//                           2 s of the --vbr map (without --vbr, of the even one). Without it the swarms map time to
//                           bytes at the average bitrate: the baseline of the index (head.ts)
//   --join 0.4 --lead 3     the players join this far into the film (its playhead, told to the swarm, at that share
//                           of it) and read from this many MiB before it, as a <video> starts at the keyframe before
//                           where it joins; the buffer they wait for is from the playhead
//   --net "rtt=80,loss=0.5,up=40,down=200,queue=100"   impair every peer's access link, through scripts/cowatch-proxy (Rust):
//                           rtt ms (peer to peer), loss % per packet, up/down Mbit/s (wire rates: each datagram counts
//                           42 B of headers, as the kernel backend's tbf counts the frame), queue ms before tail drop.
//                           Per peer: "a@local[up=10,rtt=200]". Unset, and no peer has [..]: browsers connect directly.
//                           Per peer only, "nat=symmetric": the swarm takes itself for behind a symmetric NAT, and the
//                           proxy drops every packet between two such peers.
//   --leave a@50%           close a's swarm once it has this much of the film (the source: once the viewers have, on
//                           average). Repeatable.
//   --rejoin a@60s          at this time, close a's swarm and make a new one in the same page (its piece cache stays),
//                           which joins again. Repeatable.
//   --arrive a@60s          a viewer that comes in at this time, on a page that was idle till then. Once the room plays it
//                           comes in as a session's viewer does (the same Follower): it aims a lead past the room and
//                           comes in when the room gets there; the summary gives that as sync. Repeatable.
//   --swing a,b@30s:up=5,rtt=200  at this time, these peers' links change (* every peer; `out`: nothing crosses;
//                           `back`: as given at the start). What their queues hold stays. Repeatable.
//   --seek 40:120           at 40 s the room jumps to 120 s of the film: every viewer aims afresh, as after a control's
//                           seek. Repeatable.
//   --stick a@50s           at this time this viewer's video stops where it is with its data there, as a decoder gone
//                           wrong does, until it is seeked: the follower finds it stuck after 4 s (stall.ts) and has it
//                           come in again, which the summary counts as a restart. Repeatable.
//   --chat b:300            a newcomer's chat sync over room links: once the others' room links are up, they hold 300
//                           chat messages between them (at most CHAT_SHOWN; chatTexts: mixed lengths, every fifth 500 CJK
//                           characters), and then b opens its room links, before the run starts, or as it arrives
//                           (--arrive). The summary and the JSON's `chatSync` give the time from its first room link
//                           opening to its holding all of them, and the app-level frame bytes it received over room links
//                           by then (every record kind, not SCTP, DTLS, UDP or IP overhead)
//   --raw                   instead of the swarm, blast a bare data channel from the source to each viewer: the ceiling.
//                           The summary gives each association's rate over 10–30 s of the run (RAW_WINDOW), the ICE pair
//                           its viewer selected, and those starving (under a fifth of the fastest other's)
//   --pcs 1                 with --raw, peer connections per pair
//   --calibrate             the proxy's capacity: --pairs local page pairs (s1→v1, ...), each a bare data channel kept
//                           full through the proxy, the sender's upload capped at each of --rates in turn (Mbit/s per
//                           pair) for --step seconds after 4 s to settle; --net sets the rest (default rtt=40). Per step:
//                           aggregate rate asked and carried, delivery lateness p50/p99/max, pages' lag, CPU used by the
//                           local Chrome and by the bench; then the highest aggregate carried with lateness p99 < 2 ms
//                           (the safe rate: design note §5 keeps scenarios under half of it). --peers is ignored.
//   --pairs 4  --rates 5,10,20,40  --step 15
//   --trace                 print each neighbour's lanes every second: MiB got from and sent to it on open lanes; per lane
//                           blocks owed, rate, time since it last delivered; blocks asked of it, sending, bytes queued
//   --check                 every 2 s, the source's split of its saturated uplink (design note §1, share.ts): its
//                           upload, each neighbour's target at each start tier, and the start-tier bytes it achieved
//                           sending each over the 2 s, Mbit/s; all of them in the JSON's `checks`
//   --lane-room             the baseline of the holder queue bound (neighbour.ts queue): every holder's critical
//                           and extra critical room by its lanes alone, as before it; the code path is otherwise the
//                           same
//   --shared-browser        every local peer in one browser (the default gives each its own: all its packets otherwise go
//                           through that browser's one network service, as no real peer's do)
//   --frames <file>         write every frame written and received, and every ask, by lane, in wall ms
//   --state                 every second, what each peer waits on, in the JSON's samples: its first missing piece
//                           and who was asked for it, what it owes and is owed by priority, its lanes' queues
//   --no-queue-log          without the start-block log (its wrappers of the swarm's ask and frame)
//   --fixed-timers          the baseline of the holder timeouts (scheduler.ts timeout): no holder is ever measured
//                           (Neighbour sample does nothing), so every hedge and unheard move keeps the fixed timers
//                           (HEDGE_MS, UNHEARD_MS); the code path is otherwise the same. Needs a checkout with the
//                           holder timing and says so otherwise
//   --split                 turn on the split of a saturated uplink by forwarding capacity (share.ts; it ships off:
//                           S6's bench found no start gain, and the review found stall paths for playing viewers)
//   --flags pace,-x         the mechanisms under comparison on (`name`) or off (`-name`): src/lib/cowatch/pace.ts
//                           tuning, set in each page before its swarm is made; unnamed ones keep the code's defaults
//   --hidden src            these pages run as a hidden tab's timers do (Chrome, Firefox, Safari): every setTimeout and
//                           setInterval fires at the next whole second of the page's clock at the earliest, and
//                           document.visibilityState says hidden. Network events (messages, a channel's bufferedamountlow)
//                           come on time, as in a hidden tab. Emulated: headless Chrome reports every page visible
//                           whatever CDP is told. The bench's own page-lag timer is left as it was. Repeatable
//   --lane-stats            every second, each lane's peer connection as getStats has it (its transport's
//                           packets and bytes each way, the data channel's bytes, the selected pair's round trip, the
//                           channel's queue), and per proxy socket the packets it forwarded and dropped each second: in
//                           the JSON's `lanes` (per page, by link) and `sockets` (by port)
//   --json out.json         write the samples and summary
//   --tap-out <dir>         every peer's debugging tap (src/lib/cowatch/tap.ts, docs/cowatch-tap.md) to <dir>/tap.jsonl:
//                           the same messages as a live session's, its simulated player as the video and the room as
//                           the start the bench gave. They reach the bench through the page, not over the shaped links.
//                           Default: <--json without .json>.tap
//   --no-tap                no taps
//   --base <url>            use a running dev server instead of starting one (remote pages need it on --port, which
//                           the reverse tunnel carries: give the same port to both)
//
// Validity (design note §5), per run, in the summary and the JSON's `validity`: the proxy's delivery lateness (each
// packet's delivery time minus the time its delay line scheduled it for: p50/p99/max), each page's event-loop lag (the
// drift of a 50 ms interval: p99/max), the bench's own event-loop delay, and both machines' core count and load average,
// sampled every 5 s (the remote through one SSH process). The run is INVALID, in a loud line, if the proxy's lateness
// p99 > 5 ms, any page's lag p99 > 50 ms, or a machine's 1-minute load > 0.8 × its cores at any sample. With
// --backend kernel there is no proxy and no load average (runs share the machine): the fixture's judge decides, with the
// pages' lag and each peer's cpu pressure.
//
// COWATCH_CHROME=/usr/bin/chromium: the local Chrome's executable (default: Playwright's own, which the VM's image lacks).
//
// Priority: everything the bench starts runs at `nice -n 10`, so other work on either machine doesn't stall it and it
// doesn't stall that work: the bench re-executes itself under `nice -n 10` unless it already runs at niceness 10 or more,
// and its dev server, local Chrome (launched by Playwright as a child) and SSH processes inherit that; the remote Chrome
// is started with `nice -n 10` over SSH.
//
// No Convex: the bootstrap's signalling goes through this script, as in e2e/peer-relay.spec.ts, and is counted per
// peer. As the session does (mesh-network.svelte.ts), each
// swarm is told the film's source with the roster, so it dials the source back itself once it is no neighbour
// (backToSource), and a viewer left with no neighbour joins again after 2 s, doubling to 10 s while that fails; each
// such isolation, and how long until the viewer had a neighbour again, is in the summary (`isolated`).
//
// Room links (room/links.ts), as the session's, beside the swarm, unless --raw: each page opens them with a key of its
// own before the run, in --peers order, their signals through this script behind `convexSignal` (counted per peer as
// `room`), the door list the other peers whose room links are up. One arriving opens them as it arrives, one leaving
// closes them. A root grant signed here lets everyone control playback. Every CONTROL_MS (2 s) while the room plays, one
// peer in turn publishes a `playback` over them, stamped `at`, and every peer notes when it applies it (Date.now(), the
// clock this machine's pages share: a remote page's figures include the two clocks' offset). Per peer, the p95 of applied
// − at is `controlP95` in the JSON's summary (`control`: with how many, delivered and never applied; a peer whose room
// links never opened is still in the room and misses them all). The summary gives each p95 with its n, the worst, and
// the verdict (controlVerdict): FAIL past START_DELAY + CONTROL_MARGIN_MS (500 ms), and on missing data: nothing
// published, or a peer present with nothing delivered. With few samples a p95 is near the run's max: pool runs
// (cowatch-chaos.ts pool).
import { chromium, type Browser, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, getPriority, hostname, loadavg, networkInterfaces } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { registerHooks } from 'node:module';
import { CHAT_SHOWN, JOIN_BUFFER, START_DELAY } from '../convex/cowatchRules';
import { collector } from './cowatch-tap-lib';
import { CHAT_GAP, CHAT_PER_AUTHOR } from '../src/lib/cowatch/room/state';
import { LinkProxy, noStats } from './cowatch-proxy';
import type { Topology } from './fixture-net';
import { net, bounds, chatTexts, CONTROL_MARGIN_MS, controlLatency, controlVerdict, cpuTime, invalid, parseLoadavg, parsePeers, quantiles, ratio, RAW_WINDOW, SAFE_P99_MS, starving, treeCpu, vbrByte, vbrIndex, vbrMap, wireBytes, type ControlPublish, type MachineLoad, type Net, type Quantiles, type Spec } from './cowatch-bench-lib';

/** Niceness every process of the bench runs at (design note §5). */
const NICE = 10;
if (getPriority() < NICE) {
	// Again under nice: its children (Vite, local Chrome, SSH) inherit it. Signals reach the child too (same process group);
	// one sent to this process alone is passed on.
	const child = spawn('nice', ['-n', String(NICE), process.execPath, ...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
	for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { child.kill(sig); });
	await new Promise<never>(() => child.on('exit', (code, sig) => process.exit(code ?? (sig ? 128 : 1))));
}

// The swarm's modules reach the site's catalogues (i18n/index.svelte.ts), which only Vite can load; this script only
// prints the windows they work out, so a stub that gives back the key does.
registerHooks({ resolve: (s, c, next) => /\/i18n\/index\.svelte(\.ts)?$/.test(s) ? { url: 'data:text/javascript,export const t = (key) => key;', shortCircuit: true } : next(s, c) });
const { PIECE } = await import('../src/lib/cowatch/protocol');
const { windows } = await import('../src/lib/cowatch/picker');

const { values: opt } = parseArgs({ options: {
	peers: { type: 'string', default: 'src@local a@local' },
	remote: { type: 'string' },
	'remote-chrome': { type: 'string', default: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
	mb: { type: 'string', default: '256' },
	meta: { type: 'string', default: '2' },
	seconds: { type: 'string', default: '90' },
	bitrate: { type: 'string', default: '8' },
	ahead: { type: 'string', default: '30' },
	join: { type: 'string', default: '0' },
	lead: { type: 'string', default: '0' },
	net: { type: 'string' },
	leave: { type: 'string', multiple: true, default: [] },
	rejoin: { type: 'string', multiple: true, default: [] },
	raw: { type: 'boolean', default: false },
	pcs: { type: 'string', default: '1' },
	json: { type: 'string' },
	trace: { type: 'boolean', default: false },
	check: { type: 'boolean', default: false },
	split: { type: 'boolean', default: false },
	'lane-room': { type: 'boolean', default: false },
	'no-queue-log': { type: 'boolean', default: false },
	arrive: { type: 'string', multiple: true, default: [] },
	swing: { type: 'string', multiple: true, default: [] },
	seek: { type: 'string', multiple: true, default: [] },
	stick: { type: 'string', multiple: true, default: [] },
	'tap-out': { type: 'string' },
	'no-tap': { type: 'boolean', default: false },
	'fixed-timers': { type: 'boolean', default: false },
	'lane-stats': { type: 'boolean', default: false },
	state: { type: 'boolean', default: false },
	frames: { type: 'string' },
	'raw-burst': { type: 'string' },
	'shared-browser': { type: 'boolean', default: false },
	hidden: { type: 'string', multiple: true, default: [] },
	flags: { type: 'string' },
	vbr: { type: 'string' },
	index: { type: 'boolean', default: false },
	chat: { type: 'string' },
	base: { type: 'string' },
	port: { type: 'string', default: '5287' },
	cdp: { type: 'string', default: '9387' },
	backend: { type: 'string', default: 'proxy' },
	topology: { type: 'string' },
	calibrate: { type: 'boolean', default: false },
	pairs: { type: 'string', default: '4' },
	rates: { type: 'string', default: '5,10,20,40' },
	step: { type: 'string', default: '15' }
} });
for (const k of ['mb', 'meta', 'seconds', 'bitrate', 'ahead', 'join', 'lead', 'pcs', 'port', 'cdp', 'pairs', 'step'] as const)
	if (!Number.isFinite(Number(opt[k])) || opt[k] === '') throw new Error(`bad --${k} ${opt[k]}: a number`);
const rates = opt.rates!.split(',').map(Number);
if (opt.calibrate) {
	if (rates.some((r) => !(r > 0))) throw new Error('bad --rates');
	opt.raw = true;
	opt.net ??= 'rtt=40';
	opt.peers = Array.from({ length: Number(opt.pairs) }, (_, k) => `s${k + 1}@local[up=${rates[0]}] v${k + 1}@local`).join(' ');
	opt.mb = '1';
	opt.bitrate = '0';
	opt.seconds = String(rates.length * (Number(opt.step) + 4) + 10);
}

const specs = parsePeers(opt.peers!, opt.net);
if (specs.some((s) => s.machine === 'remote') && !opt.remote) throw new Error('remote peers need --remote <ssh host>');
/** --backend kernel: each peer's Chromium (its CDP address in the topology, by name), shaped by the kernel, not here. */
const kernel = opt.backend === 'kernel';
if (!kernel && opt.backend !== 'proxy') throw new Error(`--backend ${opt.backend}: proxy or kernel`);
if (!kernel && opt.topology) throw new Error('--topology is for --backend kernel');
const topology = kernel ? (() => {
	if (!opt.topology) throw new Error('--backend kernel needs --topology <file> (scripts/fixture/run.sh)');
	if (opt.remote || opt.calibrate) throw new Error('--backend kernel takes no --remote or --calibrate');
	const off = specs.filter((s) => s.machine !== 'local').map((s) => s.name);
	if (off.length) throw new Error(`--backend kernel runs every peer here: ${off.join(', ')} not local`);
	if (opt.port !== '5287' || opt.base) throw new Error('--backend kernel serves on port 5287 (each peer\'s forwarder maps it): no --port or --base');
	const t = JSON.parse(readFileSync(opt.topology, 'utf8')) as Topology;
	const names = (xs: { name: string }[]) => xs.map((x) => x.name).join(' ');
	if (names(t.peers) !== names(specs)) throw new Error(`--topology has peers ${names(t.peers)}, --peers ${names(specs)}: plan them together`);
	return t;
})() : null;
const impaired = !kernel && (!!opt.net || /\[/.test(opt.peers!));
const sourceName = specs[0].name;
const viewers = specs.filter((s) => !s.source);
const spec = (name: string) => specs.find((s) => s.name === name)!;
function events(list: string[], unit: string): Map<string, number> {
	return new Map(list.map((e) => {
		const m = new RegExp(`^(\\w+)@([\\d.]+)${unit}$`).exec(e);
		if (!m || !specs.some((s) => s.name === m[1])) throw new Error(`bad event ${e}`);
		return [m[1], Number(m[2])] as const;
	}));
}
const leaves = events(opt.leave!, '%'), rejoins = events(opt.rejoin!, 's'), arrivals = events(opt.arrive!, 's');
/** Viewers yet to arrive: nobody is told of them or dials them. */
const waiting = new Set(arrivals.keys());
const swings = opt.swing!.map((e) => {
	const m = /^([\w,*]+)@([\d.]+)s:(.+)$/.exec(e);
	if (!m) throw new Error(`bad swing ${e}`);
	const who = m[1] === '*' ? specs.map((s) => s.name) : m[1].split(',');
	if (who.some((n) => !specs.some((s) => s.name === n))) throw new Error(`bad swing ${e}`);
	return { who, at: Number(m[2]), to: m[3], done: false };
}).sort((a, b) => a.at - b.at);
const seeks = opt.seek!.map((e) => { const [at, pos] = e.split(':').map(Number); if (!(at >= 0) || !(pos >= 0)) throw new Error(`bad seek ${e}`); return { at, pos, done: false }; }).sort((a, b) => a.at - b.at);
const sticks = opt.stick!.map((e) => { const m = /^(\w+)@([\d.]+)s$/.exec(e); if (!m || !specs.some((s) => s.name === m[1] && !s.source)) throw new Error(`bad stick ${e}`); return { who: m[1], at: Number(m[2]), done: false }; }).sort((a, b) => a.at - b.at);
if (!impaired && swings.length) throw new Error('--swing needs links: --net or [..] on a peer');
/** --chat: the newcomer, and how many messages the room holds when it opens its room links. */
const chat = opt.chat ? (() => {
	const m = /^(\w+):(\d+)$/.exec(opt.chat), n = Number(m?.[2]), authors = specs.filter((s) => s.name !== m?.[1] && !waiting.has(s.name)).length;
	if (!m || !specs.some((s) => s.name === m[1] && !s.source)) throw new Error(`bad --chat ${opt.chat}: a viewer:messages`);
	if (!(n >= 1 && n <= CHAT_SHOWN && n <= CHAT_PER_AUTHOR * authors)) throw new Error(`--chat: 1 to ${Math.min(CHAT_SHOWN, CHAT_PER_AUTHOR * authors)} messages from ${authors} peers`);
	if (opt.raw || opt.calibrate) throw new Error('--chat needs room links: not with --raw or --calibrate');
	return { peer: m[1], n };
})() : null;
/** Where the room is, once it plays: the film's second at Date.now() `at`. */
let room: { pos: number; at: number } | null = null;
const SIZE = Number(opt.mb) << 20, META_SIZE = Math.round(Number(opt.meta) * 2 ** 20), LEAD = Math.round(Number(opt.lead) * 2 ** 20), PORT = Number(opt.port), CDP = Number(opt.cdp);
const base = opt.base ?? `http://127.0.0.1:${PORT}`;
if (opt.base && specs.some((s) => s.machine === 'remote') && new URL(opt.base).port !== String(PORT))
	throw new Error(`remote pages reach --base through the tunnel on --port: give --port ${new URL(opt.base).port}`);

const children: ChildProcess[] = [];
const cleanup: (() => Promise<unknown> | void)[] = [];
/** Every peer's tap, unless there is nothing to watch (--raw, --calibrate) or nowhere to put it. */
const tapDir = opt['no-tap'] || opt.raw || opt.calibrate ? undefined : opt['tap-out'] ?? opt.json?.replace(/\.json$/, '.tap');
const tapLog = tapDir ? collector(tapDir) : null;
if (tapLog) cleanup.push(() => tapLog.end());
/** The viewers holding the start buffer, and when everyone starts (Date.now()). */
const readied = new Set<string>();
let goAt: number | null = null;
/** Someone with control presses play once everyone still here shows the buffer. */
async function startTogether() {
	const here = viewers.filter((s) => !gone.has(s.name) && !waiting.has(s.name));
	if (goAt !== null || !here.length || !here.every((s) => readied.has(s.name))) return;
	goAt = Date.now() + START_DELAY;
	tapLog?.write(0, 'room', Date.now(), { paused: false, at: goAt, ready: [...readied] });
	const at = goAt;
	room = { pos: Number(opt.join) * DURATION, at };
	await Promise.all(here.map((s) => pages.get(s.name)!.evaluate((t) => { (window as unknown as Bench).player!.goAt = t; }, at).catch(() => {})));
}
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

/** The link proxy (cowatch-proxy.ts), and its counts as of the last look. */
let links: LinkProxy | null = null, stats = noStats;
/** --lane-stats: per proxy socket (by its port, which a peer has as the other end's candidate), whose packets it takes
 * (`from`, going to `to`), and per second of the bench how many it forwarded and dropped. */
const sockets = new Map<number, { from: string; to: string; fwd: number[]; drop: number[]; was: [number, number] }>();
/** Its counts now, and each socket's second so far. */
async function lookAtProxy() {
	if (!links) return;
	stats = await links.stats();
	if (!opt['lane-stats']) return;
	const k = Math.floor(benchT());
	for (const [port, from, to, fwd, drop] of stats.sockets) {
		let c = sockets.get(port);
		if (!c) sockets.set(port, c = { from, to, fwd: [], drop: [], was: [0, 0] });
		for (const [xs, now, i] of [[c.fwd, fwd, 0], [c.drop, drop, 1]] as const) {
			while (xs.length <= k) xs.push(0);
			xs[k] += now - c.was[i];
			c.was[i] = now;
		}
	}
}
const ipv4 = (f: (name: string, address: string) => boolean) => Object.entries(networkInterfaces())
	.flatMap(([name, list]) => (list ?? []).filter((a) => a.family === 'IPv4' && !a.internal && f(name, a.address)).map((a) => a.address))[0];
// Peers here reach the proxy on the LAN address; the remote one over Tailscale (macOS blocks this process's LAN sends).
const proxyFor = { local: ipv4(() => true), remote: ipv4((_, a) => a.startsWith('100.')) ?? ipv4(() => true) };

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
	const port = await links!.proxied(owner, viewer, parts[4], Number(parts[5]));
	parts[4] = proxyFor[spec(viewer).machine];
	parts[5] = String(port);
	return parts.join(' ');
}
/** In each page when impaired: every peer connection learns the other end's candidates only through the proxy, whether
 * they came by the bench's signalling or over another data channel (a further lane's, over its neighbour's first). */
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
		// A description that carries its candidates (a link signalled whole, as a room link's bootstrap is: transport.ts)
		// gives them to the proxy too: dropped, as they once were, such a link never found a path.
		async setRemoteDescription(d) {
			if (!d || !d.sdp) return super.setRemoteDescription(d);
			const inside = [];
			let section = -1;
			const sdp = d.sdp.split('\\r\\n').filter((l) => {
				if (l.startsWith('m=')) section++;
				if (l.startsWith('a=end-of-candidates')) return false; // the page says so after them (Link.description)
				if (!l.startsWith('a=candidate:')) return true;
				inside.push({ candidate: l.slice(2), sdpMid: null, sdpMLineIndex: Math.max(0, section) });
				return false;
			}).join('\\r\\n');
			await super.setRemoteDescription({ type: d.type, sdp });
			for (const c of inside) await this.addIceCandidate(c).catch(() => {});
		}
	};
})()`;

/** In each page: the drift of a 50 ms interval, ms, from when the run starts (benchLag is emptied then). */
const LAG = `(() => {
	window.rawTimes = []; window.rawWrites = [];
	window.benchOpt = ${JSON.stringify(process.env.BENCH_OPT || '')};
	window.benchLag = [];
	let last = performance.now();
	setInterval(() => { const now = performance.now(); window.benchLag.push(Math.max(0, now - last - 50)); last = now; }, 50);
})()`;

/** --hidden: the page's timers as a hidden tab's, at most one wake a second, aligned to whole seconds; and it says it is
 * hidden. */
const HIDDEN = `(() => {
	const T = window.setTimeout.bind(window), C = window.clearTimeout.bind(window), CI = window.clearInterval.bind(window);
	const due = (ms) => { const now = performance.now(); return Math.ceil((now + Math.max(0, Number(ms) || 0)) / 1000) * 1000 - now; };
	window.setTimeout = (f, ms, ...a) => T(f, due(ms), ...a);
	const ours = new Map();
	let k = 1 << 30;
	window.setInterval = (f, ms, ...a) => {
		const id = ++k, run = () => ours.set(id, T(() => { run(); f(...a); }, due(ms)));
		run();
		return id;
	};
	window.clearInterval = (id) => { if (ours.has(id)) { C(ours.get(id)); ours.delete(id); } else CI(id); };
	Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' });
	Object.defineProperty(document, 'hidden', { get: () => true });
})()`;

// ---- Load on both machines ----

/** Each machine's cores and 1-minute load, every 5 s from the bench's start; the remote's through one SSH process. */
const load: Record<string, MachineLoad & { host: string }> = {};
const benchStart = performance.now(), benchT = () => +((performance.now() - benchStart) / 1000).toFixed(1);
function watchLoad() {
	const local = load.local = { host: hostname().split('.')[0], cores: cpus().length, samples: [] as MachineLoad['samples'] };
	const take = () => void local.samples.push({ t: benchT(), load1: loadavg()[0] });
	take();
	const timer = setInterval(take, 5000);
	cleanup.push(() => clearInterval(timer));
	if (!specs.some((s) => s.machine === 'remote')) return;
	const remote = load.remote = { host: opt.remote!, cores: 0, samples: [] as MachineLoad['samples'] };
	const ssh = spawn('ssh', ['-o', 'ControlPath=none', '-o', 'BatchMode=yes', opt.remote!, 'sysctl -n hw.ncpu; while :; do sysctl -n vm.loadavg; sleep 5; done'],
		{ stdio: ['ignore', 'pipe', 'inherit'] });
	children.push(ssh);
	createInterface({ input: ssh.stdout! }).on('line', (line) => {
		if (!remote.cores) { remote.cores = Number(line) || 0; return; }
		const l = parseLoadavg(line);
		if (l) remote.samples.push({ t: benchT(), load1: l[0] });
	});
}

// ---- Browsers ----

/** The browsers: on this machine, the remote, and (kernel) each peer's own, by name. */
async function start(): Promise<Record<'local' | 'remote', Browser | null> & { own: Map<string, Browser> }> {
	if (!opt.base) {
		// Kernel: the peers' forwarders reach the dev server over the control network.
		const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'dev', '--host', kernel ? '0.0.0.0' : '127.0.0.1', '--port', String(PORT), '--strictPort'],
			{ stdio: ['ignore', 'ignore', 'inherit'] });
		children.push(vite);
		vite.on('exit', (code) => { if (!stopping) { console.error(`dev server exited (${code}): is port ${PORT} taken? Try --port`); process.exit(1); } });
	}
	await until('dev server', 60_000, async () => { const r = await fetch(`${base}/robots.txt`); if (!r.ok) throw new Error(String(r.status)); });
	const args = ['--disable-features=WebRtcHideLocalIpsWithMdns'];
	// As Playwright launches it: pages in the background keep their timers (a swarm's ticks) at full rate.
	const UNTHROTTLED = '--disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding';
	const own = new Map<string, Browser>();
	for (const p of topology?.peers ?? []) {
		const b = await until(`${p.name}'s Chromium at ${p.cdp} (${p.container})`, 30_000, () => chromium.connectOverCDP(`http://${p.cdp}`));
		own.set(p.name, b);
		cleanup.push(() => b.close());
	}
	const exe = process.env.COWATCH_CHROME;
	// --shared-browser: every peer in one browser, whose one network service then carries all their packets.
	const launch = () => chromium.launch({ args, ...(exe ? { executablePath: exe } : {}) });
	if (!kernel && !opt['shared-browser']) for (const s of specs) if (s.machine === 'local') {
		const b = await launch();
		own.set(s.name, b);
		cleanup.push(() => b.close());
	}
	const local = !kernel && opt['shared-browser'] && specs.some((s) => s.machine === 'local') ? await launch() : null;
	if (local) cleanup.push(() => local.close());
	let remote: Browser | null = null;
	if (specs.some((s) => s.machine === 'remote')) {
		const chrome = opt['remote-chrome']!.replace(/'/g, `'\\''`);
		const ssh = spawn('ssh', ['-o', 'ControlPath=none', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
			'-L', `${CDP}:127.0.0.1:${CDP}`, '-R', `${PORT}:127.0.0.1:${PORT}`, opt.remote!,
			`dir=$(mktemp -d); nice -n ${NICE} '${chrome}' --headless=new --remote-debugging-port=${CDP} --user-data-dir="$dir" --no-first-run ` +
			`--no-default-browser-check ${args.join(' ')} ${UNTHROTTLED} about:blank >/dev/null 2>&1 & pid=$!; cat >/dev/null; kill $pid; sleep 1; rm -rf "$dir"`],
			{ stdio: ['pipe', 'inherit', 'inherit'] });
		children.push(ssh);
		cleanup.push(() => { ssh.stdin!.end(); return sleep(1500); });
		remote = await until('remote chrome', 30_000, () => chromium.connectOverCDP(`http://127.0.0.1:${CDP}`));
	}
	return { local, remote, own };
}

/** `meta`: seconds from `t0` until it had every meta piece (-1 before). */
/** `playable`: it has a little to play where it aims, so the session would no longer call it joining. `ready`: it holds the
 * start buffer. `goAt`: when everyone starts (Date.now()). */
type Player = { pos: number; play: number; time: number; t0Pos: number; playable: boolean; ready: boolean; goAt: number | null; started: boolean; startup: number; meta: number; stalls: number; stalled: number; stalling: boolean; t0: number; gone: boolean; joining: boolean; syncS: number | null; syncs: number[]; lag: number;
	/** While the room played, from when it first played: seconds in each place, the film it skipped and how often (cowatch-bench-lib.ts Watch). */
	watching: number; catching: number; seeking: number; skipped: number; catchUps: number; restarts: number;
	/** Film it is skipping in a catch-up it is still in: the room's position less where its video stopped. */
	skipping: number };
// What the bench uses of the page's Swarm (src/lib/cowatch/swarm.ts), which it loads from the dev server: importing its
// types here would typecheck the app's modules under this script's config.
type BenchLink = { closed: boolean; asks: unknown[]; sending: string | null; dc: RTCDataChannel | null; bytesIn: number; bytesOut: number };
type BenchLane = { link: BenchLink; owed: Map<string, { at: number; p: number }>; last: number; rate: number; stuck: boolean };
type Diagnostic = { link: string; role: string; stage: string; elapsedMs: number; failure?: { stage: string; code: string } };
// The swarm (this checkout's), with what the bench reads of it.
type Swarm = { diagnostics: Map<string, Diagnostic>; downloaded: number; uploaded: number; duplicated: number; ready: Promise<void>;
	welcome: { sizes: [number, number] } | null; progress(): number; read(r: number, start: number, end: number, first: boolean, given?: AbortSignal): Promise<Uint8Array>;
	piece(r: number, i: number, extraCritical?: boolean): Promise<Uint8Array>;
	onSignal(from: string, s: unknown): Promise<void>; close(): void;
	forceNat?: string; neighbours?: ReadonlyMap<string, { lanes: BenchLane[] }>; dupBy?: Record<string, number>; stalls?: { lanes: number; neighbours: number }; lost?: Record<string, unknown>[]; waits?: { moves: number; hedges: number; quiet?: number }; startFrom?: Record<string, number>;
	askedBy?: Record<string, number>;
	split?: { off: boolean; saturated: boolean; U: number; targets: Record<number, Record<string, number>>; sent: Record<string, number>; inputs?: { id: string; capacity: number; min?: boolean; rx: number | null }[] };
	join?(candidates: string[]): Promise<boolean>; roster?(peers: { id: string; lag: number }[], source?: string | null): void;
	complete?(): boolean; onisolated?: () => void; onchange?: () => void;
	duration?(seconds: number): void; playhead?(seconds: number, buffering: boolean, starved?: boolean): void; shares?(): Map<string, number>;
	index?(index: [number, number][] | null): void; covers?(from: number, span: number): boolean; holdsCues?(): boolean;
	telemetry?(measure?: boolean): unknown; pieceAt?(from: number): unknown; ondiagnostic?: (d: Diagnostic, remote: string) => void;
	self?: { me: string; member(id: string): boolean; about(): { mapping: 'unknown' } } | null };
type Source = { meta: Uint8Array; file: File } | null;
// The app's Follower (src/lib/cowatch/follower.ts), loaded from the dev server as the Swarm is: what the simulated player uses of it.
type FollowerClass = new (host: Record<string, unknown>) => { joining: boolean; bind(video: unknown): () => void; reconcile(): void; lag(): number };
type SwarmClass = new (film: string, me: string, signal: (to: string, s: unknown) => Promise<unknown>, source: Source, ice: () => Promise<RTCConfiguration>) => Swarm;
/** `carry`: what the page's earlier swarms counted, before a rejoin. `make`: a new swarm, the old one closed. */
/** Video blocks asked while buffering to start: asks [ms, holder, piece, block, priority, why]; per `piece:block` each
 * holder's first frame (ms), and when it was whole. */
type QueueLog = { bound?: string; asks: [number, string, number, number, number, string][]; first: Record<string, Record<string, number>>; done: Record<string, number> };
/** A viewer left with no neighbour: when (the page's clock), and when it had one again. */
type Isolation = { at: number; back: number | null };
/** --lane-stats: per link, its peer, its lane's place then, and every second [page ms, channel queue B, the transport's
 * packets sent, received, bytes sent, received, the pair's rtt s, the channel's bytes sent, received, the remote
 * candidate's port]. */
type LaneStats = Record<string, { peer: string; lane: number; rows: (number | null)[][] }>;
type BenchTap = { emit(kind: string, data: unknown): void };
type Bench = Window & { swarm: Swarm; player?: Player; playerSeek?: (r: { pos: number; at: number }) => void; playerStick?: () => void; tap?: BenchTap; tapSocket?: { onmessage: ((e: { data: string }) => void) | null }; benchTap: (text: string) => Promise<void>; benchReady: () => Promise<void>; videoBuffered?: () => number; queueLog?: QueueLog; raw: Raw; isolations: Isolation[]; laneStats?: LaneStats; benchIsolated: () => Promise<void>; carry: { in: number; out: number; dup: number; lanes: number; drops: number };
	make: () => Promise<void>; signal: (to: string, s: unknown) => Promise<void>; rawSignal: (to: string, s: unknown) => Promise<void>;
	room?: BenchRoom; roomSignal: (to: string, r: WireRec) => Promise<boolean>; roomDoor: () => Promise<string[]> };
/** A record as it crosses the bench: its signature as numbers. */
type WireRec = { author: string; seq: number; at: number; body: unknown; sig: number[] };
/** A page's room links (room/links.ts) and what the bench reads of them. `controls`: when (Date.now()) it first applied
 * the playback stamped `at`, by `at`. `sync` (--chat): when its first room link opened and when it held `want` chat
 * messages (page ms), and the bytes of the frames it received over room links until then. */
type BenchRoom = { key: string; controls: Record<string, number>; sync: { want: number; t0: number | null; done: number | null; bytes: number } | null;
	links: { neighbours: ReadonlySet<string>; bootstrap(peers: string[]): Promise<boolean>; onConvexSignal(from: string, r: unknown): void; close(): void };
	control(k: number): Promise<number>; say(texts: [string, number][]): Promise<void>; chat(): number };
/** --raw: the page's connections by id (`${viewer}-${k}`), bytes it got and sent in all and per connection. */
type Raw = { pcs: Map<string, RTCPeerConnection>; got: number; sent: number; perPc: Record<string, { got: number; sent: number }>; onSignal: (from: string, s: RawSignal) => Promise<void>;
	blast: (to: string, n: number, seconds: number) => Promise<void> };
type RawSignal = { id: string; k: 'offer' | 'answer' | 'ice'; sdp?: string; candidates?: (RTCIceCandidateInit | null)[] };

const pages = new Map<string, Page>();
/** Peers whose swarm has closed for good (--leave). */
const gone = new Set<string>();
/** Signals through the bench's stand-in for Convex: sent by each peer, and per link (who dialled it, and how many). */
const convex = new Map(specs.map((s) => [s.name, { sent: 0, dials: 0, onDials: 0, joins: 0, room: 0 }]));
const convexLinks = new Map<string, { dialler: string; to: string; signals: number }>();
function counted(from: string, to: string, s: unknown) {
	const id = (s as { link?: string }).link ?? '?';
	convex.get(from)!.sent++;
	let l = convexLinks.get(id);
	if (!l) { convexLinks.set(id, l = { dialler: from, to, signals: 0 }); convex.get(from)!.dials++; }
	l.signals++;
	convex.get(l.dialler)!.onDials++;
}

// ---- Room links ----

/** The room's token, its root key (Convex's, in a session) and the grant it signs once here: everyone may control playback. */
const ROOM_TOKEN = 'bench', CONTROL_MS = 2000;
const { newKeys, roomHash, sign } = await import('../src/lib/cowatch/room/wire');
const root = await newKeys();
const rootGrant: WireRec = await (async () => {
	const r = await sign(await roomHash(ROOM_TOKEN), root.pair.privateKey, { author: root.key, seq: 1, at: Date.now(), body: { kind: 'grant', subject: null, on: true } });
	return { ...r, sig: [...r.sig] };
})();
/** Each peer's room key, both ways; the peers whose room links are up (their bootstrap done), and those that have tried
 * (up or not: one that failed is still in the room, and misses every playback), by name. */
const roomKeys = new Map<string, string>(), roomNames = new Map<string, string>(), roomIn = new Set<string>(), roomTried = new Set<string>();
/** Through this script, as through Convex: false if the peer has no room links yet. */
async function roomSignal(from: string, to: string, r: WireRec): Promise<boolean> {
	const name = roomNames.get(to), page = name && !gone.has(name) ? pages.get(name) : undefined;
	if (!page) return false;
	convex.get(from)!.room++;
	return page.evaluate(({ from, r }) => {
		const room = (window as unknown as Bench).room;
		room?.links.onConvexSignal(from, { ...r, sig: Uint8Array.from(r.sig) });
		return !!room;
	}, { from: roomKeys.get(from)!, r }).catch(() => false);
}
/** The door list: the others whose room links are up, by key, as a door's holders come first. */
const door = (name: string) => [...roomIn].filter((n) => n !== name && !gone.has(n)).map((n) => roomKeys.get(n)!).sort();
/** Makes a page's room links and bootstraps them through the door list; `want` (--chat): it notes when it holds that
 * many chat messages. False if no room link opened. */
async function openRoom(s: Spec, want = 0): Promise<boolean> {
	const page = pages.get(s.name)!;
	const key = await page.evaluate(async ({ grant, rootKey, token, want, name }) => {
		const w = window as unknown as Bench;
		const load = (path: string) => import(/* @vite-ignore */ path) as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
		const [{ RoomLinks, ROOM_CHANNEL }, { RoomState }, { newKeys, roomHash }, { nextSeq }, { Link }] = await Promise.all(
			['/src/lib/cowatch/room/links.ts', '/src/lib/cowatch/room/state.ts', '/src/lib/cowatch/room/wire.ts', '/src/lib/cowatch/room/store.ts', '/src/lib/cowatch/transport.ts'].map(load));
		const { pair, key } = await newKeys(), room = await roomHash(token), now = () => Date.now();
		const state = new RoomState({ root: rootKey, me: key, now });
		const r: BenchRoom = { key, controls: {}, sync: want ? { want, t0: null, done: null, bytes: 0 } : null } as BenchRoom;
		const links = r.links = new RoomLinks({ me: key, room, state, signer: pair.privateKey, now, next: nextSeq,
			make: async (remote: string, id: string, role: string, send: unknown, relay: boolean) => new Link(remote, id, new RTCPeerConnection({ iceServers: [] }), role, send, () => {}, relay, ROOM_CHANNEL),
			convexSignal: (to: string, x: { sig: Uint8Array }) => w.roomSignal(to, { ...x, sig: [...x.sig] } as WireRec),
			door: () => w.roomDoor(),
			changed: () => {
				const at = state.view().ctrlTs;
				if (at && !(at in r.controls)) r.controls[at] = Date.now();
				if (r.sync && r.sync.done === null && state.chat().length >= r.sync.want) r.sync.done = performance.now();
			},
			filmSignal: () => {}, // the swarms' signals go through the bench
			status: () => ({ kind: 'status', lag: 0, joining: false, unreachable: false, relay: false, leaving: false })
		});
		if (r.sync) {
			// Its first room link opening, and every frame its room links get until it holds the chat.
			const inner = links as unknown as { opened(p: unknown): void; frame(p: unknown, b: ArrayBuffer): void }, { opened, frame } = inner;
			inner.opened = function (p) { r.sync!.t0 ??= performance.now(); return opened.call(this, p); };
			inner.frame = function (p, b) { if (r.sync!.done === null) r.sync!.bytes += b.byteLength; return frame.call(this, p, b); };
		}
		r.control = async (k) => {
			const at = Math.max(Date.now(), state.view().ctrlTs + 1);
			await links.publish({ kind: 'playback', paused: k % 2 === 0, pos: k, rate: 1, seek: false, start: at }, at);
			return at;
		};
		r.say = async (texts) => { for (const [text, at] of texts) await links.publish({ kind: 'chat', text }, at); };
		r.chat = () => state.chat().length;
		links.restore([{ ...grant, sig: Uint8Array.from(grant.sig) }]);
		void links.publish({ kind: 'look', name, hue: 0, angle: 0 }).catch(() => {});
		w.room = r;
		return key;
	}, { grant: rootGrant, rootKey: root.key, token: ROOM_TOKEN, want, name: s.name });
	roomKeys.set(s.name, key);
	roomNames.set(key, s.name);
	const list = door(s.name);
	const ok = !list.length || await page.evaluate((d) => (window as unknown as Bench).room!.links.bootstrap(d), list);
	if (ok) roomIn.add(s.name);
	else console.log(`        ${s.name}: no room link opened`);
	roomTried.add(s.name);
	return ok;
}
/** --chat: the room's peers write its messages between them, each CHAT_GAP and more apart by their `at`s, all in the past. */
async function writeChat(n: number) {
	const authors = [...roomIn], texts = chatTexts(n, 1), t0 = Date.now() - n * (CHAT_GAP + 100);
	await Promise.all(authors.map((name, k) => pages.get(name)!.evaluate((list) => (window as unknown as Bench).room!.say(list),
		texts.flatMap((text, i) => (i % authors.length === k ? [[text, t0 + i * (CHAT_GAP + 100)] as [string, number]] : [])))));
	await until(`the room holding ${n} messages`, 60_000, async () => {
		const held = await Promise.all(authors.map((name) => pages.get(name)!.evaluate(() => (window as unknown as Bench).room!.chat())));
		if (held.some((h) => h < n)) throw new Error(`held ${held.join(', ')}`);
	});
	return new TextEncoder().encode(texts.join('')).length;
}
/** --chat: the newcomer's sync, once it has it (or now, if not yet: done null). */
async function chatSync(name: string, textBytes: number) {
	const x = await pages.get(name)!.evaluate(() => (window as unknown as Bench).room?.sync ?? null).catch(() => null);
	return { peer: name, messages: chat!.n, textBytes, ms: x?.t0 != null && x.done !== null ? Math.round(x.done - x.t0) : null, bytes: x?.bytes ?? null };
}
const syncLine = (x: Awaited<ReturnType<typeof chatSync>>) => `chat sync: ${x.peer} held ${x.messages} messages (${(x.textBytes / 1024).toFixed(0)} KiB of text) ` +
	(x.ms === null ? 'never' : `${(x.ms / 1000).toFixed(2)} s after its first room link opened; ${((x.bytes ?? 0) / 1024).toFixed(0)} KiB of app-level frames ` +
		'received over room links by then (every record kind; no SCTP, DTLS, UDP or IP overhead)');
/** Every CONTROL_MS while the room plays, a peer in turn publishes a playback over its room links. */
const published: ControlPublish[] = [];
/** The peers whose path a --swing has cut (`out`), until it changes it again. */
const cut = new Set<string>();
let controlling = true;
async function controlLoop() {
	for (let k = 0; controlling && !stopping; ) {
		await sleep(CONTROL_MS);
		if (goAt === null || Date.now() < goAt || !controlling) continue;
		const to = specs.filter((s) => roomTried.has(s.name) && !gone.has(s.name)).map((s) => s.name), up = to.filter((n) => roomIn.has(n)), by = up[k++ % up.length];
		if (!by) continue;
		// Those whose path is cut now (--swing out) neither hear this nor, publishing, are heard.
		const dark = to.filter((n) => cut.has(n));
		void pages.get(by)!.evaluate((k) => (window as unknown as Bench).room!.control(k), k).then((at) => { published.push({ by, at, to, ...(dark.length && { dark }) }); }, () => {});
	}
}
/** Ends the publishing, gives the last one time to arrive: each peer's latency, and what it applied when. */
async function controlResults() {
	controlling = false;
	const last = published.reduce((t, p) => Math.max(t, p.at), 0);
	await sleep(Math.max(0, last + 3000 - Date.now()));
	const applied = Object.fromEntries(await Promise.all([...roomKeys.keys()].map(async (name) =>
		[name, await pages.get(name)!.evaluate(() => (window as unknown as Bench).room?.controls ?? {}).catch(() => ({}))] as const)));
	return { latency: controlLatency(published, applied), applied };
}

async function peer(spec: Spec, browser: Browser): Promise<Page> {
	const context = await browser.newContext();
	await context.addInitScript('globalThis.__name = (f) => f'); // tsx names the functions this script hands the page
	await context.addInitScript(LAG);
	if (opt.hidden!.includes(spec.name)) await context.addInitScript(HIDDEN); // after LAG: its interval stays as it was
	const page = await context.newPage();
	pages.set(spec.name, page);
	page.on('pageerror', (e) => console.error(`[${spec.name}] ${e.message}`));
	const route = (fn: string) => async (_: unknown, to: string, s: unknown) => {
		const target = pages.get(to);
		if (fn === 'swarm') counted(spec.name, to, s);
		if (!target || gone.has(to)) return;
		await target.evaluate(({ fn, from, s }) => { void (window as unknown as Record<string, { onSignal(f: string, s: unknown): Promise<void> }>)[fn].onSignal(from, s); },
			{ fn, from: spec.name, s }).catch(() => {});
	};
	if (impaired) {
		await page.exposeBinding('benchMine', (_: unknown, candidate: string) => { owners.set(endpoint(candidate), spec.name); });
		await page.exposeBinding('benchProxy', (_: unknown, candidate: string) => proxy(spec.name, candidate));
		await context.addInitScript(IMPAIR);
	}
	await page.exposeBinding('signal', route('swarm'));
	await page.exposeBinding('benchReady', () => { readied.add(spec.name); void startTogether(); });
	if (tapLog) {
		const client = tapLog.add((text) => void page.evaluate((t) => (window as unknown as Bench).tapSocket?.onmessage?.({ data: t }), text).catch(() => {}), { peer: spec.name });
		await page.exposeBinding('benchTap', (_: unknown, text: string) => client.message(text));
	}
	await page.exposeBinding('benchIsolated', () => isolated(spec));
	await page.exposeBinding('rawSignal', route('raw'));
	await page.exposeBinding('roomSignal', (_: unknown, to: string, r: WireRec) => roomSignal(spec.name, to, r));
	await page.exposeBinding('roomDoor', () => door(spec.name));
	await page.goto(`${base}/robots.txt`);
	await page.evaluate(async ({ me, source, size, metaSize, raw, nat, split, laneRoom, queueLog, frames, burst, fixedTimers, laneStats, flags, tap, duration }) => {
		const w = window as unknown as Bench;
		const swarmPath = '/src/lib/cowatch/swarm.ts';
		const { Swarm } = await import(/* @vite-ignore */ swarmPath) as { Swarm: SwarmClass };
		if (laneRoom) {
			// The same module the swarm imports: every holder's critical and extra critical room by its lanes alone.
			const path = '/src/lib/cowatch/neighbour.ts';
			const { Neighbour } = await import(/* @vite-ignore */ path) as { Neighbour: { prototype: Record<string, unknown> } };
			if (typeof Neighbour.prototype.queue !== 'function') throw new Error('--lane-room: no queue bound in this checkout');
			Neighbour.prototype.queue = Object.assign(() => Infinity, { lanes: true });
		}
		if (fixedTimers) {
			// The same module the swarm imports: no holder's timing is ever learned, so the fixed timers hold throughout.
			const path = '/src/lib/cowatch/neighbour.ts';
			const { Neighbour } = await import(/* @vite-ignore */ path) as { Neighbour: { prototype: Record<string, unknown> } };
			if (typeof Neighbour.prototype.sample !== 'function') throw new Error('--fixed-timers: no holder timing in this checkout');
			Neighbour.prototype.sample = Object.assign(() => {}, { fixed: true });
		}
		if (flags) {
			// The same module the swarm imports: its tuning, before any swarm is made.
			const path = '/src/lib/cowatch/pace.ts';
			const { tuning } = await import(/* @vite-ignore */ path) as { tuning?: Record<string, boolean> };
			if (!tuning) throw new Error('--flags: no tuning in this checkout');
			for (const f of flags.split(',').filter(Boolean)) {
				const name = f.replace(/^-/, '');
				if (!(name in tuning)) throw new Error(`--flags: no ${name} in tuning (${Object.keys(tuning).join(', ')})`);
				tuning[name] = !f.startsWith('-');
			}
		}
		const ice = async () => ({ iceServers: [] });
		let file: File | null = null;
		if (source) {
			const bytes = new Uint8Array(size);
			for (let i = 0; i < size; i++) bytes[i] = i % 251;
			file = new File([bytes], 'bench.mp4', { type: 'video/mp4' });
		}
		w.carry = { in: 0, out: 0, dup: 0, lanes: 0, drops: 0 };
		w.isolations = [];
		if (laneStats) {
			// Each lane's peer connection every second (--lane-stats), from this end, whichever swarm the page has now.
			const stats: LaneStats = w.laneStats = {};
			setInterval(() => {
				for (const [peer, n] of w.swarm.neighbours ?? []) {
					// Its pacer (pace.ts), if it has one: [page ms, rate B/ms (-1: none), bw B/ms, rtt ms, starting].
					const p = (n as unknown as { pacer?: { rate(): number; bw: number; rtt: number; starting: boolean } }).pacer;
					if (p) (stats[`pacer:${peer}`] ??= { peer, lane: -1, rows: [] }).rows.push([Math.round(performance.now()), Number.isFinite(p.rate()) ? Math.round(p.rate()) : -1,
						+p.bw.toFixed(1), Number.isFinite(p.rtt) ? Math.round(p.rtt) : -1, p.starting ? 1 : 0]);
				}
				for (const [peer, n] of w.swarm.neighbours ?? []) n.lanes.forEach((l, lane) => {
					const link = l.link as BenchLink & { id: string; pc: RTCPeerConnection };
					if (link.closed) return;
					void link.pc.getStats().then((r) => {
						let tr: Record<string, number> | undefined, dc: Record<string, number> | undefined;
						r.forEach((x) => { if (x.type === 'transport') tr = x; else if (x.type === 'data-channel') dc = x; });
						const pair = tr && r.get(tr.selectedCandidatePairId as unknown as string), remote = pair && r.get(pair.remoteCandidateId);
						(stats[link.id] ??= { peer, lane, rows: [] }).rows.push([Math.round(performance.now()), link.dc?.bufferedAmount ?? null,
							tr?.packetsSent ?? null, tr?.packetsReceived ?? null, tr?.bytesSent ?? null, tr?.bytesReceived ?? null,
							pair?.currentRoundTripTime ?? null, dc?.bytesSent ?? null, dc?.bytesReceived ?? null, remote?.port ?? null]);
					}).catch(() => {});
				});
			}, 1000);
		}
		w.make = async () => {
			const prev = w.swarm;
			if (prev) {
				w.carry = { in: w.carry.in + prev.downloaded, out: w.carry.out + prev.uploaded, dup: w.carry.dup + prev.duplicated,
					lanes: w.carry.lanes + (prev.stalls?.lanes ?? 0), drops: w.carry.drops + (prev.stalls?.neighbours ?? 0) };
				prev.close();
			}
			const meta = metaSize > 0 ? new Uint8Array(metaSize).map((_, i) => i % 241) : new TextEncoder().encode('{"bench":true}');
			const signal = (to: string, s: unknown) => w.signal(to, s), source = file && { meta, file };
			w.swarm = new Swarm('bench', me, signal, source, ice);
			if (nat) w.swarm.forceNat = nat;
			// As the networks do (network.ts cardSelf), so the peers' cards go round as in a session.
			if ('self' in w.swarm) w.swarm.self = { me, member: () => true, about: () => ({ mapping: 'unknown' }) };
			w.swarm.ondiagnostic = (d, remote) => w.tap?.emit('diagnostic', { peer: remote, ...d });
			// As the session's mesh network: a viewer left with no neighbour joins again (isolated, below).
			const sw = w.swarm;
			sw.onisolated = () => { w.isolations.push({ at: performance.now(), back: null }); void w.benchIsolated(); };
			sw.onchange = () => { const x = w.isolations.at(-1); if (x && x.back === null && sw.neighbours?.size) x.back = performance.now(); };
			if (split && w.swarm.split) w.swarm.split.off = false;
			if (frames) {
				// --frames: every frame written and received, ask made and ask received, by lane, in wall ms.
				const T = () => performance.timeOrigin + performance.now();
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				const sw = w.swarm as any, log: { ask: unknown[][]; req: unknown[][]; out: unknown[][]; in: unknown[][] } = (w as any).traceLog = { ask: [], req: [], out: [], in: [] };
				const ask = sw.ask, frame = sw.frame, connect = sw.connect;
				sw.ask = function (...a: any[]) { // eslint-disable-line @typescript-eslint/no-explicit-any
					const r = ask.apply(this, a), [n, p, b, priority, , why] = a, l = p.asked[b].at(-1)?.lane?.link?.id ?? null;
					log.ask.push([T(), n.id, l, p.r, p.i, b, priority, why ?? 'ask']);
					return r;
				};
				sw.frame = function (n: { id: string }, lane: { link: { id: string } }, b: ArrayBuffer) {
					const v = new DataView(b);
					log.in.push([T(), n.id, lane.link.id, v.getUint32(0), v.getUint32(4), v.getUint32(8), b.byteLength]);
					return frame.call(this, n, lane, b);
				};
				const seen = new Set<unknown>();
				sw.connect = async function (...a: unknown[]) {
					const link = await connect.apply(this, a);
					if (!seen.has(link)) {
						seen.add(link);
						const send = link.sendFrame;
						link.sendFrame = function (r: number, i: number, off: number, part: Uint8Array) {
							log.out.push([T(), link.remote, link.id, r, i, off, part.length, link.dc?.bufferedAmount ?? 0]);
							return send.call(this, r, i, off, part);
						};
						(w as any).traceLinks = (w as any).traceLinks ?? []; (w as any).traceLinks.push(link); // eslint-disable-line @typescript-eslint/no-explicit-any
					}
					return link;
				};
			}
			if (queueLog) {
				// Each video block asked while buffering to start: every ask of it (when, of whom, why), each holder's first
				// frame of it, and when it was whole (queueLog).
				type Inner = { buffering: boolean; pending: Map<string, { missing: number[] }>; ask(...a: unknown[]): unknown; frame(n: { id: string }, l: unknown, b: ArrayBuffer): boolean };
				const sw = w.swarm as unknown as Inner, log: QueueLog = w.queueLog = { asks: [], first: {}, done: {} };
				const ask = sw.ask, frame = sw.frame;
				sw.ask = function (this: Inner, ...a: unknown[]) {
					const [n, p, b, priority, , why] = a as [{ id: string }, { r: number; i: number }, number, number, unknown, string | undefined];
					if (this.buffering && p.r === 1) log.asks.push([performance.now(), n.id, p.i, b, priority, why ?? 'ask']);
					// Which bound the holders' room has (--lane-room or not), as the neighbour itself has it.
					log.bound ??= (n as unknown as { queue?: { lanes?: boolean } }).queue?.lanes ? 'lanes' : 'queue';
					return ask.apply(this, a);
				};
				sw.frame = function (this: Inner, n, l, buf) {
					const dv = new DataView(buf), r = dv.getUint32(0), i = dv.getUint32(4), b = Math.floor(dv.getUint32(8) / (1 << 18)), key = `${i}:${b}`;
					const p = r === 1 ? this.pending.get(`1:${i}`) : undefined, ok = frame.call(this, n, l, buf), now = performance.now();
					if (p) {
						(log.first[key] ??= {})[n.id] ??= now;
						if (p.missing[b] === 0) log.done[key] ??= now;
					}
					return ok;
				};
			}
			await w.swarm.ready;
		};
		await w.make();
		if (tap) {
			// The session's tap, reading this page's swarm and simulated player where the session reads its swarm and video
			// (session.svelte.ts tapSource), through the page instead of a socket.
			const path = '/src/lib/cowatch/tap.ts';
			const module = await (import(/* @vite-ignore */ path) as Promise<{ Tap: new (setting: { port: number; token: string }, source: unknown, make: () => unknown) => BenchTap }>).catch(() => null);
			const sample = (measure: boolean) => {
				const sw = w.swarm, p = w.player, goAt = p?.goAt ?? null;
				return { link: sw.neighbours?.size ? 'connected' : source ? 'none' : 'connecting', joining: !!p && p.joining, telemetry: sw.telemetry?.(measure),
					video: p && { at: p.time, paused: !p.started, seeking: false, readyState: p.stalling ? 2 : 4, rate: 1, buffered: w.videoBuffered!(), visible: document.visibilityState === 'visible' },
					room: p && { paused: !p.started, pos: p.t0Pos, rate: 1, epoch: 0, at: goAt === null ? p.t0Pos : p.t0Pos + Math.max(0, Date.now() - goAt) / 1000 },
					player: p && { ready: p.ready, startup: p.startup, stalls: p.stalls, stalled: +p.stalled.toFixed(1) } };
			};
			if (module) w.tap = new module.Tap({ port: 0, token: '' }, {
				hello: () => ({ me, isSource: source, bench: true, browser: navigator.userAgent, film: { size, duration } }),
				sample,
				snapshot: () => ({ ...sample(true), connections: [...w.swarm.diagnostics.values()], piece: w.player && w.swarm.pieceAt?.(w.player.time) })
			}, () => {
				const socket = { readyState: 1, bufferedAmount: 0, send: (text: string) => void w.benchTap(text), close() {}, onopen: null as (() => void) | null, onclose: null, onmessage: null };
				w.tapSocket = socket;
				queueMicrotask(() => socket.onopen?.());
				return socket;
			});
		}
		if (!raw) return;
		// A bare data channel per connection, kept as full as the swarm's could ever be.
		const pcs = new Map<string, RTCPeerConnection>();
		const open = (to: string, id: string) => {
			const pc = new RTCPeerConnection({ iceServers: [] });
			pcs.set(id, pc);
			pc.onicecandidate = (e) => void w.rawSignal(to, { id, k: 'ice', candidates: [e.candidate && e.candidate.toJSON()] });
			return pc;
		};
		w.raw = { pcs, got: 0, sent: 0, perPc: {},
			async onSignal(from, s) {
				let pc = pcs.get(s.id);
				if (s.k === 'offer') {
					pc = open(from, s.id);
					const c = w.raw.perPc[s.id] = { got: 0, sent: 0 };
					pc.ondatachannel = (e) => { e.channel.binaryType = 'arraybuffer'; e.channel.onmessage = (m) => { const n = (m.data as ArrayBuffer).byteLength; w.raw.got += n; c.got += n; if (burst && n > 64) { const b = burst.kib << 10, x = c as unknown as { b?: number; t0?: number }; if ((x.b ?? 0) % b === 0) x.t0 = new DataView(m.data as ArrayBuffer).getFloat64(0); x.b = (x.b ?? 0) + n; if (x.b % b === 0) (w as unknown as { rawTimes: number[][] }).rawTimes.push([x.t0!, Date.now()]); } }; };
					await pc.setRemoteDescription({ type: 'offer', sdp: s.sdp! });
					await pc.setLocalDescription(await pc.createAnswer());
					await w.rawSignal(from, { id: s.id, k: 'answer', sdp: pc.localDescription!.sdp });
				} else if (s.k === 'answer') await pc?.setRemoteDescription({ type: 'answer', sdp: s.sdp! });
				else for (const c of s.candidates ?? []) await pc?.addIceCandidate(c ?? undefined).catch(() => {});
			},
			async blast(to, n, seconds) {
				const chunk = new Uint8Array(64 << 10);
				await Promise.all(Array.from({ length: n }, async (_, k) => {
					const id = `${to}-${k}`, pc = open(to, id), dc = pc.createDataChannel('raw', { ordered: true }), c = w.raw.perPc[id] = { got: 0, sent: 0 };
					dc.bufferedAmountLowThreshold = 4 << 20;
					await pc.setLocalDescription(await pc.createOffer());
					await w.rawSignal(to, { id, k: 'offer', sdp: pc.localDescription!.sdp });
					await new Promise((r) => { dc.onopen = r; });
					const end = performance.now() + seconds * 1000;
					if (burst) { // --raw-burst: a block of `kib` written as a swarm writes one, every `gap` ms
						const frame = new Uint8Array(burst.frame << 10), tiny = new Uint8Array(8);
						await new Promise((r) => setTimeout(r, 1500 + k * 137));
						dc.bufferedAmountLowThreshold = burst.high >> 1;
						while (performance.now() < end) {
							for (let i = 0; i < burst.kib / burst.frame; i++) {
								if (i === 0) new DataView(frame.buffer).setFloat64(0, Date.now());
								if (dc.bufferedAmount > burst.high) await new Promise((r) => dc.addEventListener('bufferedamountlow', r, { once: true }));
								dc.send(frame); c.sent += frame.length; w.raw.sent += frame.length;
								for (let j = 0; j < burst.kicks; j++) dc.send(tiny);
							}
							(w as unknown as { rawWrites: number[] }).rawWrites.push(Date.now());
							await new Promise((r) => setTimeout(r, burst.gap));
						}
						return;
					}
					while (performance.now() < end) {
						while (dc.bufferedAmount < 8 << 20) { dc.send(chunk); w.raw.sent += chunk.length; c.sent += chunk.length; }
						await new Promise((r) => dc.addEventListener('bufferedamountlow', r, { once: true }));
					}
				}));
			}
		};
	}, { me: spec.name, source: spec.source, size: SIZE, metaSize: META_SIZE, raw: opt.raw, nat: spec.nat, split: opt.split!, laneRoom: opt['lane-room']!, queueLog: !opt['no-queue-log'], frames: !!opt.frames, burst: opt['raw-burst'] ? (([kib, gap, frame = 32, high = 64, kicks = 0]) => ({ kib, gap, frame, high: high << 10, kicks }))(opt['raw-burst'].split(':').map(Number)) : null, fixedTimers: opt['fixed-timers']!, laneStats: opt['lane-stats']!, flags: opt.flags ?? null, tap: !!tapLog, duration: Number(opt.bitrate) ? SIZE / (Number(opt.bitrate) * 125_000) : 0 });
	return page;
}

/** Of the start blocks in `log`: per holder kind (the source, a viewer) of the first ask, the blocks, the wait from that
 * ask to its first frame from that holder (median, p90, s; `never`: it sent none), and from it to the block whole; and
 * every ask by why. */
function queueStats(log: QueueLog, source: string) {
	const q = (xs: number[], p: number) => (xs.length ? +(xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] / 1000).toFixed(2) : null);
	const firstAsk = new Map<string, [number, string]>(), why: Record<string, number> = {};
	for (const [t, holder, i, b, , w] of log.asks) {
		if (!firstAsk.has(`${i}:${b}`)) firstAsk.set(`${i}:${b}`, [t, holder]);
		why[w] = (why[w] ?? 0) + 1;
	}
	const kinds: Record<string, { blocks: number; never: number; wait: number[]; whole: number[] }> = {};
	for (const [key, [t, holder]] of firstAsk) {
		const k = kinds[holder === source ? 'source' : 'viewer'] ??= { blocks: 0, never: 0, wait: [], whole: [] };
		k.blocks++;
		const f = log.first[key]?.[holder];
		if (f === undefined) k.never++; else k.wait.push(f - t);
		if (log.done[key] !== undefined) k.whole.push(log.done[key] - t);
	}
	return { bound: log.bound, why, kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, { blocks: v.blocks, never: v.never,
		wait: { p50: q(v.wait, 0.5), p90: q(v.wait, 0.9) }, whole: { p50: q(v.whole, 0.5), p90: q(v.whole, 0.9) } }])) };
}
const queueLine = (x: ReturnType<typeof queueStats>) => `(room by ${x.bound}) ` + Object.entries(x.kinds).map(([k, v]) =>
	`first asked of ${k} ${v.blocks} (its first frame after ${v.wait.p50}/${v.wait.p90} s, none ${v.never}; whole after ${v.whole.p50}/${v.whole.p90} s)`).join('; ') +
	`; asks by why: ${Object.entries(x.why).map(([k, v]) => `${k} ${v}`).join(', ')}`;

// ---- Run ----

const bitrate = Number(opt.bitrate), seconds = Number(opt.seconds), DURATION = bitrate ? SIZE / (bitrate * 125_000) : 0;
if ((opt.vbr || opt.index) && !bitrate) throw new Error('--vbr and --index need a player (--bitrate)');
/** The film's bytes over time (--vbr; else even), and the index the swarms are told (--index). */
const VBR = opt.vbr ? vbrMap(opt.vbr, DURATION, SIZE) : null;
const INDEX = opt.index ? vbrIndex(VBR ?? [[0, 0], [DURATION, SIZE]]) : null;
/** Who is in the room, as each swarm is told: every peer still there. */
const roster = () => specs.filter((s) => !gone.has(s.name) && !waiting.has(s.name)).map((s) => ({ id: s.name, lag: 0 }));
async function tell(name: string) {
	// The film's source with them, while it is there, as the session tells it (mesh-network.svelte.ts update).
	await pages.get(name)!.evaluate(({ peers, source, duration, index }) => {
		const sw = (window as unknown as Bench).swarm;
		sw.roster?.(peers, source);
		if (duration) sw.duration?.(duration);
		if (index) sw.index?.(index);
	}, { peers: roster(), source: gone.has(sourceName) ? null : sourceName, duration: DURATION, index: INDEX });
}
const shuffle = <T>(list: T[]) => { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; } return list; };
/** The session's bootstrap: the source first, then the peers before this one (all others, on a rejoin), shuffled. */
async function join(s: Spec, rejoin = false): Promise<boolean> {
	const others = (rejoin ? specs : specs.slice(0, specs.indexOf(s))).filter((p) => p !== s && !gone.has(p.name) && !waiting.has(p.name)).map((p) => p.name);
	const candidates = [...others.filter((p) => p === sourceName), ...shuffle(others.filter((p) => p !== sourceName))];
	convex.get(s.name)!.joins++;
	const page = pages.get(s.name)!, start = performance.now();
	const ok = await page.evaluate((c) => (window as unknown as Bench).swarm.join!(c), candidates);
	// A slow or failed join: how each of its links got on.
	if (!ok || performance.now() - start > 5000) {
		const ds = await page.evaluate(() => [...(window as unknown as Bench).swarm.diagnostics.values()]);
		console.log(`        ${s.name} join: ${ds.map((d) => { const l = convexLinks.get(d.link);
			return `${l ? (l.dialler === s.name ? l.to : l.dialler) : 'mesh'} ${d.role} ${d.stage} ${(d.elapsedMs / 1000).toFixed(1)}s${d.failure ? ` (${d.failure.stage}: ${d.failure.code})` : ''}`; }).join('; ')}`);
	}
	return ok;
}
/** Viewers that have joined once (the run's own join loop is done with them), and those joining again meanwhile. */
const bootstrapped = new Set<string>(), rejoining = new Set<string>();
/** A viewer's swarm says it has no neighbour left: as the session's mesh network (mesh-network.svelte.ts onisolated and
 * later), it joins again through Convex after 2 s, doubling to 10 s while that fails, unless it has a neighbour again
 * by then (the swarm dials the source back itself) or has the whole film. */
async function isolated(s: Spec) {
	if (s.source || !bootstrapped.has(s.name) || rejoining.has(s.name)) return;
	rejoining.add(s.name);
	try {
		for (let wait = 2000; ; wait = Math.min(10_000, wait * 2)) {
			await sleep(wait);
			if (stopping || gone.has(s.name)) return;
			const alone = await pages.get(s.name)!.evaluate(() => { const sw = (window as unknown as Bench).swarm; return !sw.neighbours?.size && !sw.complete?.(); });
			if (!alone || await join(s, true)) return;
		}
	} catch { /* the page went */ } finally { rejoining.delete(s.name); }
}
/** A simulated <video> reading ahead of where it plays, from whichever swarm the page has now, and the session's own
 * Follower (src/lib/cowatch/follower.ts) making it follow the room: the class a viewer's page runs, so it comes in ahead
 * of a playing room, tells the swarm where it is and whether it buffers or is starved, comes in again when it is three
 * seconds behind, and is set going again when it is stuck, as theirs does. Only the video and the room are the bench's.
 * As the session, it reads the video only once it has every meta piece (asked as extra critical). The room is paused
 * where the film starts until startTogether, which each player tells once it holds JOIN_BUFFER seconds (the swarm's
 * `covers`, the `+N s` the session shows). On a --vbr film it plays by the film's map. */
async function play(s: Spec) {
	await pages.get(s.name)!.evaluate(async ({ rate, ahead, size, start, metas, join, lead, vbr, duration, late }) => {
		const w = window as unknown as Bench;
		const followerPath = '/src/lib/cowatch/follower.ts';
		const { Follower } = await import(/* @vite-ignore */ followerPath) as { Follower: FollowerClass };
		// The film's byte at a time and time at a byte: by the --vbr map, else at the bitrate.
		const at = (x: number, from: 0 | 1) => {
			if (!vbr) return from ? x / rate : x * rate;
			let k = 0;
			while (k + 2 < vbr.length && vbr[k + 1][from] <= x) k++;
			const a = vbr[k], z = vbr[k + 1], to = 1 - from;
			return Math.min(vbr[vbr.length - 1][to], Math.max(0, a[to] + ((x - a[from]) / (z[from] - a[from])) * (z[to] - a[to])));
		};
		const byte = (t: number) => Math.floor(at(t, 0)), time = (b: number) => at(b, 1);
		const t0 = join * duration, play0 = vbr ? byte(t0) : Math.floor(join * size);
		const p: Player = w.player = { pos: Math.max(0, play0 - lead), play: play0, time: vbr ? t0 : play0 / rate, t0Pos: vbr ? t0 : play0 / rate, playable: false, ready: false, goAt: null, started: false, joining: true, syncS: null, syncs: [], lag: 0, watching: 0, catching: 0, seeking: 0, skipped: 0, skipping: 0, catchUps: 0, restarts: 0, startup: 0, meta: -1, stalls: 0, stalled: 0, stalling: false, t0: performance.now(), gone: false };
		const span = Math.min(start, duration - t0 - 0.1);
		const ready = () => p.meta >= 0 && (w.swarm.covers ? w.swarm.covers(t0, span) : p.pos >= (vbr ? byte(t0 + span) : Math.min(size, play0 + span * rate)));
		w.videoBuffered = () => (vbr ? time(p.pos) - p.time : (p.pos - p.play) / rate);
		const media = (type: string) => w.tap?.emit('media', { type, at: p.time, readyState: type === 'waiting' ? 2 : 4 });
		let sought = () => {};
		let first = true; // the next read starts a request of its own, as the player's first and its first after a seek out of what it has
		let stuck = false; // --stick: it has the data and doesn't move, until it is seeked
		const seek = (x: number) => { const b = byte(x); if (b < p.play - lead || b > p.pos) { p.pos = Math.max(0, b - lead); first = true; sought(); } p.play = b; p.time = x; stuck = false; };
		// The room, as a session's (cowatchRules.ts Playback, and the epoch a seek gives it): paused where the film starts
		// until everyone starts together, then playing from there; one that joins late or is seeked follows the room it is given.
		let seeked = late, epoch = late ? 1 : 0, joinFrom = performance.now();
		let own = false, leftAt = 0; // the join it is in is its own interruption, and where its video was when it began
		const behindBy = (r: { pos: number; at: number }) => Math.max(0, Math.min(duration, r.pos + Math.max(0, Date.now() - r.at) / 1000) - leftAt);
		const room = () => (seeked ? { paused: false, pos: seeked.pos, at: seeked.at, rate: 1, epoch }
			: p.goAt === null ? { paused: true, pos: p.t0Pos, at: 0, rate: 1, epoch } : { paused: false, pos: p.t0Pos, at: p.goAt, rate: 1, epoch });
		// The video the session's Follower follows the room with (src/lib/cowatch/follower.ts FollowedVideo), over this
		// player: where it plays, what it has read, and the events a <video> gives. It can play where it is with a second of
		// film read from there, as a <video> with data to go on with.
		let paused = true;
		const listeners = new Map<string, Set<() => void>>();
		const emit = (type: string) => { for (const f of [...(listeners.get(type) ?? [])]) f(); };
		const video = {
			get currentTime() { return p.time; },
			set currentTime(x: number) { seek(x); emit('seeking'); emit('seeked'); },
			playbackRate: 1, seeking: false, error: null,
			get duration() { return duration; },
			get paused() { return paused; },
			get ended() { return p.play >= size; },
			get readyState() { return p.meta < 0 ? 0 : p.pos >= Math.min(size, byte(p.time + 1)) ? 4 : 2; },
			get buffered() { const from = Math.max(0, p.play - lead); return { length: p.pos > from ? 1 : 0, start: () => time(from), end: () => time(p.pos) }; },
			play() { if (paused) { paused = false; p.started = true; emit('play'); media('playing'); } return Promise.resolve(); },
			pause() { if (!paused) { paused = true; emit('pause'); } },
			addEventListener(type: string, f: () => void) { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(f); },
			removeEventListener(type: string, f: () => void) { listeners.get(type)?.delete(f); }
		};
		// BENCH_OPT=norelax: no piece is let down from extra critical (Swarm.relax), as before 2026-11-11, for a comparison.
		if ((w as unknown as { benchOpt?: string }).benchOpt === 'norelax') (w.swarm as unknown as { relax: () => void }).relax = () => {};
		const follower = new Follower({
			room, now: () => Date.now(), source: () => false,
			// The page's swarm of the moment, and what every swarm it has had received (a rejoin makes a new one).
			swarm: () => ({ covers: (at: number, span: number) => w.swarm.covers!(at, span), holdsCues: () => w.swarm.holdsCues?.() ?? true, duration: (seconds: number) => w.swarm.duration?.(seconds),
				playhead: (at: number, buffering: boolean, starved: boolean) => w.swarm.playhead?.(at, buffering, starved),
				...((w as unknown as { benchOpt?: string }).benchOpt !== 'noreceived' && { received: () => w.carry.in + w.swarm.downloaded }) }), held: () => false, recovering: () => false, visible: () => true,
			input: () => {}, gesture: () => {},
			followed: () => { p.lag = follower.lag(); },
			// Coming in at a playing room. For the room's reason (it arrived, the room seeked): how long it took, the sync
			// time. For its own (it fell behind, or was stuck): a catch-up or a restart, and the film it skipped, from
			// where it had stopped to where the room is as it comes in (or was, when the room's seek cut it short: playerSeek).
			joiningChanged: (joining: boolean, why: string) => {
				const mine = why === 'behind' || why === 'stuck';
				if (joining) {
					// The room seeks while it catches up: the room's doing from here, timed from the seek.
					if (p.joining && own && !mine) { own = false; joinFrom = performance.now(); return; }
					p.joining = true; own = mine;
					joinFrom = performance.now(); leftAt = p.time;
					if (p.started && why === 'behind') p.catchUps++;
					if (p.started && why === 'stuck') p.restarts++;
					return;
				}
				p.joining = false;
				const r = room();
				if (r.paused) return;
				p.ready = true;
				if (own) p.skipped += behindBy(r);
				else { p.syncS = (performance.now() - joinFrom) / 1000; p.syncs.push(+p.syncS.toFixed(2)); }
				own = false; p.skipping = 0;
			},
			stuck: (message: string) => { w.tap?.emit('stall', { message, at: p.time }); }
		});
		const unbind = follower.bind(video);
		w.playerSeek = (r: { pos: number; at: number }) => {
			// Catching up as the room seeks: what it never showed is the film up to where the room was just then.
			const was = room();
			if (p.joining && own && !was.paused) p.skipped += behindBy(was);
			p.skipping = 0;
			seeked = r; epoch++; p.stalling = false; follower.reconcile();
		};
		w.playerStick = () => { stuck = true; };
		void (async () => {
			for (;;) {
				try { await Promise.all(Array.from({ length: metas }, (_, i) => w.swarm.piece(0, i, true))); break; }
				catch { await new Promise((r) => setTimeout(r, 200)); }
			}
			p.meta = (performance.now() - p.t0) / 1000;
			emit('loadedmetadata');
			while (!p.gone) {
				if (p.pos >= size || (vbr ? p.pos > byte(p.time + ahead) : p.pos - p.play > ahead * rate)) { await new Promise((r) => setTimeout(r, 50)); continue; }
				const given = new AbortController(); // a seek leaves this read behind, as a video cancels its request
				const from = p.pos, moved = new Promise<null>((r) => { sought = () => { given.abort(); r(null); }; });
				const opens = first;
				first = false;
				const giving = (w as unknown as { benchOpt?: string }).benchOpt === 'nogiven' ? undefined : given.signal; // BENCH_OPT=nogiven: reads that can't be given up, as before 2026-11-11
				try { const d = await Promise.race([w.swarm.read(1, from, size - 1, opens, giving), moved]); if (d && p.pos === from) p.pos = from + d.length; }
				catch { first = true; await new Promise((r) => setTimeout(r, 200)); } // its swarm was closed: the next one is asked, afresh
			}
		})();
		let last = performance.now();
		const tick = setInterval(() => {
			const now = performance.now(), dt = (now - last) / 1000;
			last = now;
			const over = () => { clearInterval(tick); unbind(); };
			if (p.gone) return over();
			if (!p.playable) p.playable = p.pos >= (vbr ? byte(t0 + 1) : Math.min(size, play0 + rate));
			// Until everyone starts together: it says once it holds the start buffer.
			if (!p.started && !p.ready && ready()) { p.ready = true; p.startup = (now - p.t0) / 1000; void w.benchReady(); }
			// The follower holds it: coming in, or waiting for the room to reach it. While the room plays that is this
			// viewer's own interruption (catching up) or the room's (seeking), by what it came in for.
			if (paused) {
				const r = room();
				if (p.started && !r.paused) { p[own ? 'catching' : 'seeking'] += dt; p.skipping = p.joining && own ? behindBy(r) : 0; }
				return;
			}
			if (p.play >= size) return over();
			if (stuck) { p.stalled += dt; return; } // not moving, with its data here: the follower finds it and restarts it
			const t = Math.min(duration, p.time + dt), want = vbr ? (t >= duration ? size : byte(t)) : Math.min(size, p.play + rate * dt);
			if (want <= p.pos) { p.play = want; p.time = vbr ? t : want / rate; p.watching += dt; if (p.stalling) { p.stalling = false; media('playing'); emit('playing'); } emit('timeupdate'); }
			else { p.play = p.pos; p.time = Math.max(p.time, time(p.pos)); if (!p.stalling) { p.stalls++; p.stalling = true; media('waiting'); emit('waiting'); } p.stalled += dt; }
		}, 100);
	}, { rate: bitrate * 1e6 / 8, ahead: Number(opt.ahead), size: SIZE, start: JOIN_BUFFER, metas: Math.max(1, Math.ceil(META_SIZE / PIECE)),
		join: Number(opt.join), lead: LEAD, vbr: VBR, duration: DURATION, late: goAt === null ? null : room });
}

type Sample = { t: number; peers: Record<string, { state?: Record<string, unknown>; have: number; in: number; out: number; dup: number; neighbours: number; lanes: number; drops: number; player?: Player;
	pcs?: Raw['perPc'] }> };
async function sample(prev?: Sample['peers']): Promise<Sample['peers']> {
	const out: Sample['peers'] = {};
	await Promise.all(specs.map(async (s) => {
		if (gone.has(s.name) && prev) return void (out[s.name] = prev[s.name]);
		out[s.name] = await pages.get(s.name)!.evaluate((withState) => {
			const w = window as unknown as Bench, sw = w.swarm, c = w.carry;
			const state = () => {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				const x = sw as any, now = performance.now(), mb = (v: number) => +(v * 8 / 1e6).toFixed(1);
				const ns = [...x.peers.values()];
				const up = [0, 0, 0, 0], begun = [0, 0, 0, 0];
				let blocked = 0, buffered = 0, waiting = 0, sending = 0;
				for (const n of ns) for (const { link: l } of n.lanes) {
					for (const a of l.asks) { up[a.p]++; if (a.sent) begun[a.p]++; }
					if (l.blocked) blocked++;
					if (l.sending === 'waiting') waiting++; else if (l.sending) sending++;
					buffered += l.dc?.bufferedAmount ?? 0;
				}
				// Every 20 ms, why this uplink isn't sending more: a backlog in SCTP; asks but little queued (the scheduler);
				// nothing asked. Counts since the last sample.
				if (!x.why) {
					const why: Record<string, number> = x.why = { backlog: 0, sched: 0, none: 0 };
					setInterval(() => {
						let q = 0, asks = 0;
						for (const n of x.peers.values()) for (const { link: l } of n.lanes) { q += l.dc?.bufferedAmount ?? 0; asks += l.asks.length; }
						if (q >= 64 << 10) why.backlog++; else if (asks) why.sched++; else why.none++;
						for (const n of x.peers.values()) for (const { link: l } of n.lanes) if (l.sending && l.sending !== 'waiting') { why.lanesSending = (why.lanesSending ?? 0) + 1; if ((l.dc?.bufferedAmount ?? 0) >= 32 << 10) why.lanesQueued = (why.lanesQueued ?? 0) + 1; }
						for (const n of x.peers.values()) for (const { link: l } of n.lanes) if (l.sending === 'waiting') why.lanesWaiting = (why.lanesWaiting ?? 0) + 1;
					}, 20);
				}
				const seen = { ...x.why };
				x.why = Object.assign(x.why, { backlog: 0, sched: 0, none: 0, lanesSending: 0, lanesQueued: 0, lanesWaiting: 0 });
				const o: Record<string, unknown> = { why: seen, up, begun, blocked, waiting, sending, buffered, ...(x.source && { distinct: x.copies.size, copies: [...x.copies.values()].reduce((k: number, c: Set<string>) => k + c.size, 0) }) };
				if (x.source || !x.welcome) return o;
				if (!x.askBy) {
					const ask = x.ask, by: Record<string, number> = x.askBy = {};
					x.ask = function (this: unknown, ...a: [{ info: { source: boolean } }, unknown, number, number, unknown, string?]) { const k = `${a[0].info.source ? 'src' : 'peer'}/p${a[3]}/${a[5] ?? 'ask'}`; by[k] = (by[k] ?? 0) + 1; return ask.apply(this, a); };
				}
				const w0 = x.windows(), pend = [0, 0, 0, 0];
				for (const p of x.pending.values()) pend[x.priority(p, w0)]++;
				const at = x.from(), count = x.count(1);
				let k = 0;
				while (at + k < count && x.store.has(`1:${at + k}`)) k++;
				const h = x.pending.get(`1:${at + k}`);
				return { ...o, buf: x.telemetry().buffer, starting: w0.starting, crit: w0.critical, soon: w0.soon, k, pend,
					owed: Object.fromEntries(ns.map((n) => [n.id, [n.owedBytes(3) / 262144, n.owedBytes(2) / 262144, n.owedBytes(1) / 262144, n.owedBytes(0) / 262144, mb(n.rate()), n.lanes.length, n.lanes.filter((l: { stuck: boolean }) => l.stuck).length]])),
					hole: !h ? null : { i: h.i, left: h.left, hold: ns.filter((n) => n.has(1, h.i)).length, asks: h.asked.flatMap((as: { n: { id: string }; at: number; why: string; got?: number; lane: { owed: Map<string, { p: number }>; stuck: boolean } }[], b: number) =>
						h.missing[b] ? [as.length ? as.map((a) => `${b}:${a.n.id}/${a.why}/${Math.round((now - a.at) / 100) / 10}s/${a.got ?? 0}f/p${a.lane.owed.get(`1:${h.i}:${b}`)?.p ?? '-'}${a.lane.stuck ? '/stuck' : ''}`).join('+') : `${b}:none`] : []) },
					dupBy: x.dupBy, askBy: x.askBy };
			};
			const raw = w.raw as Raw | undefined;
			if (raw) return { have: 0, in: raw.got, out: raw.sent, dup: 0, neighbours: 0, lanes: 0, drops: 0, pcs: raw.perPc };
			return { have: sw.progress(), in: c.in + sw.downloaded, out: c.out + sw.uploaded, dup: c.dup + sw.duplicated,
				neighbours: sw.neighbours?.size ?? 0, lanes: c.lanes + (sw.stalls?.lanes ?? 0), drops: c.drops + (sw.stalls?.neighbours ?? 0),
				...(w.player && { player: { ...w.player } }), ...(withState && { state: state() }) };
		}, opt.state!);
	}));
	return out;
}
/** How much of the film the peers still there hold between them, from each one's pieces (the swarm's private store). */
async function union(): Promise<number> {
	const held = await Promise.all(specs.filter((s) => !gone.has(s.name)).map((s) => pages.get(s.name)!.evaluate(() => {
		const sw = (window as unknown as Bench).swarm as unknown as { source: unknown; count(r: number): number; store: { has(key: string): boolean } };
		return Array.from({ length: sw.count(1) }, (_, i) => !!sw.source || sw.store.has(`1:${i}`));
	})));
	return held[0].filter((_, i) => held.some((h) => h[i])).length / held[0].length;
}
/** What each neighbour's lanes are doing, from this peer's side. */
/** The source's split of its saturated uplink (--check): its upload, each neighbour's target at each start tier, and
 * the start-tier bytes it achieved sending each since the last check, Mbit/s. */
const checks: { t: number; saturated: boolean; U: number; targets: Record<number, Record<string, number>>; achieved: Record<string, number>; inputs: string }[] = [];
let lastCheck: { t: number; sent: Record<string, number> } | null = null;
async function check(t: number): Promise<string> {
	const sp = await pages.get(sourceName)!.evaluate(() => { const s = (window as unknown as Bench).swarm.split; return s && JSON.parse(JSON.stringify(s)) as NonNullable<Swarm['split']>; });
	if (!sp) return 'check: no split (an older swarm)';
	const dt = lastCheck ? t - lastCheck.t : 0, achieved: Record<string, number> = {};
	for (const [id, b] of Object.entries(sp.sent)) achieved[id] = dt > 0 ? +mbit(b - (lastCheck!.sent[id] ?? 0), dt).toFixed(2) : 0;
	lastCheck = { t, sent: sp.sent };
	const inputs = (sp.inputs ?? []).map((w) => `${w.id} ${mbit(w.capacity, 1).toFixed(2)}${w.min ? '+' : ''}${w.rx === null ? '' : ` rx ${mbit(w.rx, 1).toFixed(2)}`}`).join(', ');
	checks.push({ t, inputs, saturated: sp.saturated, U: +mbit(sp.U, 1).toFixed(2), targets: Object.fromEntries(Object.entries(sp.targets).map(([p, ts]) => [p, Object.fromEntries(Object.entries(ts).map(([id, r]) => [id, +mbit(r, 1).toFixed(2)]))])), achieved });
	const c = checks.at(-1)!, tier = (p: string) => Object.entries(c.targets[Number(p)] ?? {}).map(([id, r]) => `${id} ${r}`).join(' ');
	return `check ${sp.off ? 'OFF ' : ''}src ${c.saturated ? 'saturated' : 'not saturated'} U ${c.U} Mbit/s; targets critical [${tier('2')}] extra critical [${tier('3')}]; start bytes sent over ${dt.toFixed(0)}s [${Object.entries(achieved).map(([id, r]) => `${id} ${r}`).join(' ')}]; from [${inputs}] (capacity, + a lower bound; rx)`;
}
function trace(name: string): Promise<string> {
	return pages.get(name)!.evaluate(() => {
		const sw = (window as unknown as Bench).swarm, now = performance.now();
		return [...sw.neighbours!].map(([id, n]) => {
			const down = n.lanes.map((l) => `${l.owed.size}${l.stuck ? 'S' : ''} ${(l.rate * 8 / 1e6).toFixed(1)}M ${((now - l.last) / 1000).toFixed(1)}s`);
			const up = n.lanes.map(({ link: l }) => `${l.asks.length}${l.sending === 'waiting' ? 'W' : l.sending ? '>' : ''} ${((l.dc?.bufferedAmount ?? 0) / 1024).toFixed(0)}k`);
			const mb = (f: (l: BenchLink) => number) => (n.lanes.reduce((k, l) => k + f(l.link), 0) / 2 ** 20).toFixed(0);
			return `${id} got ${mb((l) => l.bytesIn)}M sent ${mb((l) => l.bytesOut)}M down [${down.join(' | ')}] up [${up.join(' | ')}]`;
		}).join('\n          ');
	});
}

const mbit = (bytes: number, s: number) => (bytes * 8 / s / 1e6);
/** The design note's start bounds for this scenario (design note §1). */
const bound = () => bounds({ U: spec(sourceName).net.up, viewers: viewers.map((v) => ({ up: v.net.up, down: v.net.down })), bitrate, buffer: JOIN_BUFFER, meta: (META_SIZE + LEAD) * 8 / 1e6 });
/** What the scenario asks of any protocol: the film's length, the windows it implies, each link, and the budgets. */
function conditions(): string[] {
	const out: string[] = [], rate = bitrate * 125_000, warn = (w: string) => out.push(`  WARNING: ${w}`);
	out.push(`  swarm: mesh from ${base}`);
	const link = (s: Spec) => `${s.name}${s.source ? ' (source)' : ''} up ${s.net.up || '∞'} down ${s.net.down || '∞'} rtt ${s.net.rtt} loss ${s.net.loss}%${s.nat ? ` nat ${s.nat}` : ''}`;
	if (bitrate) {
		const duration = SIZE / rate, pieces = (seconds: number) => Math.round(seconds * rate / PIECE);
		const soon = [30, 15, 0].map((buffered) => windows({ bitrate: rate, buffered }).soon);
		out.push(`  film ${opt.mb} MiB at ${bitrate} Mbit/s: ${duration.toFixed(0)} s (${(duration / 60).toFixed(1)} min), ${Math.ceil(SIZE / PIECE)} pieces`);
		if (VBR) {
			const rates = VBR.slice(1).map(([t, b], k) => (b - VBR[k][1]) / (t - VBR[k][0]) / rate), at = Number(opt.join) * duration;
			out.push(`  VBR "${opt.vbr}": ${Math.min(...rates).toFixed(2)}× to ${Math.max(...rates).toFixed(2)}× the average bitrate over ${VBR.length - 1} stretches; ` +
				`the ${JOIN_BUFFER} s start buffer from where they join (${at.toFixed(0)} s) is ${((vbrByte(VBR, at + JOIN_BUFFER) - vbrByte(VBR, at)) / rate).toFixed(1)} s at the average bitrate; ` +
				`players start once they have it, or the swarm covers it (Session.buffered)`);
		}
		out.push(`  index: ${INDEX ? `told to the swarms, ${INDEX.length} entries (every 2 s)` : 'none: the swarms map time to bytes at the average bitrate'}`);
		out.push(`  player starts with ${JOIN_BUFFER} s (${pieces(JOIN_BUFFER)} pieces); critical ${windows({ bitrate: rate, buffered: 0 }).critical} pieces (10 s), ` +
			`${windows({ bitrate: rate, buffered: 0, start: JOIN_BUFFER }).critical} until it plays; ` +
			`soon ${soon.join('/')} pieces (60/120/180 s, at least 32)`);
		if (duration < 2 * 180) warn(`the film (${duration.toFixed(0)} s) is shorter than twice the largest soon window (180 s): rarest first hardly starts`);
		if (JOIN_BUFFER < 10) warn(`the player starts with ${JOIN_BUFFER} s, under the critical window (10 s)`);
	} else out.push(`  film ${opt.mb} MiB, ${Math.ceil(SIZE / PIECE)} pieces; no player`);
	for (const s of specs) out.push(`  ${link(s)}`);
	const ups = specs.map((s) => s.net.up), budget = ups.includes(0) ? Infinity : ups.reduce((a, b) => a + b, 0);
	const demand = viewers.length * bitrate, src = spec(sourceName).net.up || Infinity;
	if (bitrate) {
		out.push(`  upload budget ${budget === Infinity ? '∞' : budget} Mbit/s against playback demand ${demand} Mbit/s (${viewers.length} viewers × ${bitrate}); ` +
			`source up ${src === Infinity ? '∞' : src} Mbit/s against one copy of the stream ${bitrate}`);
		if (src < bitrate) warn(`the source's upload (${src} Mbit/s) is under the stream's bitrate: no protocol can keep up`);
		if (budget < demand) warn(`the total upload (${budget} Mbit/s) is under the playback demand (${demand} Mbit/s): no protocol can keep up`);
		const b = bound(), sec = (x: number) => `${x.toFixed(1)} s`;
		out.push(`  start bounds, B = ${bitrate} Mbit/s × ${JOIN_BUFFER} s + ${(META_SIZE * 8 / 1e6).toFixed(1)} Mbit of meta${LEAD ? ` + ${(LEAD * 8 / 1e6).toFixed(1)} Mbit read before the playhead` : ''} = ${b.B.toFixed(1)} Mbit (a link without a cap counts as unlimited): ` +
			`T_star ${[...new Set(b.star.map(sec))].length === 1 ? sec(b.star[0]) : viewers.map((v, k) => `${v.name} ${sec(b.star[k])}`).join(', ')}; ` +
			`T* ${sec(b.opt)} (source ${sec(b.terms.source)}, download ${sec(b.terms.download)}, network ${sec(b.terms.network)})`);
		if (!(b.opt > 0)) warn('no link is capped: the bounds are 0 and the summary gives no ratios');
	}
	return out;
}
type Validity = { valid: boolean; reasons: string[]; proxy: Quantiles | null; benchLoop: { p99: number; max: number }; pages: Record<string, Quantiles>;
	load: typeof load };
/** The bench's own event-loop delay (its proxy's thread): a 2 ms timer's lateness, the 2 ms taken off. */
const LOOP_MS = 2, loopDelay = monitorEventLoopDelay({ resolution: LOOP_MS });
/** Empties every page's lag samples and the bench's own: the measured run starts. */
async function measureFromNow() {
	links?.resetLateness();
	loopDelay.reset();
	loopDelay.enable();
	await Promise.all([...pages.values()].map((p) => p.evaluate(() => { (window as unknown as { benchLag: number[] }).benchLag.length = 0; })));
}
async function validity(): Promise<Validity> {
	const pagesLag: Record<string, Quantiles> = {};
	for (const [name, page] of pages) pagesLag[name] = quantiles(await page.evaluate(() => (window as unknown as { benchLag: number[] }).benchLag).catch(() => []));
	await lookAtProxy();
	const proxy = impaired ? stats.lateness : null;
	const reasons = invalid({ proxy, pages: kernel ? {} : pagesLag, load });
	for (const m of Object.values(load)) if (!m.samples.length || !m.cores) reasons.push(`no load samples from ${m.host}`);
	return { valid: !reasons.length, reasons, proxy, benchLoop: { p99: Math.max(0, loopDelay.percentile(99) / 1e6 - LOOP_MS), max: Math.max(0, loopDelay.max / 1e6 - LOOP_MS) }, pages: pagesLag, load };
}
function report(v: Validity): string[] {
	const ms = (x: number) => x.toFixed(x < 10 ? 1 : 0);
	const out = ['validity'];
	out.push(v.proxy ? `  proxy delivery lateness p50 ${ms(v.proxy.p50)} p99 ${ms(v.proxy.p99)} max ${ms(v.proxy.max)} ms (${v.proxy.n} packets)`
		: kernel ? '  proxy: none (kernel backend: the pages\' lag alone here, the fixture judges the rest)' : '  proxy: none (browsers connect directly)');
	out.push(`  bench event loop delay p99 ${ms(v.benchLoop.p99)} max ${ms(v.benchLoop.max)} ms`);
	out.push(`  page event-loop lag p99/max ms: ${Object.entries(v.pages).map(([n, q]) => `${n} ${ms(q.p99)}/${ms(q.max)}`).join('  ')}`);
	for (const [k, m] of Object.entries(v.load)) {
		const l = m.samples.map((s) => s.load1);
		out.push(`  ${k} ${m.host}: ${m.cores} cores, 1-min load ${l.length ? `${Math.min(...l).toFixed(1)}–${Math.max(...l).toFixed(1)}` : '?'} over ${l.length} samples (limit ${(m.cores * 0.8).toFixed(1)})`);
	}
	out.push(v.valid ? '  VALID' : `  ${'!'.repeat(12)} INVALID: ${v.reasons.join('; ')} ${'!'.repeat(12)}`);
	return out;
}

/** CPU seconds so far: this process, and its descendants besides the dev server (the local Chrome, SSH). */
async function cpu(): Promise<{ bench: number; chrome: number }> {
	const ps = await new Promise<string>((res, rej) => {
		const p = spawn('ps', ['-A', '-o', 'pid=,ppid=,time='], { stdio: ['ignore', 'pipe', 'ignore'] });
		let out = '';
		p.stdout!.on('data', (d) => { out += d; });
		p.on('exit', () => res(out));
		p.on('error', rej);
	});
	const own = cpuTime(ps.split('\n').map((l) => l.trim().split(/\s+/)).find((r) => Number(r[0]) === process.pid)?.[2] ?? '0');
	const vite = children[0]?.spawnargs.some((a) => a.includes('vite')) ? treeCpu(ps, children[0].pid!) : 0;
	return { bench: own, chrome: treeCpu(ps, process.pid) - own - vite };
}
type Step = { perPair: number; asked: number; carried: number; lateness: Quantiles; pageLagP99: number; pageLagMax: number; chromeCores: number; benchCores: number; benchLoopP99: number };
/** --calibrate: each pair's sender blasts through the proxy, its upload cap raised step by step. */
async function calibrate() {
	const pairs = specs.filter((s) => s.name.startsWith('s')).map((s) => [s.name, `v${s.name.slice(1)}`] as const), step = Number(opt.step);
	const got = async () => (await Promise.all(pairs.map(([, v]) => pages.get(v)!.evaluate(() => (window as unknown as Bench).raw.got)))).reduce((a, b) => a + b, 0);
	for (const [s, v] of pairs) void pages.get(s)!.evaluate(({ to, n, seconds }) => (window as unknown as Bench).raw.blast(to, n, seconds),
		{ to: v, n: Number(opt.pcs), seconds: seconds + 5 }).catch((e: Error) => { if (!stopping) console.error(`[${s}→${v}] ${e.message}`); });
	const steps: Step[] = [];
	console.log(`calibrating: ${pairs.length} pairs, rtt ${specs[0].net.rtt} ms, ${step} s per rate\n  per pair  asked  carried   lateness p50   p99    max   page lag p99/max   chrome  bench  bench loop p99`);
	for (const r of rates) {
		for (const [s] of pairs) links!.link(s, { ...spec(s).net, up: r });
		await sleep(4000);
		await measureFromNow();
		const g0 = await got(), c0 = await cpu(), w0 = performance.now();
		await sleep(step * 1000);
		const g1 = await got(), c1 = await cpu(), dt = (performance.now() - w0) / 1000;
		const lag = await Promise.all([...pages.values()].map((p) => p.evaluate(() => (window as unknown as { benchLag: number[] }).benchLag).then(quantiles)));
		await lookAtProxy();
		const row: Step = { perPair: r, asked: r * pairs.length, carried: +mbit(g1 - g0, dt).toFixed(1), lateness: stats.lateness,
			pageLagP99: Math.max(...lag.map((q) => q.p99)), pageLagMax: Math.max(...lag.map((q) => q.max)),
			chromeCores: +((c1.chrome - c0.chrome) / dt).toFixed(2), benchCores: +((c1.bench - c0.bench) / dt).toFixed(2),
			benchLoopP99: Math.max(0, loopDelay.percentile(99) / 1e6 - LOOP_MS) };
		steps.push(row);
		const f = (x: number, w = 6) => x.toFixed(x < 10 ? 2 : 1).padStart(w);
		console.log(`  ${String(r).padStart(8)} ${String(row.asked).padStart(6)} ${f(row.carried, 8)}   ${f(row.lateness.p50, 12)} ${f(row.lateness.p99)} ${f(row.lateness.max)}` +
			`   ${f(row.pageLagP99, 8)}/${f(row.pageLagMax, 0).trim().padEnd(8)}  ${f(row.chromeCores)} ${f(row.benchCores)}  ${f(row.benchLoopP99, 8)}`);
	}
	const ok = steps.filter((x) => x.lateness.p99 < SAFE_P99_MS);
	const safe = ok.length ? Math.max(...ok.map((x) => x.carried)) : 0;
	console.log(`  safe rate: ${safe ? `${safe} Mbit/s aggregate carried with lateness p99 < ${SAFE_P99_MS} ms` : `none: lateness p99 ≥ ${SAFE_P99_MS} ms at every rate`}` +
		`; scenarios should stay under ${(safe / 2).toFixed(0)} Mbit/s`);
	if (opt['raw-burst']) {
		const ts = await pages.get(viewers[0].name)!.evaluate(() => (window as unknown as { rawTimes: number[][] }).rawTimes);
		if (opt.json) writeFileSync(`${opt.json}.burst`, JSON.stringify(ts));
		const d = ts.map(([a, b]) => b - a).sort((a, b) => a - b);
		const ws = await pages.get(sourceName)!.evaluate(() => (window as unknown as { rawWrites: number[] }).rawWrites);
		const wr = ts.slice(0, ws.length).map(([a], k) => ws[k] - a).sort((a, b) => a - b);
		console.log(`  JS finished writing each block after p50 ${wr[wr.length >> 1]} ms (min ${wr[0]}, max ${wr.at(-1)})`);
		console.log(`  burst ${opt['raw-burst']}: n=${d.length} p10 ${d[Math.floor(d.length * .1)]} p50 ${d[d.length >> 1]} p90 ${d[Math.floor(d.length * .9)]} ms`);
	}
	if (opt.frames) {
		const logs = Object.fromEntries(await Promise.all(specs.map(async (x) => [x.name, await pages.get(x.name)!.evaluate(async () => {
			const W = window as any; // eslint-disable-line @typescript-eslint/no-explicit-any
			const links = await Promise.all((W.traceLinks ?? []).map(async (l: { id: string; remote: string; pc: RTCPeerConnection }) => {
				let port: number | null = null, local: number | null = null;
				try { (await l.pc.getStats()).forEach((r: any, _k: unknown, m: any) => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') { port = m.get(r.remoteCandidateId)?.port ?? port; local = m.get(r.localCandidateId)?.port ?? local; } }); } catch { /* closed */ } // eslint-disable-line @typescript-eslint/no-explicit-any
				return { id: l.id, remote: l.remote, port, local };
			}));
			return { ...W.traceLog, links };
		}).catch(() => null)] as const)));
		writeFileSync(opt.frames, JSON.stringify({ goAt, logs }));
	}
	const valid = await validity();
	console.log(report(valid).join('\n'));
	if (opt.json) writeFileSync(opt.json, JSON.stringify({ options: opt, backend: opt.backend, calibrate: { pairs: pairs.length, rtt: specs[0].net.rtt, step, steps, safe }, validity: valid }, null, 1));
}

async function main() {
	if (impaired) {
		links = new LinkProxy();
		cleanup.push(() => links!.close());
		for (const s of specs) links.link(s.name, s.net, s.nat === 'symmetric');
	}
	console.log(['conditions', ...conditions()].join('\n'));
	if (!kernel) watchLoad();
	const browsers = await start();
	for (const s of specs) await peer(s, browsers.own.get(s.name) ?? browsers[s.machine]!);
	if (opt.calibrate) return calibrate();
	if (!opt.raw) for (const s of specs) await tell(s.name);
	/** --chat: the UTF-8 bytes of the messages' text. */
	let textBytes = 0;
	if (!opt.raw) {
		for (const s of specs) if (!waiting.has(s.name) && s.name !== chat?.peer) await openRoom(s);
		console.log(`  room links up: ${[...roomIn].join(' ')}`);
		if (chat) {
			textBytes = await writeChat(chat.n);
			if (!waiting.has(chat.peer)) {
				await openRoom(spec(chat.peer), chat.n);
				await until(`${chat.peer} holding the chat`, 60_000, async () => { if ((await chatSync(chat.peer, textBytes)).ms === null) throw new Error('not yet'); }).catch((e: Error) => console.log(`  ${e.message}`));
				console.log(`  ${syncLine(await chatSync(chat.peer, textBytes))}`);
			}
		}
		void controlLoop();
	}
	// Each page's timers as it has them: three setTimeout(10) in a row, and whether it says it is hidden (--hidden).
	for (const s of specs) {
		const t = await pages.get(s.name)!.evaluate(async () => {
			const t0 = performance.now();
			for (let k = 0; k < 3; k++) await new Promise((r) => setTimeout(r, 10));
			return { ms: Math.round(performance.now() - t0), state: document.visibilityState };
		});
		console.log(`  timers: ${s.name} ${t.state}, three setTimeout(10) took ${t.ms} ms`);
	}
	await measureFromNow();
	const t0 = performance.now(), now = () => (performance.now() - t0) / 1000, wall0 = Date.now();
	/** Each page's clock at t0: its isolations' times are on it. */
	const pageT0: Record<string, number> = Object.fromEntries(await Promise.all(specs.map(async (s) => [s.name, await pages.get(s.name)!.evaluate(() => performance.now())] as const)));
	/** When each viewer started joining, and finished. */
	const began: Record<string, number> = {}, joined: Record<string, number> = {};
	if (opt.raw) {
		for (const s of viewers) void pages.get(sourceName)!.evaluate(({ to, n, seconds }) => (window as unknown as Bench).raw.blast(to, n, seconds),
			{ to: s.name, n: Number(opt.pcs), seconds }).catch((e: Error) => console.error(`[${sourceName}→${s.name}] ${e.message}`));
	} else {
		// One after another, while the run is measured; one that can't join tries again, backing off as the session does.
		void (async () => {
			for (const s of viewers) {
				if (waiting.has(s.name)) continue;
				began[s.name] = now();
				for (let wait = 2000; !await join(s); wait = Math.min(10_000, wait * 2)) {
					if (stopping) return;
					console.log(`${now().toFixed(1)}s  ${s.name} could not join; again in ${wait / 1000}s`);
					await sleep(wait);
				}
				joined[s.name] = now();
				bootstrapped.add(s.name);
				if (bitrate) await play(s);
				console.log(`${now().toFixed(1)}s  ${s.name} joined in ${(joined[s.name] - began[s.name]).toFixed(1)}s (${convex.get(s.name)!.dials} bootstrap dials)`);
			}
		})().catch((e) => { if (!stopping) console.error(e); });
	}
	const samples: Sample[] = [];
	const done: Record<string, number> = {};
	const linkNow: Record<string, Net> = {};
	const left: Record<string, number> = {}, rejoined: Record<string, { at: number; before: number; after: number; ok: boolean; dials: number; joinS: number }> = {};
	let allDone: number | null = null;
	let prev = { t: performance.now(), peers: await sample() };
	const present = () => viewers.filter((s) => !gone.has(s.name));
	const alone = new Set<string>(); // viewers seen with no neighbour, since
	/** --raw: each association's Mbit/s received every second, by its id at the viewer: one per sample. */
	const perSecond: Record<string, { to: string; rates: number[] }> = {};
	while (now() < seconds + (opt.raw ? 2 : 0)) {
		await sleep(1000);
		void startTogether(); // whoever it waited for may have left
		await lookAtProxy();
		const at = { t: performance.now(), peers: await sample(prev.peers) }, dt = (at.t - prev.t) / 1000;
		const t = (at.t - t0) / 1000;
		samples.push({ t, peers: at.peers });
		if (opt.raw) for (const s of viewers) for (const [id, c] of Object.entries(at.peers[s.name].pcs ?? {})) {
			const x = perSecond[id] ??= { to: s.name, rates: Array<number>(samples.length - 1).fill(0) };
			x.rates.push(+mbit(Math.max(0, c.got - (prev.peers[s.name].pcs?.[id]?.got ?? 0)), dt).toFixed(2));
		}
		const cells = specs.map((s) => {
			const a = at.peers[s.name], b = prev.peers[s.name];
			if (gone.has(s.name)) return `${s.name} gone`;
			const down = mbit(Math.max(0, a.in - b.in), dt), up = mbit(Math.max(0, a.out - b.out), dt);
			if (!s.source && a.have >= 1 && !(s.name in done)) done[s.name] = t;
			const player = a.player ? ` ${a.player.started ? '' : a.player.ready ? 'ready ' : 'starting '}${a.player.stalling ? 'STALL ' : ''}buf ${((a.player.pos - a.player.play) / (bitrate * 125_000)).toFixed(0)}s` : '';
			return `${s.name}${s.source ? '' : ` ↓${down.toFixed(0).padStart(3)}`} ↑${up.toFixed(0).padStart(3)}${opt.raw ? '' : `${s.source ? '' : ` ${(a.have * 100).toFixed(0).padStart(3)}%`} n${a.neighbours}`}${player}`;
		});
		console.log(`${t.toFixed(0).padStart(4)}s  ${cells.join(' | ')}${impaired ? `  [proxy fwd ${stats.forwarded} drop ${stats.dropped} queue ${stats.queued}${stats.blocked ? ` blocked ${stats.blocked}` : ''}]` : ''}`);
		for (const s of viewers) if (bootstrapped.has(s.name) && !gone.has(s.name)) {
			const n = at.peers[s.name].neighbours;
			if (!n && !alone.has(s.name)) { alone.add(s.name); console.log(`${t.toFixed(0).padStart(4)}s  ${s.name} has no neighbour`); }
			else if (n && alone.delete(s.name)) console.log(`${t.toFixed(0).padStart(4)}s  ${s.name} has a neighbour again`);
		}
		if (opt.trace) for (const s of specs) if (!gone.has(s.name)) console.log(`        ${s.name}: ${await trace(s.name)}`);
		if (opt.check && Math.round(t) % 2 === 0 && !gone.has(sourceName)) console.log(`        ${await check(t)}`);
		prev = at;
		if (opt.raw) continue;
		if (allDone === null && present().every((s) => s.name in done)) allDone = t;
		// Churn: peers that leave at a share of the film, and peers that close and make their swarm again.
		for (const [name, percent] of leaves) {
			if (gone.has(name)) continue;
			const share = spec(name).source ? present().reduce((n, s) => n + at.peers[s.name].have, 0) / Math.max(1, present().length) : at.peers[name].have;
			if (share * 100 < percent) continue;
			gone.add(name);
			left[name] = t;
			await pages.get(name)!.evaluate(() => { const w = window as unknown as Bench; w.swarm.close(); w.room?.links.close(); if (w.player) w.player.gone = true; });
			roomIn.delete(name);
			for (const s of specs) if (!gone.has(s.name)) await tell(s.name);
			console.log(`${t.toFixed(1)}s  ${name} left at ${(share * 100).toFixed(0)}%; the others hold ${(await union() * 100).toFixed(0)}% of the film between them`);
		}
		for (const [name, when] of arrivals) {
			if (!waiting.has(name) || t < when) continue;
			waiting.delete(name);
			for (const s of specs) if (!gone.has(s.name) && !waiting.has(s.name)) await tell(s.name);
			const s = spec(name);
			began[name] = now();
			console.log(`${t.toFixed(1)}s  ${name} arrives`);
			void (async () => {
				await openRoom(s, chat?.peer === name ? chat.n : 0);
				for (let wait = 2000; !await join(s, true); wait = Math.min(10_000, wait * 2)) { if (stopping) return; await sleep(wait); }
				joined[name] = now();
				bootstrapped.add(name);
				if (bitrate) await play(s);
			})().catch((e) => { if (!stopping) console.error(e); });
		}
		for (const w of swings) {
			if (w.done || t < w.at) continue;
			w.done = true;
			for (const name of w.who) {
				const s = spec(name);
				if (w.to === 'back') linkNow[name] = { ...s.net };
				else if (w.to === 'out') linkNow[name] = { ...(linkNow[name] ?? s.net), loss: 200 };
				else linkNow[name] = net(w.to, linkNow[name] ?? s.net).net;
				links!.link(name, linkNow[name], s.nat === 'symmetric');
				if (linkNow[name].loss === 200) cut.add(name); else cut.delete(name);
			}
			console.log(`${t.toFixed(1)}s  swing ${w.who.join(',')}: ${w.to}`);
		}
		for (const k of sticks) {
			if (k.done || t < k.at || goAt === null) continue;
			k.done = true;
			await pages.get(k.who)?.evaluate(() => (window as unknown as Bench).playerStick?.()).catch(() => {});
			console.log(`${t.toFixed(1)}s  ${k.who}'s video sticks`);
		}
		for (const k of seeks) {
			if (k.done || t < k.at || goAt === null) continue;
			k.done = true;
			room = { pos: k.pos, at: Date.now() };
			const r = room;
			await Promise.all(present().filter((s) => s.name in joined && !waiting.has(s.name)).map((s) => pages.get(s.name)!.evaluate((x) => (window as unknown as Bench).playerSeek?.(x), r).catch(() => {})));
			console.log(`${t.toFixed(1)}s  the room jumps to ${k.pos} s`);
		}
		for (const [name, when] of rejoins) {
			if (name in rejoined || gone.has(name) || t < when) continue;
			const s = spec(name), before = at.peers[name].have, dials = convex.get(name)!.dials;
			const after = await pages.get(name)!.evaluate(async () => { const w = window as unknown as Bench; await w.make(); return w.swarm.progress(); });
			await tell(name);
			const start = now(), ok = s.source || await join(s, true);
			rejoined[name] = { at: t, before, after, ok, dials: convex.get(name)!.dials - dials, joinS: now() - start };
			console.log(`${now().toFixed(1)}s  ${name} rejoined: ${(before * 100).toFixed(0)}% before, ${(after * 100).toFixed(0)}% from its cache, ` +
				`join ${ok ? 'ok' : 'FAILED'} in ${rejoined[name].joinS.toFixed(1)}s, ${rejoined[name].dials} bootstrap dials`);
		}
		const finished = present().every((s) => s.name in done);
		if (finished && (!bitrate || present().every((s) => (at.peers[s.name].player?.play ?? 0) >= SIZE))) break;
	}
	const { latency: control, applied } = opt.raw ? { latency: {}, applied: {} } : await controlResults(), sync = chat && await chatSync(chat.peer, textBytes);
	const last = samples.at(-1)!, end = last.t, busy = allDone ?? end, b = bound();
	const startInfo: { began: typeof began; joined: typeof joined; bounds: typeof b; sourceUse?: { until: number; mbit: number; share: number | null }; endBuffer?: { min: number; each: number[] } } = { began, joined, bounds: b };
	console.log(['\nsummary', ...conditions()].join('\n'));
	// Each time a viewer was left with no neighbour: when (s into the run), and how long until it had one again.
	const iso: Record<string, { at: number; s: number | null }[]> = {};
	for (const s of viewers) {
		const xs = gone.has(s.name) ? [] : await pages.get(s.name)!.evaluate(() => (window as unknown as Bench).isolations ?? []).catch((): Isolation[] => []);
		iso[s.name] = xs.map((x) => ({ at: +((x.at - pageT0[s.name]) / 1000).toFixed(1), s: x.back === null ? null : +((x.back - x.at) / 1000).toFixed(1) }));
	}
	const summary = specs.map((s) => {
		// Averaged from when it started joining, connecting included; upload while anyone still downloads.
		const p = last.peers[s.name], from = began[s.name] ?? 0, span = (done[s.name] ?? left[s.name] ?? end) - from;
		const upSpan = Math.min(busy, left[s.name] ?? busy) - (s.source ? 0 : from);
		const up = mbit(p.out, upSpan), c = convex.get(s.name)!;
		const k = viewers.indexOf(s), tStar = k >= 0 && bitrate ? b.star[k] : null, tOpt = k >= 0 && bitrate ? b.opt : null;
		const startup = p.player?.ready && s.name in joined ? joined[s.name] - began[s.name] + p.player.startup : null;
		const row = { peer: s.name, machine: s.machine, source: s.source, nat: s.nat, cap: s.net.up || null,
			mbit: s.source ? null : +mbit(p.in, span).toFixed(1), complete: done[s.name] ?? null, have: +p.have.toFixed(3),
			duplicated: p.in ? +(p.dup / p.in * 100).toFixed(1) : 0, upMbit: +up.toFixed(1), upShare: s.net.up ? +(up / s.net.up * 100).toFixed(0) : null,
			convex: c, controlP95: control[s.name]?.p95 ?? null, control: control[s.name] ?? null, neighbours: p.neighbours, stallLanes: p.lanes, stallDrops: p.drops, left: left[s.name] ?? null, rejoined: rejoined[s.name] ?? null,
			...(iso[s.name] && { isolated: iso[s.name] }),
			...(p.player && { startup: startup === null ? null : +startup.toFixed(1), joinS: +(joined[s.name] - began[s.name]).toFixed(1),
				metaS: p.player.meta < 0 ? null : +(joined[s.name] - began[s.name] + p.player.meta).toFixed(1),
				syncs: p.player.syncs, lag: +p.player.lag.toFixed(1), stalls: p.player.stalls, stalled: +p.player.stalled.toFixed(1),
				watching: +p.player.watching.toFixed(1), catching: +p.player.catching.toFixed(1), seeking: +p.player.seeking.toFixed(1), skipped: +(p.player.skipped + p.player.skipping).toFixed(1), catchUps: p.player.catchUps, restarts: p.player.restarts, played: +(p.player.time - p.player.t0Pos).toFixed(1), tStar, tOpt,
				vsStar: tStar === null ? null : ratio(startup, tStar), vsOpt: tOpt === null ? null : ratio(startup, tOpt) }) };
		const x = (r: number | null | undefined) => (r == null ? 'n/a' : `${r.toFixed(2)}×`);
		const state = s.source ? 'source' : row.complete ? `complete ${row.complete.toFixed(0)}s` : `${(p.have * 100).toFixed(0)}% at end`;
		console.log(`  ${s.name.padEnd(6)} ${s.source ? ''.padStart(13) : `${String(row.mbit).padStart(6)} Mbit/s`} ${state.padEnd(13)} (${row.duplicated}% twice)` +
			`  up ${row.upMbit} Mbit/s${row.upShare !== null ? ` (${row.upShare}% of ${s.net.up})` : ''}` +
			`  convex ${c.sent} sent, ${c.dials} dials (${c.onDials} signals), ${c.joins} joins, ${c.room} room signals  stall-closed lanes ${p.lanes}, neighbours dropped ${p.drops}` +
			(p.player ? `  player: played ${row.played}s, ${row.stalled}s stalled (${row.stalls} stalls), ${row.catching}s catching up (${row.catchUps} catch-ups, ${row.restarts} restarts), skipped ${row.skipped}s, startup ${row.startup === null ? 'never' : `${row.startup}s`} (join ${row.joinS}s, meta ${row.metaS ?? 'never'}${row.metaS === null ? '' : 's'}) = ` +
				`${x(row.vsStar)} T_star ${tStar?.toFixed(1)}s, ${x(row.vsOpt)} T* ${tOpt?.toFixed(1)}s` : '') +
			(row.left !== null ? `  left ${row.left.toFixed(0)}s` : '') +
			(iso[s.name]?.length ? `  isolated ${iso[s.name].map((x) => `at ${x.at}s, ${x.s === null ? 'no neighbour since' : `a neighbour again after ${x.s}s`}`).join('; ')}` : ''));
		return row;
	});
	// Neighbours lost to a failure in transfer, with their lanes' state then: what a drop looked like at each end.
	for (const s of specs) if (!gone.has(s.name)) {
		const lost = await pages.get(s.name)!.evaluate(() => (window as unknown as Bench).swarm.lost ?? []).catch(() => []);
		for (const x of lost) console.log(`  ${s.name.padEnd(6)} lost ${JSON.stringify(x)}`);
	}
	// What the source sent each neighbour: all of it, on the lanes still open, and its start tiers' frames (split).
	if (!gone.has(sourceName)) {
		const by = await pages.get(sourceName)!.evaluate(() => {
			const sw = (window as unknown as Bench).swarm, out: Record<string, [number, number]> = {};
			for (const [id, n] of sw.neighbours ?? []) out[id] = [n.lanes.reduce((k, l) => k + l.link.bytesOut, 0), sw.split?.sent[id] ?? 0];
			return out;
		}).catch(() => ({}));
		console.log(`  ${sourceName.padEnd(6)} sent: ${Object.entries(by).map(([id, [all, start]]) => `${id} ${(all / 2 ** 20).toFixed(1)}M (start tiers ${(start / 2 ** 20).toFixed(1)}M)`).join(', ')}`);
	}
	// Extra critical or critical blocks taken off a forwarder still fetching them, and where the start buffer came from.
	for (const s of viewers) if (!gone.has(s.name)) {
		const x = await pages.get(s.name)!.evaluate(() => { const sw = (window as unknown as Bench).swarm; return sw.waits ? { waits: sw.waits, from: sw.startFrom ?? {} } : null; }).catch(() => null);
		if (x) console.log(`  ${s.name.padEnd(6)} moved ${x.waits.moves}, hedged ${x.waits.hedges} off forwarders' own fetches, ${x.waits.quiet ?? 0} unheard; start buffer from ${Object.entries(x.from).map(([k, v]) => `${k} ${(v / 2 ** 20).toFixed(1)}M`).join(', ')}`);
	}
	// Each holder's timing as each viewer measured it (mean m and deviation v of how late against expected, samples n),
	// whether it is learned at all (--fixed-timers: fixed), and every ask by why (timeout: hedges and moves timed by it).
	for (const s of viewers) if (!gone.has(s.name)) {
		const x = await pages.get(s.name)!.evaluate(() => {
			const sw = (window as unknown as Bench).swarm, out: Record<string, [number, number, number] | null> = {};
			let fixed = false;
			for (const [id, n] of sw.neighbours ?? []) {
				const m = n as unknown as { timing: { m: number; v: number; n: number } | null; sample?: { fixed?: boolean } };
				out[id] = m.timing && [m.timing.m, m.timing.v, m.timing.n];
				fixed ||= !!m.sample?.fixed;
			}
			return sw.askedBy ? { out, fixed, by: sw.askedBy } : null;
		}).catch(() => null);
		if (x) console.log(`  ${s.name.padEnd(6)} timing${x.fixed ? ' (fixed timers)' : ''}: ${Object.entries(x.out).map(([id, t]) => `${id} ${t ? `m ${t[0].toFixed(2)} v ${t[1].toFixed(2)} n ${t[2]}` : '–'}`).join(', ')}; asks by: ${Object.entries(x.by).map(([k, v]) => `${k} ${v}`).join(', ')}`);
	}
	// Start blocks: how long each waited at the holder first asked for it, and how long until it was whole.
	const queue: Record<string, unknown> = {};
	for (const s of viewers) if (!gone.has(s.name)) {
		const log = await pages.get(s.name)!.evaluate(() => (window as unknown as Bench).queueLog ?? null).catch(() => null);
		if (log) console.log(`  ${s.name.padEnd(6)} start blocks: ${queueLine(queue[s.name] = queueStats(log, sourceName))}`);
	}
	// What brought the bytes that came twice: the reason of the later ask of each block.
	for (const s of viewers) if (!gone.has(s.name)) {
		const by = await pages.get(s.name)!.evaluate(() => (window as unknown as Bench).swarm.dupBy ?? null).catch(() => null);
		if (by && Object.keys(by).length) console.log(`  ${s.name.padEnd(6)} twice by: ${Object.entries(by).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${(v / 2 ** 20).toFixed(1)}M`).join(', ')}`);
	}
	if (!opt.raw) {
		// The source's upload while viewers still lacked what only it had: until the first one completed.
		const first = Math.min(...viewers.map((s) => done[s.name] ?? Infinity));
		const k = samples.findIndex((x) => x.t >= first), at = samples[k === -1 ? samples.length - 1 : k];
		const cap = spec(sourceName).net.up, up = mbit(at.peers[sourceName].out, at.t);
		console.log(`  source upload until the first viewer completed (${at.t.toFixed(0)}s): ${up.toFixed(1)} Mbit/s${cap ? ` (${(up / cap * 100).toFixed(0)}% of ${cap})` : ''}`);
		// And while the start buffers filled: until every viewer's player started.
		if (!opt.raw) {
			// How many viewers the source began sending each video block: one copy, passed on by the viewers, is the mesh working.
			const given = await pages.get(sourceName)!.evaluate(() => [...((window as unknown as Bench).swarm as unknown as { copies: Map<string, Set<string>> }).copies.entries()].filter(([k]) => k.startsWith('1:')).map(([, v]) => v.size)).catch(() => [] as number[]);
			const copies: Record<number, number> = {};
			for (const k of given) copies[k] = (copies[k] ?? 0) + 1;
			console.log(`  source gave ${given.length} video blocks, to this many viewers: ${Object.entries(copies).map(([k, v]) => `${k}: ${v}`).join(', ')} (mean ${(given.reduce((a, k) => a + k, 0) / (given.length || 1)).toFixed(2)})`);
			// Seconds of film each viewer held without a gap from its playhead when the run ended (can saturate, at what it has asked for).
			const held = await Promise.all(viewers.filter((v) => !gone.has(v.name)).map((v) => pages.get(v.name)!.evaluate(() => ((window as unknown as Bench).swarm.telemetry?.() as { buffer?: number } | undefined)?.buffer ?? 0).catch(() => 0)));
			if (held.length) startInfo.endBuffer = { min: +Math.min(...held).toFixed(1), each: held.map((x) => +x.toFixed(1)) };
			if (held.length) console.log(`  buffer at the end: least ${startInfo.endBuffer!.min} s (${startInfo.endBuffer!.each.join(' ')})`);
		}
		if (goAt === null) console.log('  never started together: not every viewer got the start buffer');
		else console.log(`  started together at ${((goAt - wall0) / 1000).toFixed(1)} s`);
		const v = controlVerdict(control, specs.filter((s) => !gone.has(s.name) && !waiting.has(s.name)).map((s) => s.name), START_DELAY + CONTROL_MARGIN_MS);
		console.log(`  control over room links: ${published.length} playbacks, one every ${CONTROL_MS / 1000} s while playing; p95 ms ` +
			`${Object.entries(control).map(([n, x]) => `${n} ${x.p95 ?? 'missed'} (n ${x.n}${x.missed ? `, ${x.missed} never applied` : ''})`).join(', ') || 'none'}` +
			`${v.worst ? `; worst ${v.worst.peer} ${v.worst.p95 ?? 'missed'} (n ${v.worst.n})` : ''} against ${START_DELAY + CONTROL_MARGIN_MS}: ${v.pass ? 'pass' : `FAIL (${v.reasons.join('; ')})`}`);
		if (sync) console.log(`  ${syncLine(sync)}`);
		const all = samples.find((x) => viewers.every((v) => x.peers[v.name].player?.started));
		if (all && bitrate) {
			const use = mbit(all.peers[sourceName].out, all.t);
			startInfo.sourceUse = { until: +all.t.toFixed(1), mbit: +use.toFixed(1), share: cap ? +(use / cap).toFixed(3) : null };
			console.log(`  source upload until every viewer started (${all.t.toFixed(0)}s): ${use.toFixed(1)} Mbit/s${cap ? ` (${(use / cap * 100).toFixed(0)}% of ${cap})` : ''}`);
		}
	}
	// --raw: each association's mean rate over RAW_WINDOW (a run shorter than its start: the whole run), the ICE pair its
	// viewer selected, and the ones starving beside the others.
	let raw: { associations: Record<string, { to: string; mbit: number; perSecond: number[]; pair: string | null }>; starving: string[] } | undefined;
	if (opt.raw) {
		const hi = Math.min(RAW_WINDOW[1], seconds), lo = RAW_WINDOW[0] < hi ? RAW_WINDOW[0] : 0;
		const pairs: Record<string, string | null> = Object.assign({}, ...await Promise.all(viewers.map((s) => pages.get(s.name)!.evaluate(async () => {
			const out: Record<string, string | null> = {};
			for (const [id, pc] of (window as unknown as Bench).raw.pcs) {
				const r = await pc.getStats();
				let pair: string | null = null;
				r.forEach((x) => {
					if (pair || x.type !== 'candidate-pair' || !x.nominated || x.state !== 'succeeded') return;
					// Chrome gives a peer-reflexive candidate's address as '': its type stands in for it.
					const l = r.get(x.localCandidateId), m = r.get(x.remoteCandidateId), at = (c?: Record<string, string>) => `${c?.address || c?.ip || c?.candidateType}:${c?.port}`;
					pair = `${at(l)}→${at(m)}`;
				});
				out[id] = pair;
			}
			return out;
		}).catch(() => ({})))));
		const associations = Object.fromEntries(Object.entries(perSecond).map(([id, x]) => {
			const inWindow = x.rates.filter((_, k) => samples[k].t - 0.5 >= lo && samples[k].t - 0.5 < hi);
			const mean = inWindow.length ? inWindow.reduce((a, b) => a + b, 0) / inWindow.length : 0;
			return [id, { to: x.to, mbit: +mean.toFixed(1), perSecond: x.rates, pair: pairs[id] ?? null }];
		}));
		raw = { associations, starving: starving(Object.fromEntries(Object.entries(associations).map(([id, a]) => [id, a.mbit]))) };
		console.log(`  raw associations (Mbit/s, ${lo}–${hi} s): ${Object.entries(associations).map(([id, a]) => `${sourceName}→${id} ${a.mbit}`).join(', ')}; ` +
			`starving: ${raw.starving.join(', ') || 'none'}`);
		console.log(`  raw pairs: ${Object.entries(associations).map(([id, a]) => `${id} ${a.pair ?? 'none'}`).join(', ')}`);
	}
	// The kernel backend has no proxy: its router blocks symmetric pairs (fixture-net.ts), so there is nothing counted here.
	for (const [a, b, blocked] of stats.pairs) console.log(`  symmetric pair ${a}-${b}: proxy blocked ${blocked} packets`);
	if (opt['raw-burst']) {
		const ts = await pages.get(viewers[0].name)!.evaluate(() => (window as unknown as { rawTimes: number[][] }).rawTimes);
		if (opt.json) writeFileSync(`${opt.json}.burst`, JSON.stringify(ts));
		const d = ts.map(([a, b]) => b - a).sort((a, b) => a - b);
		const ws = await pages.get(sourceName)!.evaluate(() => (window as unknown as { rawWrites: number[] }).rawWrites);
		const wr = ts.slice(0, ws.length).map(([a], k) => ws[k] - a).sort((a, b) => a - b);
		console.log(`  JS finished writing each block after p50 ${wr[wr.length >> 1]} ms (min ${wr[0]}, max ${wr.at(-1)})`);
		console.log(`  burst ${opt['raw-burst']}: n=${d.length} p10 ${d[Math.floor(d.length * .1)]} p50 ${d[d.length >> 1]} p90 ${d[Math.floor(d.length * .9)]} ms`);
	}
	if (opt.frames) {
		const logs = Object.fromEntries(await Promise.all(specs.map(async (x) => [x.name, await pages.get(x.name)!.evaluate(async () => {
			const W = window as any; // eslint-disable-line @typescript-eslint/no-explicit-any
			const links = await Promise.all((W.traceLinks ?? []).map(async (l: { id: string; remote: string; pc: RTCPeerConnection }) => {
				let port: number | null = null, local: number | null = null;
				try { (await l.pc.getStats()).forEach((r: any, _k: unknown, m: any) => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') { port = m.get(r.remoteCandidateId)?.port ?? port; local = m.get(r.localCandidateId)?.port ?? local; } }); } catch { /* closed */ } // eslint-disable-line @typescript-eslint/no-explicit-any
				return { id: l.id, remote: l.remote, port, local };
			}));
			return { ...W.traceLog, links };
		}).catch(() => null)] as const)));
		writeFileSync(opt.frames, JSON.stringify({ goAt, logs }));
	}
	const valid = await validity();
	console.log(report(valid).join('\n'));
	const lanes = opt['lane-stats'] ? Object.fromEntries(await Promise.all(specs.filter((s) => !gone.has(s.name)).map(async (s) =>
		[s.name, { t0: pageT0[s.name], links: await pages.get(s.name)!.evaluate(() => (window as unknown as Bench).laneStats ?? {}).catch(() => ({})) }] as const))) : undefined;
	if (opt.json) writeFileSync(opt.json, JSON.stringify({ options: opt, backend: opt.backend, specs, groupStart: goAt === null ? null : +((goAt - wall0) / 1000).toFixed(1), summary, start: startInfo, queue, validity: valid,
		...(!opt.raw && { controlEvery: CONTROL_MS, published, applied }), ...(sync && { chatSync: sync }), samples, proxy: stats, ...(!kernel && { between: stats.pairs }), checks, raw,
		...(lanes && { lanes, benchT0: +((t0 - benchStart) / 1000).toFixed(3), sockets: Object.fromEntries(sockets) }) }, null, 1));
}

setTimeout(() => { console.error('bench timed out'); void shutdown().then(() => process.exit(2)); }, (Number(opt.seconds) + (chat ? 240 : 120)) * 1000).unref();
main().then(shutdown, async (e) => { console.error(e); await shutdown(); process.exit(1); });
