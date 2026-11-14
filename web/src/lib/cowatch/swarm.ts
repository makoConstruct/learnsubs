import { filmType, JOIN_BUFFER } from '../../../convex/cowatchRules';
import { Pieces } from './pieces';
import { CARD_MS, cardMessages, cardOf, Cards, type CardSelf } from './cards';
import { lanesFor, Neighbour, nextFrame, Unavailable, type Lane, type NeighbourHost } from './neighbour';
import { leastUseful, limitCapacity, natClass, neighbourLimit, Overlay, type Nat } from './overlay';
import { Head, type Index } from './head';
import type { Range } from './meta';
import { buffered, linkTelemetry, type Telemetry } from './telemetry';
import { tuning } from './pace';
import { choose, CRITICAL, eec, heldByViewer, LATER, laterOrder, nearHead, order, SOON, EXTRA_CRITICAL, extraCriticalRead, weight, windows, type Priority } from './picker';
import { bitmap, BLOCK, blockKey, details, matches, MAX_PIECES, message, META, pexes, PIECE, VIDEO, type Details, type Expected, type Hello, type Msg } from './protocol';
import { hedge, MAX_MOVES, prior, reroute, started, type Asked, type Holding, type Pending, type Plan, type Why } from './scheduler';
import { Drr, targets, type Want } from './share';
import { waitFor, waitForPieces } from './wait';
import { Dialler, type About, type Group, type How } from './dialler';
import { CHANNEL, Link, type FrameView } from './transport';
import { ConnectionError, DEFAULT_ICE, failure, FRAME, HEADER, within, type Diagnostic, type Failure, type Ice, type Signal, type SignalBody, type Stage } from './webrtc';
export type { Signal } from './webrtc';

/** The film and the learnsub travel peer to peer, through a mesh: each peer keeps a few neighbours (more if it can
 * give more), trades pieces with all of them, and passes on what it hears of the others. Both are cut into 1 MiB
 * pieces, and pieces into BLOCKs; a peer asks for each block the neighbour best placed to send it, of those that have
 * the piece or are fetching it (a block of a piece on its way is sent on as soon as it has come).
 *
 * Every link is made by a dialler (dialler.ts), and a film's signals go by the session. A peer's way in (`join`) goes
 * over room links, else through Convex. Through it the peer learns the mesh by peer exchange (`pex`), and dials the
 * rest over room links only: a further neighbour never costs a Convex call. A neighbour's further lanes are signalled
 * over its first (neighbour.ts).
 *
 * Every peer fetches the whole film, from where its video is reading on (then wrapping round to the start): what the
 * video waits for first, then the next seconds, the next minute, and the rest rarest first (picker.ts). It sends, over
 * all its links, extra critical blocks before others.
 *
 * Either endpoint may create the WebRTC offer, independently of who dialled. STUN only: pairs that can't connect
 * directly get the film through other peers. */

export { PIECE, BLOCK, META, VIDEO, message, matches, details, type Details, type Expected } from './protocol';
const AHEAD_IN_MEMORY = 96; // without disk to keep pieces on, how far ahead of its video a peer fetches
const DEFER_START_MS = 3000; // nothing plays yet: a first piece another viewer should bring is left this long to it
const DEFER_MS = 1000, DEFER_EXTRA_MS = 300; // how long a block another viewer should bring is left to it, once it is due within seconds, and once the video waits for it (defers)
const FLOWING_MS = 500; // a link waiting for room whose queue hasn't fallen for this long doesn't hold back the others' blocks
const UNHEARD_MS = 5000; // an extra critical or critical ask of which nothing has come is asked elsewhere after at least this
const START_READ = 2; // pieces from the head the video's reads are extra critical while it buffers to start: its first frame
const FIRST_HOLD_MS = 1000; // how long a block holds back what is less wanted, before the uplink's rate is known
const SEND_SLOTS = 4; // blocks an uplink sends at once: past a few, its associations only overflow its queue and back off together
const PUMP_MS = 10;
const OUTRANK_MS = 5; // which lane may send is worked out at most this often
const SPLIT_MS = 250; // ... and the targets its saturated uplink is shared by; a round of them is this long at its upload
const TICK_MS = 200; // lanes measured, quiet blocks hedged, missing ones asked for
const BEAT_MS = 250; // have and fetching go out at most this often; the slower timers count these
const SECOND = 4, PEX = 20, REFRESH = 120; // ... in beats: dials and upload measured; peer exchange; the least useful neighbour dropped
const CARD = CARD_MS / BEAT_MS; // ... this peer's card written, and new cards passed on
const HELLO_MS = 3000; // the other end's hello comes this soon after the channel opens
const NAT_MS = 3000; // candidates gathered this long to tell this peer's NAT
const LEAVE_MS = 1000; // a complete neighbour let go closes after this: its last word, this peer's entry, gets there first
const DUPLICATE_MS = 3000; // a relayed link replaced by a direct one closes after this: the other end takes the new one too meanwhile
const CAPACITY_S = 10; // upload averaged over this, for capacity
const SPARE_TICKS = 10; // ... and send queues sampled this many ticks back, for spare
const WANT_MS = 5000; // upload under 90% of capacity this long, while others lack pieces this peer has: it wants neighbours
const DIRECT_MS = 30_000, DIRECT_MAX_MS = 5 * 60_000; // a relayed neighbour is tried directly after this, doubling up to the max
const REST_MS = 10_000; // a peer that was full, or was dropped to make room, isn't dialled as a further neighbour again for this long; one dropped isn't taken back either
// Failures that mean a pair can't connect. Not `answer`: a relayed offer that got none may only have been lost on the way.
const UNREACHABLE: readonly Stage[] = ['ice', 'channel'];
const ENTRY_STALE_MS = 60_000; // a peer's entry not heard of for this long is forgotten: it left, or nobody reaches it
const SOURCE_MS = 2000, SOURCE_MAX_MS = 10_000; // the source dialled back through Convex after this, doubling up to the max

type Bytes = Uint8Array<ArrayBuffer>;
/** A read of the film that waits for a piece: the piece on its way it is counted on (`on`), until it has it or is given up (`left`). */
type Reader = { on: Pending | null; left: boolean };
/** A peer's place, for piece `i`, in who fetches a piece two viewers both fetch (defers): a hash of both, so it differs
 * from piece to piece. */
export const rank = (id: string, i: number) => {
	let x = Math.imul(i + 1, 0x9e3779b1);
	for (let k = 0; k < id.length; k++) x = Math.imul(x ^ id.charCodeAt(k), 16777619);
	return (x ^ (x >>> 15)) >>> 0;
};
const same = (a: Details, b: Details) => JSON.stringify([a.sizes, a.video.type]) === JSON.stringify([b.sizes, b.video.type]);

export class Swarm {
	/** The film's details: the source's, the piece cache's, or the first neighbour's. */
	welcome: Details | null;
	nat: Nat = 'unknown';
	/** Test hooks: this peer's NAT class, and its neighbour limit. */
	forceNat?: Nat;
	forceLimit?: number;
	onchange: () => void = () => {};
	/** The last neighbour closed. */
	onisolated: () => void = () => {};
	ondiagnostic: (d: Diagnostic, remote: string) => void = () => {};
	/** Who it is to the room, who the room has, and its STUN probe: while null it writes no card and takes none. */
	self: CardSelf | null = null;
	readonly diagnostics = new Map<string, Diagnostic>();
	lastFailure: Failure | null = null;
	/** A piece of the film arrived. */
	onpiece: () => void = () => {};
	/** Bytes of frames received, over every lane. */
	downloaded = 0;
	/** Of the bytes received, those that came twice: a block asked for on a second lane arriving on both. */
	duplicated = 0;
	/** ... by the reason of the block's later ask (scheduler.ts Why), or `late`: on a lane its ask had been dropped from;
	 * `:start` while buffering to start. */
	readonly dupBy: Record<string, number> = {};
	/** Further lanes closed as stuck, and neighbours given up on as silent. */
	readonly stalls = { lanes: 0, neighbours: 0 };
	/** Neighbours lost to a failure in transfer, with their lanes' state then (the latest 20; a diagnostic). */
	readonly lost: Record<string, unknown>[] = [];
	/** Extra critical or critical blocks asked again of a holder that has them, instead of waiting on another's own fetch:
	 * moved (nothing of them had come), or hedged once (some had). */
	readonly waits = { moves: 0, hedges: 0, quiet: 0 };
	/** Bytes of the film received while buffering to start, by the neighbour that sent them. */
	readonly startFrom: Record<string, number> = {};
	readonly ready: Promise<void>;
	private peers = new Map<string, Neighbour>();
	private overlay: Overlay;
	private host: NeighbourHost;
	private links = new Map<string, Link>();
	private inboxes = new WeakMap<Link, unknown[]>(); // what a first link has said and nobody has read yet
	private dialler: Dialler; // makes its links to other peers (dialler.ts); a neighbour's further lanes are that neighbour's
	private dialling = new Map<string, number>(); // this peer's dials under way to each peer
	private directs = new Map<string, { at: number; wait: number; busy: boolean; tries: number }>(); // relayed neighbours' next try at a direct link
	private rests = new Map<string, { until: number; letGo: boolean }>(); // until when each peer isn't dialled through the mesh
	private leaving = new Set<string>(); // complete neighbours being let go (leaveSeeds)
	private greetings = new Map<Link, Promise<Neighbour>>(); // the hellos under way, one a link, whichever end dialled
	private accepting = 0; // ... that count towards the neighbour limit
	private greeting = new Set<() => void>(); // hellos waiting for the film's details
	private learning: Promise<void> | undefined;
	private store: Pieces;
	private loaded = false; // the pieces already on disk are known
	private described = false;
	private pending = new Map<string, Pending>();
	private done: [number, number][] = []; // pieces completed here, in order
	private lately = new Map<string, Asked[][]>(); // the asks of pieces completed lately, for dupBy
	private blocks: [number, number, number][] = []; // blocks completed here since the last beat, of pieces not yet whole
	private announced = 0; // ... of which every neighbour has been told
	private told = ''; // the fetching list last sent
	private at = 0; // the piece of the film this peer's video last read
	private head = new Head(); // the video's playhead, in seconds and in the film's bytes (anchored to its reads)
	// A Matroska film's Cues, from its meta: the pieces they are in, those held once, and whether the video has read them.
	private cues: { range: Range; pieces: number[]; held: Set<number>; read: boolean } | null = null;
	private readers = new Map<Pending, number>(); // the reads waiting on each piece on its way (read): one of them isn't let down from extra critical
	private starved = false; // the video waits for data while it should play
	private buffering = true; // ... and whether it is buffering to start (joining), not yet playing
	private seconds = 0; // the film's duration
	private tie = new Uint32Array(0); // this peer's order among pieces equally rare
	private lateOrder: { key: string; at: number; pieces: number[] } | null = null; // the later pieces in order (laterOrder) ...
	private lateChanged = false; // ... and whether what the neighbours have has changed since
	private people: { id: string; lag: number }[] = [];
	private relayBrought = false;
	private sourceId: string | null = null; // the room's source of this film, when the roster shows it online
	private redial = { at: 0, wait: SOURCE_MS, busy: false }; // dialling it back through Convex
	private copies = new Map<string, Set<string>>(); // the source: who it has begun sending each video block to
	private capacity = 0;
	/** What it can forward (design note §1): its upload over the last 2 s while saturated (`seen`, the latest such); while
	 * not, that, or what it sends if more, which is then only a lower bound (`min`). */
	private forward = { c: 0, min: true, seen: 0 };
	private spare = false;
	private saturated = false;
	private saturatedMs = 0; // how long, in all, its upload has been near its best rate
	private want = false;
	private samples: { at: number; up: number }[] = [];
	private idle: boolean[] = [];
	private full: boolean[] = []; // ... and whether its uplink was full (uplinkFull)
	private low = 0; // since when upload has been under 90% of capacity
	private given = new Map<string, number>(); // bytes each neighbour sent since the last refresh
	private out = new Map<Link, number>(); // bytes each lane had sent at the last refresh
	private gone = 0; // bytes sent on links since closed
	// outranked, as last worked out, and the neighbours with frames to send at each start tier (fair)
	private pumping: ReturnType<typeof setTimeout> | undefined;
	private upMark = { at: 0, bytes: 0 }; // its lanes' bytes sent, when last looked at
	private upBest = 0; // B/ms: the most its uplink has sent over a second
	private rank = { at: -Infinity, top: -1, wants: new Map<number, Set<string>>(), next: new Set<Link['asks'][number]>() };
	private tiers = new Map<number, { drr: Drr; key: string; at: number; quanta: Map<string, number>; held: boolean }>(); // by tier
	private startBytes = 0; // bytes of frames it needed received while buffering to start ...
	private rxSamples: { at: number; bytes: number }[] = []; // ... at each second, the last 2 s
	/** The split of its saturated uplink (fair), for the bench: its upload then, B/s; each neighbour's target at each
	 * start tier, and what they were worked out from (`inputs`, the latest); and the bytes of start-tier frames sent to
	 * each. `off` (the default): no split, everyone gets what it asks. It ships off: on the bench it gave no start gain
	 * (its capacities are demand-limited lower bounds, so it stays near even), and playing viewers, who report no rx,
	 * have no floor under it. The bench turns it on (--split). */
	/** Off: on the bench (S6 pre-ship), a slowly draining lane on a thin, lossy uplink kept every other link's lower
	 * tiers held while it drained, and uneven started 4 s later (49.0 s against 44.7 without it, 44.6 at db5c85c). */
	stallByDrain = false;
	readonly split = { off: true, saturated: false, U: 0, targets: {} as Record<number, Record<string, number>>, sent: {} as Record<string, number>, inputs: [] as Want[] };
	/** Whether a dial's signals to a peer go through Convex (`sure`: they're sent so): its descriptions then go whole
	 * (transport.ts). Lanes' never do. */
	throughConvex: (to: string, link: string, how: How) => boolean = () => false;
	/** A signed room signal that a neighbour sent over its film link (`carry` at its end): the room's. */
	onroom: (from: string, data: string) => void = () => {};
	/** Whether the session can signal `to` without Convex (over room links): only such a peer is dialled as a further
	 * neighbour. */
	reachable: (to: string) => boolean = () => true;
	private beats = 0;
	private cards = new Cards(); // its own telemetry card and the newest of each room peer's
	private cardBefore: Telemetry | null = null; // its telemetry at its previous card
	private timers: ReturnType<typeof setInterval>[] = [];
	private closed = false;

	/** One swarm per film put on. `me`: this peer's roster id. `source`: the file, on the peer that put it on. */
	constructor(
		readonly film: string,
		readonly me: string,
		/** The session's one path for a film's signals: over room links; for a `join`, else through Convex (session.svelte.ts
		 * sendFilmSignal). It rejects when it has no way it may use. */
		private signal: (to: string, s: Signal, how: How) => Promise<unknown>,
		private source: { meta: Bytes; file: File } | null,
		private ice: Ice = async () => DEFAULT_ICE,
		/** On a peer without the file: what the room says the film is. */
		private expected: Expected | null = null
	) {
		this.overlay = new Overlay(me);
		this.store = new Pieces(source ? null : film);
		this.store.onchange = () => { if (!this.closed) this.onpiece(); };
		this.welcome = source && { sizes: [source.meta.length, source.file.size], video: { type: filmType(source.file.type) } };
		this.dialler = new Dialler({
			me, channel: { label: CHANNEL, ordered: true },
			compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
			make: (remote, id, role, publish, relay) => this.connect(remote, id, role, relay, publish),
			send: (remote, id, s, how) => this.send(remote, { ...s, film: this.film, link: id } as Signal, how),
			throughConvex: (remote, id, how) => !how.extra && this.throughConvex(remote, id, how),
			answers: () => (this.closed ? 'ignore' : 'take'),
			opened: (link, about) => { void this.greet(link, about.mine, about).catch(() => {}); }
		});
		this.host = {
			connect: (remote, id, role, publish, relay) => this.connect(remote, id, role, relay, publish, true),
			frame: (n, lane, b) => this.frame(n, lane, b),
			message: (n, m) => this.message(n, m),
			view: (r, i, b, extraCritical, to) => this.view(r, i, b, extraCritical, to),
			ready: (r, i, b, f) => this.frameReady(r, i, b, f),
			copies: (r, i, b, to) => this.copiesOf(r, i, b, to),
			heard: () => this.soon(),
			giving: (r, i, b, to) => {
				if (!this.source) return;
				const key = blockKey(r, i, b), got = this.copies.get(key);
				if (got) got.add(to); else this.copies.set(key, new Set([to]));
			},
			none: (_n, lane, r, i, b) => {
				const p = this.pending.get(`${r}:${i}`);
				if (!p) return;
				p.asked[b] = p.asked[b].filter((a) => a.lane !== lane);
				this.pump();
			},
			changed: (pieces) => { this.lateChanged = true; this.recheck(pieces); },
			outranked: (link, p, ask) => this.outranked(link, p, ask),
			fair: (link, p) => this.fair(link, p),
			nudge: () => {
				this.rank.at = -Infinity; // what may send has changed: worked out afresh
				for (const n of this.peers.values()) n.nudge();
			},
			onclose: (n) => this.left(n),
			stalled: (what) => { this.stalls[what === 'lane' ? 'lanes' : 'neighbours']++; },
			lost: (by, state) => {
				this.lost.push({ by, at: Math.round(performance.now()), ...state });
				if (this.lost.length > 20) this.lost.shift();
			}
		};
		this.ready = this.restore();
		void this.gather();
		this.timers.push(setInterval(() => this.check(), TICK_MS), setInterval(() => this.beat(), BEAT_MS));
	}

	private async restore(): Promise<void> {
		await this.store.ready;
		if (this.closed) return;
		if (!this.source) {
			// A missing or malformed descriptor is not an available seed: the first hello brings fresh details.
			const d = details(await this.store.info());
			if (d && matches(d, this.expected)) {
				await this.store.validate(d.sizes, PIECE);
				this.welcome = d;
				this.described = true;
			}
		}
		if (this.closed) return;
		this.loaded = true;
		this.pump();
		this.onpiece();
	}

	/** This peer's NAT class, from its own candidates on a connection made only for that, against STUN: never the
	 * session's relays, which `ice` gives a peer whose mapping varies, and which would each open an allocation. */
	private async gather(): Promise<void> {
		let pc: RTCPeerConnection | undefined, timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const found: string[] = [], c = pc = new RTCPeerConnection(DEFAULT_ICE);
			const done = new Promise<void>((res) => {
				c.onicecandidate = (e) => { if (e.candidate) found.push(e.candidate.candidate); else res(); };
				timer = setTimeout(res, NAT_MS);
			});
			c.createDataChannel('nat');
			await c.setLocalDescription(await c.createOffer());
			await done;
			this.nat = natClass(found);
		} catch { /* it stays unknown */ } finally {
			clearTimeout(timer);
			pc?.close();
		}
	}
	private natNow(): Nat { return (this.nat = this.forceNat ?? this.nat); }
	private limit(): number { return this.forceLimit ?? neighbourLimit(limitCapacity(this.capacity, this.saturatedMs), this.natNow()); }

	get readyState(): boolean { return this.loaded; }
	get persistent(): boolean { return this.store.persistent; }
	get neighbours(): ReadonlyMap<string, Neighbour> { return this.peers; }
	/** Its neighbours as its links show them, and every peer's NAT class it has been told; `measure`: measure each
	 * neighbour's path again (a later call sees it). */
	telemetry(measure = false): Telemetry {
		const nats: Record<string, Nat> = {};
		for (const p of this.overlay.known()) if (p.id !== this.me) nats[p.id] = p.nat;
		// A neighbour plays where this peer does, shifted by the difference in how far each is behind the room.
		const lag = (id: string) => this.people.find((p) => p.id === id)?.lag ?? 0, at = this.head.seconds;
		const buffer = (from: number | null, has: (i: number) => boolean) => this.bufferAt(from, has);
		const links = [...this.peers.values()].map((n) => {
			if (measure) void n.link.measure();
			nats[n.id] = n.info.nat;
			return linkTelemetry(n.id, n.lanes.length ? n.lanes.map((l) => l.link) : [n.link],
				buffer(at === null ? null : at + lag(this.me) - lag(n.id), (i) => n.has(VIDEO, i)));
		});
		const own = buffer(at, (i) => !!this.source || this.store.has(`${VIDEO}:${i}`));
		return { at: performance.now(), links, nats, nat: this.natNow(), ...(own !== undefined && { buffer: own }), cards: this.cards.list(this.me) };
	}
	/** Seconds of video held without a gap from `from` by a peer whose pieces `has` says (telemetry.ts buffered). */
	private bufferAt(from: number | null, has: (i: number) => boolean): number | undefined {
		const size = this.welcome?.sizes[VIDEO] ?? 0;
		if (from === null || !size || !(this.seconds > 0)) return undefined;
		return buffered({ from: Math.max(0, from), duration: this.seconds, count: this.count(VIDEO), piece: PIECE, has,
			byteAt: (s) => this.head.byte(this.seconds, size, s), timeAt: this.head.timer(this.seconds, size) });
	}
	/** Bytes of frames sent, over every lane. */
	get uploaded(): number {
		let sent = this.gone;
		for (const l of this.links.values()) sent += l.bytesOut;
		return sent;
	}
	complete(): boolean {
		if (this.source) return true;
		if (!this.loaded || !this.described || !this.store.persistent || !this.welcome) return false;
		for (const r of [META, VIDEO]) for (let i = 0; i < this.count(r); i++) if (!this.store.retained(`${r}:${i}`)) return false;
		return true;
	}

	/** This peer's share of the film, and every peer's it has heard of. */
	shares(): Map<string, number> {
		const out = new Map([[this.me, this.progress()]]);
		for (const p of this.overlay.known()) if (p.id !== this.me) out.set(p.id, p.share);
		return out;
	}
	/** The same, of what each has left to play (ahead). */
	aheads(): Map<string, number> {
		const out = new Map([[this.me, this.ahead()]]);
		for (const p of this.overlay.known()) if (p.id !== this.me && p.ahead !== undefined) out.set(p.id, p.ahead);
		return out;
	}
	/** Who is in the room on this film: the peers it may dial through the mesh; `source`, the film's source, if online;
	 * `relay`, whether someone brought a relay (two symmetric NATs can then connect through it). */
	roster(peers: { id: string; lag: number }[], source: string | null = null, relay = false): void {
		this.people = peers.map(({ id, lag }) => ({ id, lag }));
		this.relayBrought = relay;
		this.overlay.keep(new Set(peers.map((p) => p.id)), new Set(this.peers.keys())); // who left is routed through by nobody
		this.sourceId = source !== null && source !== this.me && peers.some((p) => p.id === source) ? source : null;
	}
	/** The film's duration in seconds: with its size, the bitrate the windows ahead of the video are measured in. */
	duration(seconds: number): void { this.seconds = seconds; }
	/** The film's bytes received so far (Follower: a join tells a dead path from a slow one by whether this moves). */
	received(): number { return this.downloaded; }
	/** The film's index from its meta (meta.ts), or null: the windows ahead of the video are measured through it. And
	 * where a Matroska film's Cues are, or null: they are fetched from the start (askCues). */
	index(index: Index | null, cues: Range | null = null): void {
		this.head.index = index;
		this.cues = cues && { range: cues, pieces: Array.from({ length: Math.floor((cues[1] - 1) / PIECE) - Math.floor(cues[0] / PIECE) + 1 }, (_, k) => Math.floor(cues[0] / PIECE) + k), held: new Set(), read: false };
		this.pump();
	}
	/** Whether the video may make its first seek: a Matroska film's player reads its Cues there, and a seek that comes while
	 * it does cuts that read short, after which it never reads them again: it seeks by reading every cluster up to where
	 * it lands. So the session's join seeks once this peer holds them (Session.reconcile), or once each of their pieces
	 * was held here once (memory may have let it go since), can't be brought (away; or no neighbour to ask), or the video
	 * has read them. */
	holdsCues(): boolean {
		const c = this.cues;
		if (this.source || !c || c.read || !this.welcome) return true;
		return c.pieces.every((i) => {
			const key = `${VIDEO}:${i}`, p = this.pending.get(key);
			return i >= this.count(VIDEO) || c.held.has(i) || this.store.has(key) || !!p?.away || (!p && !this.peers.size);
		});
	}
	/** The pieces a Matroska film's Cues are in (usually one or two), asked for as extra critical as soon as the film's
	 * details and meta are known: the video's first seek waits for them. Each until it has been held here once, and
	 * none once the video has read them. */
	private askCues() {
		const c = this.cues;
		if (!c || c.read) return;
		for (const i of c.pieces) {
			const key = `${VIDEO}:${i}`;
			if (i >= this.count(VIDEO) || c.held.has(i)) continue;
			if (this.store.has(key)) { c.held.add(i); continue; }
			if (this.pending.has(key)) continue;
			this.expect(VIDEO, i, true);
			this.recheck([[VIDEO, i]]);
		}
	}
	/** Where the video is, in seconds, whether it is buffering to start (joining; not merely paused), and whether it is
	 * starved (waits for data while it should play, or seeks: the session counts a seeking video as starved, joining or
	 * not): the windows are measured from it (anchored to the video's reads, head.ts), and only reads near it, or a
	 * starved video's, are extra critical. While it buffers to start, the critical window covers the start buffer. */
	playhead(seconds: number, buffering: boolean, starved = false): void {
		const before = this.from(), was = this.buffering, hungry = this.starved;
		this.head.move(seconds);
		this.buffering = buffering;
		this.starved = starved;
		if (this.from() === before && buffering === was && starved === hungry) return;
		this.urgency();
		this.pump();
	}
	/** Which pieces on their way are extra critical, by where the video is now. Playing, those within the critical window
	 * of the playhead become so. Not while it buffers to start: the start window is asked for whole, as critical, and
	 * the video starts at the playhead and waits on what it reads (read). Starved, the piece it reads. One that was
	 * extra critical for where the video was, and that no read waits on now (readers), goes back to the priority its
	 * place gives it (relax): after a seek, or the aims of a join whose path was out, the pieces left behind would share
	 * the link with the one the video waits on. A Matroska film's Cues stay until the video has read them, and a piece
	 * a neighbour has asked a block of, at any priority, until that ask is sent or dropped: its video may wait on it
	 * (view passes it on as it comes), or its start window counts on this peer's fetch, and pulling that fetch would
	 * leave it waiting on nothing. */
	private urgency() {
		if (!this.welcome || this.closed) return;
		const head = this.headPiece(), video = [...this.pending.values()].filter((p) => p.r === VIDEO), c = this.cues;
		const near = new Set(this.buffering ? [] : nearHead(video.map((p) => p.i), head, this.windows().critical));
		const passed = this.passedOn();
		for (const p of video) {
			if (near.has(p.i) || (this.starved && p.i === this.at)) this.upgrade(p);
			else if (p.extraCritical && !this.readers.get(p) && !passed.has(p.i) && !(c && !c.read && c.pieces.includes(p.i))) this.relax(p);
		}
	}
	/** The video pieces a neighbour has asked this peer for a block of, the ask not yet sent or dropped. */
	private passedOn(): Set<number> {
		const passed = new Set<number>();
		for (const n of this.peers.values()) for (const l of n.lanes) for (const a of l.link.asks) if (a.r === VIDEO) passed.add(a.i);
		return passed;
	}
	/** The video byte the playhead is at (anchored), and its piece: null until the playhead and duration are known. */
	private headByte(): number | null { return this.welcome ? this.head.byte(this.seconds, this.welcome.sizes[VIDEO]) : null; }
	private headPiece(): number | null { const b = this.headByte(); return b === null ? null : Math.floor(b / PIECE); }
	/** The piece the windows start at: the playhead's, once it and the bitrate are known, else the last read. */
	private from(): number { return this.headPiece() ?? this.at; }

	/** A link for a dialler: this swarm's, or a neighbour's for one of its further lanes (`lane`). `relay`: with the
	 * session's relays. Its signals go out through `publish`. */
	private async connect(remote: string, id: string, role: Diagnostic['role'], relay: boolean, publish: (s: SignalBody) => Promise<unknown>, lane = false): Promise<Link> {
		let config: RTCConfiguration;
		try { config = await within(this.ice(relay), 10_000, () => failure('setup', 'iceConfigTimeout')); }
		catch (e) { throw e instanceof ConnectionError ? e : failure('setup', 'iceConfigFail', e); }
		if (this.closed) throw failure('setup', 'connectionsClosed');
		let pc: RTCPeerConnection;
		try { pc = new RTCPeerConnection(config); } catch (e) { throw failure('setup', 'webrtcStart', e); }
		let reported = false;
		const link = new Link(remote, id, pc, role, publish, lane ? () => {} : (d) => {
			this.diagnostics.set(d.link, d);
			while (this.diagnostics.size > 12) this.diagnostics.delete(this.diagnostics.keys().next().value!);
			this.ondiagnostic(d, remote);
			if (d.failure?.stage === 'transfer' && !reported) {
				reported = true;
				void publish({ k: 'error', stage: 'transfer' }).catch(() => {});
			}
		}, relay);
		this.links.set(id, link);
		if (!lane) {
			// Its channel can open, and the other end's hello arrive, before this end is done signalling.
			const inbox: unknown[] = [];
			this.inboxes.set(link, inbox);
			link.onjson = (v) => inbox.push(v);
		}
		link.onclose = () => {
			if (this.links.get(id) === link) this.links.delete(id);
			this.gone += link.bytesOut;
			if (lane) setTimeout(() => this.pump()); // what it owed is asked for elsewhere
		};
		return link;
	}

	/** One of the dialler's signals. An `extra` link's (the one that replaces a relayed link) go one hop, over the
	 * neighbour's link it is beside; all others by the session, which decides whether Convex may carry them. */
	private async send(remote: string, s: Signal, how: How): Promise<unknown> {
		if (!how.extra) return this.signal(remote, s, how);
		const n = this.peers.get(remote);
		if (!n) throw failure('signalling', 'noPeer');
		n.send({ t: 'signal', s });
	}

	/** The lanes this peer allows each neighbour, as their number changed: those that dialled it are told, those it
	 * dialled open or close lanes to match. */
	private relane() {
		const k = lanesFor(this.peers.size);
		for (const n of this.peers.values()) n.allow(k);
	}

	/** Bootstrap: connect to the first of these peers that answers and has room. Each dial is a `join`: the session may
	 * carry it through Convex. */
	async join(candidates: string[]): Promise<boolean> {
		await this.ready;
		this.lastFailure = null;
		for (let at = 0; at < candidates.length && !this.closed; at += 3) {
			const group: Group = { done: false };
			try {
				// The others still connecting go on: in a mesh they are neighbours too, and they may be the only way
				// to peers that have pieces. They just aren't tried the other way round.
				await Promise.any(candidates.slice(at, at + 3).map((c) => this.dial(c, true, group)));
				group.done = true;
				return !this.closed;
			} catch (e) {
				group.done = true;
				const errors: unknown[] = e instanceof AggregateError ? e.errors : [e];
				this.lastFailure = errors.find((e): e is ConnectionError => e instanceof ConnectionError)?.failure ?? failure('setup', 'noPeer').failure;
			}
		}
		return false;
	}

	/** A neighbour: the dialler makes the link (its own dial, or the other end's if the two crossed), and the hello on
	 * it makes the neighbour. `join`: a way into the film (a bootstrap, the dial back to the source), which the session
	 * may signal through Convex and a peer at its limit still takes; else a further neighbour. */
	private async dial(remote: string, join: boolean, group?: Group): Promise<Neighbour> {
		const known = this.peers.get(remote);
		if (known) return known;
		this.dialling.set(remote, (this.dialling.get(remote) ?? 0) + 1);
		try {
			const { link } = await this.dialler.dial(remote, { join, group });
			const n = await (this.greetings.get(link) ?? this.peers.get(remote));
			if (!n || this.closed) throw failure('welcome', 'attemptFailed');
			return n;
		} finally {
			const k = this.dialling.get(remote)! - 1;
			if (k) this.dialling.set(remote, k);
			else this.dialling.delete(remote);
		}
	}

	/** The hello on a link whose channel has opened, once, whoever asks: a failed one fails its link. */
	private greet(link: Link, dialled: boolean, about: About): Promise<Neighbour> {
		let g = this.greetings.get(link);
		if (!g) {
			g = this.handshake(link, dialled, about);
			this.greetings.set(link, g);
			const made = g;
			made.catch((e: unknown) => link.fail(e instanceof ConnectionError ? e : failure(link.stage, dialled ? 'attemptFailed' : 'incomingUnfinished', e)))
				.finally(() => { if (this.greetings.get(link) === made) this.greetings.delete(link); });
		}
		return g;
	}

	/** Both ends say hello once the channel opens: who they are, the film, and what they have. One without the film's
	 * details yet says it once the other's hello has brought them. The end that was dialled, at its limit, says it is
	 * full instead, unless the dial is the other's way in (`join`, as its offer said). An `extra` link is to replace a
	 * relayed link to this neighbour, so the end that dialled it goes no further if it is relayed too. */
	private async handshake(link: Link, dialled: boolean, about: About): Promise<Neighbour> {
		const direct = dialled && about.extra;
		await this.ready;
		link.setStage('welcome');
		if (direct) {
			await link.refreshRtt();
			if (link.relayed()) throw failure('welcome', 'attemptFailed');
		}
		// At its limit it still takes a bootstrap: a joiner turned away would wait out its backoff. A neighbour goes instead.
		if (!dialled && !about.join && !this.peers.has(link.remote) && (this.peers.size + this.accepting >= this.limit() || this.overlay.failed(this.me, link.remote) || this.letGo(link.remote))) {
			try { link.send({ t: 'full' }); } catch { /* it learns from the close */ }
			await new Promise((res) => setTimeout(res, 500)); // before the close overtakes it
			throw failure('welcome', 'noRoom');
		}
		if (!dialled) this.accepting++;
		const inbox = this.inboxes.get(link)!;
		let sent = false, mark = 0, lanes = 0; // pieces completed when the hello went, and the lanes it allowed
		const greet = () => {
			if (sent || link.closed) return;
			sent = true;
			mark = this.done.length;
			this.greeting.delete(greet);
			const h = { ...this.hello(link.remote), ...(direct && { direct: true as const }) };
			lanes = h.lanes;
			try { link.send(h); } catch (e) { link.fail(e instanceof ConnectionError ? e : failure('welcome', 'sendMessageFail', e)); }
		};
		try {
			const m = await link.wait<Msg>(HELLO_MS, 'welcome', 'noWelcome', (res) => {
				const take = () => res(message(inbox.shift()));
				if (inbox.length) take();
				else link.onjson = (v) => { link.onjson = (v) => inbox.push(v); inbox.push(v); take(); };
				if (this.welcome) greet(); else this.greeting.add(greet);
				return () => {};
			});
			if (m.t === 'full') throw failure('welcome', 'noRoom');
			if (m.t !== 'hello' || m.id !== link.remote || m.film !== this.film) throw failure('welcome', 'invalidApp');
			if (!matches(m, this.expected)) throw failure('welcome', 'filmMismatch');
			if (!this.welcome) await this.learn(m);
			if (!same(this.welcome!, m)) throw failure('welcome', 'descriptorMismatch');
			if (link.closed) throw failure('welcome', 'leftEarly');
			greet();
			const n = this.adopt(link, m, dialled, lanes, direct);
			if (n.link !== link) return n;
			if (!dialled && about.join) this.makeRoom();
			const since = this.done.slice(mark).slice(-MAX_PIECES);
			if (since.length) n.send({ t: 'have', pieces: since }); // completed after the hello: a have went to the others
			for (const v of inbox.splice(0)) {
				try { link.onjson(v); } catch (e) { link.fail(e instanceof ConnectionError ? e : failure('transfer', 'invalidMessage', e)); }
			}
			return n;
		} finally {
			this.greeting.delete(greet);
			if (!dialled) this.accepting--;
		}
	}

	/** The film's details from a first hello: kept with the pieces, and told to the peers waiting for them. */
	private learn(d: Details): Promise<void> {
		return this.learning ??= (async () => {
			await this.store.validate(d.sizes, PIECE);
			await this.store.describe(d);
			this.described = this.store.persistent;
			this.welcome = d;
			for (const greet of [...this.greeting]) greet();
		})().catch((e: unknown) => {
			this.learning = undefined; // the next hello tries again
			throw e;
		});
	}

	/** This peer's hello to `remote`: the lanes it allows a neighbour count `remote` among its neighbours. */
	private hello(remote: string): Hello {
		const { sizes, video } = this.welcome!, have = (r: number) => bitmap(this.count(r), (i) => this.holds(r, i));
		return { t: 'hello', id: this.me, film: this.film, sizes, video, nat: this.natNow(), ...this.forwarding(), spare: this.spare, source: !!this.source,
			lanes: lanesFor(this.peers.size + (this.peers.has(remote) ? 0 : 1)), have: [have(META), have(VIDEO)], ...(tuning.pace && { got: true as const }),
			cards: true };
	}
	private holds(r: number, i: number): boolean { return !!this.source || this.store.has(`${r}:${i}`); }

	/** A link whose hello checked out becomes a neighbour. The dialler makes one main link to a peer, so another link to
	 * a neighbour is either the one to replace its relayed link (`direct`, or its hello says so), which takes over while
	 * the old one closes a little later, or the link of a peer that let its old one go (a reload): the old one closes at
	 * once. `told`: the lanes this peer's hello to it allowed. */
	private adopt(link: Link, hello: Hello, dialled: boolean, told?: number, direct = false): Neighbour {
		const old = this.peers.get(link.remote);
		// Every lane both ends allow opens at once.
		const own = lanesFor(this.peers.size + (old ? 0 : 1));
		const n = new Neighbour(link.remote, link, hello, dialled, this.host, own, told ?? own);
		this.peers.set(n.id, n);
		this.relane();
		this.lateChanged = true;
		if (old) setTimeout(() => old.close(), direct || hello.direct ? DUPLICATE_MS : 0);
		this.publishSelf();
		this.recheck();
		for (const m of pexes(this.overlay.digest(true))) n.send(m);
		if (this.pending.size) n.send({ t: 'fetching', pieces: this.fetching() });
		if (hello.cards) for (const m of cardMessages(this.cards.all(n.id))) n.send(m);
		this.onchange();
		this.pump();
		this.onpiece(); // it may have the film already
		return n;
	}

	private left(n: Neighbour) {
		if (this.peers.get(n.id) !== n) return;
		this.peers.delete(n.id);
		this.directs.delete(n.id);
		this.relane();
		this.lateChanged = true;
		this.given.delete(n.id);
		this.cards.drop(n.id);
		this.publishSelf();
		this.onchange();
		if (this.closed) return;
		this.recheck();
		this.pump(); // its blocks go to the others
		if (!this.peers.size) this.onisolated();
	}

	/** A signed room signal to a neighbour, over its first link: how the room mends a split a film link crosses
	 * (room/links.ts mendOver). False if `to` isn't a neighbour, or the link wouldn't take it. */
	carry(to: string, data: string): boolean {
		const n = this.peers.get(to);
		if (!n || this.closed) return false;
		try { n.send({ t: 'room', data }); return true; }
		catch { return false; }
	}

	/** An offer, answer, candidates or notice from another peer, for this film: the dialler's. `seq`: its place among
	 * that peer's signals, as the session's signed records have it. `convex`: it came through Convex, and what answers
	 * it goes back that way. */
	async onSignal(from: string, s: Signal, seq?: number, convex = false) {
		if (this.closed || s.film !== this.film) return;
		await this.dialler.onSignal(from, s.link, s, seq, convex);
	}

	/** A neighbour's message that isn't about its lanes, pieces or blocks. */
	private message(n: Neighbour, m: Msg) {
		if (m.t === 'pex') this.overlay.merge(m.peers, m.failed);
		else if (m.t === 'cards') this.cards.merge(m.cards, n.id, this.me, this.self?.member ?? (() => false));
		// One hop: the signals of the link that is to replace this neighbour's relayed one, sent over it (toDirect). A dial
		// for the main link comes by the session, signed and numbered: one that comes this way is not taken.
		else if (m.t === 'signal') { if ((m.s.k !== 'offer' && m.s.k !== 'reverse') || m.s.extra) void this.onSignal(n.id, m.s).catch(() => {}); }
		else if (m.t === 'room') this.onroom(n.id, m.data);
	}

	/** Whether frame `f` of block `b` of a piece can go at once: the source has everything; others what they've got,
	 * whole pieces, or the frames come so far of one on its way. */
	private frameReady(r: number, i: number, b: number, f: number): boolean {
		if (this.source || this.store.has(`${r}:${i}`)) return true;
		const p = this.pending.get(`${r}:${i}`);
		return !!p && !!p.frames[b * BLOCK / FRAME + f];
	}
	/** Of an ask on a link, whether its next frame can go at once. */
	private servable(a: Link['asks'][number]): boolean {
		const f = nextFrame(a, Math.ceil(Math.min(BLOCK, this.length(a.r, a.i) - a.b * BLOCK) / FRAME));
		return a.view ? a.view.has(f) : this.frameReady(a.r, a.i, a.b, f);
	}

	/** The viewers other than `to` the source has begun sending this block to (0 on any other peer, for the meta too). */
	private copiesOf(r: number, i: number, b: number, to: string): number {
		const c = this.source ? this.copies.get(blockKey(r, i, b)) : undefined;
		return c ? c.size - (c.has(to) ? 1 : 0) : 0;
	}

	/** Whether another lane should have the upload before `link` sends a frame of priority `p`: it has a frame of higher
	 * priority it can send now, or (below extra critical) has sent an extra critical one in the last second. Strict
	 * priority across every link sharing this uplink, among frames that can go, so one peer's start isn't shared lane by
	 * lane with another's prefetch. A lane whose association has stalled doesn't count: it can't use the upload, and
	 * holding the others back for it would stall everything. (One whose queue is full, waiting for it to drain, does: on a
	 * full uplink every lane's queue is, and leaving those out let soon and later frames share it with the start's
	 * critical ones.) Worked out at most every OUTRANK_MS, as every frame on every lane asks. */
	private outranked(link: Link, p: number, ask?: Link['asks'][number]): boolean {
		const c = this.ranks(performance.now());
		if (c.top > p) return true;
		// The source, among blocks of a priority: the one with the fewest copies out goes first. Viewers at about the same
		// place want the same blocks, and a block sent to one can be passed on: its upload goes to what fewest have, and it
		// sends more copies only with upload left over, so it never idles, however much it has.
		// A block begins only as one of the best waiting on this uplink, with a slot free.
		return !!ask && !ask.sent && !c.next.has(ask);
	}
	private ranks(now: number) {
		const c = this.rank;
		if (now - c.at < OUTRANK_MS) return c;
		c.at = now;
		c.top = -1;
		c.wants = new Map();
		const begun = [0, 0, 0, 0];
		const waiting: { a: Link['asks'][number]; copies: number }[] = [];
		if (now - this.upMark.at >= 1000) {
			let out = 0;
			for (const n of this.peers.values()) for (const { link: l } of n.lanes) out += l.bytesOut;
			if (this.upMark.at > 0) this.upBest = Math.max(this.upBest, (out - this.upMark.bytes) / (now - this.upMark.at));
			this.upMark = { at: now, bytes: out };
		}
		// A block holds back what is less wanted for twice what its share of this uplink's best would take: one crawling on a
		// lossy association leaves the rest of the uplink to them. Held for as long as it took, a viewer's buffer drained
		// in a room with five times the upload it needed.
		const holdMs = this.upBest > 0 ? (2 * BLOCK * SEND_SLOTS) / this.upBest : FIRST_HOLD_MS;
		for (const n of this.peers.values()) for (const { link: l } of n.lanes) {
			if (l.closed || this.stalled(l, now)) continue;
			for (const a of l.asks) if (a.sent) begun[a.p]++; else if (!l.blocked && this.servable(a)) waiting.push({ a, copies: this.copiesOf(a.r, a.i, a.b, l.remote) });
			for (const a of l.asks) {
				if (a.p > c.top && this.servable(a) && !(a.sent && now - (a.began ?? now) > holdMs)) c.top = a.p;
			}
		}
		// Most wanted first; the source, the fewest copies out first; then the nearest in the film, which goes soonest.
		waiting.sort((x, y) => y.a.p - x.a.p || x.copies - y.copies || x.a.i - y.a.i);
		// A block held back by one more wanted doesn't hold a slot from it: it waits for that one to finish.
		c.next = new Set();
		for (const { a } of waiting) {
			let sending = c.next.size;
			for (let q = a.p; q < begun.length; q++) sending += begun[q];
			if (sending < SEND_SLOTS) c.next.add(a);
		}
		// Only those that can send now share a tier: one waiting for a slot takes no share from them, or both would wait.
		if (!this.split.off) for (const n of this.peers.values()) for (const { link: l } of n.lanes) {
			if (l.closed || this.stalled(l, now)) continue;
			for (const a of l.asks) if (a.p >= CRITICAL && (a.sent || c.next.has(a)) && this.servable(a)) { const w = c.wants.get(a.p); if (w) w.add(n.id); else c.wants.set(a.p, new Set([n.id])); }
		}
		return c;
	}

	/** Whether `link` may send a frame of priority `p` now. While its uplink is saturated, the frames of each start tier
	 * (critical, extra critical) are shared among the neighbours with one to send there in proportion to their targets
	 * (share.ts targets: by what each can forward, at least an even share to one short of it), by deficit round robin; the
	 * association of one held back takes less, as SCTP shares what is written to it. Strict priority across tiers stays
	 * (outranked); below critical, and while its uplink has room, everyone gets what it asks. */
	private fair(link: Link, p: number): boolean {
		const sp = this.split;
		if (p < CRITICAL || sp.off) return true;
		const now = performance.now(), id = link.remote;
		sp.sent[id] = (sp.sent[id] ?? 0) + FRAME;
		sp.saturated = this.saturated;
		const wants = this.ranks(now).wants.get(p);
		if (!this.saturated || !wants || wants.size < 2 || !wants.has(id)) return true;
		const key = [...wants].sort().join();
		let s = this.tiers.get(p);
		if (!s || s.key !== key || now - s.at >= SPLIT_MS) {
			const U = sp.U = this.forward.seen;
			const ws: Want[] = [...wants].map((j) => { const n = this.peers.get(j)!; return { id: j, capacity: n.info.capacity, min: n.info.min, rx: n.rx(now) }; });
			const t = targets(U, ws);
			sp.targets[p] = Object.fromEntries(t);
			sp.inputs = ws;
			s = { drr: s?.drr ?? new Drr(), key, at: now, held: s?.held ?? false, quanta: new Map([...t].map(([j, r]) => [j, Math.max(1, r * SPLIT_MS / 1000)])) };
			this.tiers.set(p, s);
		}
		const rounds = s.drr.rounds, ok = s.drr.take(id, FRAME, s.quanta, now);
		if (!ok) sp.sent[id] -= FRAME;
		// Those held for another's share go once it is sent, or a round begins.
		if (ok && (s.held || s.drr.rounds !== rounds)) { s.held = false; queueMicrotask(() => this.host.nudge()); }
		if (!ok) s.held = true;
		return ok;
	}

	/** Stalled: waiting for room with nothing sent for FLOWING_MS. With `stallByDrain`, only once its queue hasn't been
	 * seen to fall for that long either: a full queue that drains, however slowly, still counts (a lane under 1 Mbit/s
	 * takes longer than that to drain a frame's worth). */
	private stalled(l: Link, now: number): boolean { return l.blocked && now - Math.max(l.lastSent, this.stallByDrain ? l.fallen(now) : l.blockedSince) > FLOWING_MS; }

	count(r: number) {
		return this.welcome ? Math.ceil(this.welcome.sizes[r] / PIECE) : 0;
	}
	private length(r: number, i: number) {
		return Math.min(PIECE, this.welcome!.sizes[r] - i * PIECE);
	}

	/** Piece `i` of resource `r`: from the source's file, what this peer has, or its neighbours (waiting for one if need
	 * be). `extraCritical`: something is waiting for it, so it is asked for before anything else. `reader`: a read
	 * that waits for it, counted on the piece while it is on its way and the read isn't given up (read). */
	piece(r: number, i: number, extraCritical = false, reader?: Reader): Promise<Bytes> {
		const s = this.source;
		if (s) return r === META ? Promise.resolve(s.meta.slice(i * PIECE, (i + 1) * PIECE)) : s.file.slice(i * PIECE, (i + 1) * PIECE).arrayBuffer().then((b) => new Uint8Array(b));
		const key = `${r}:${i}`;
		const p = this.pending.get(key);
		if (p) {
			if (extraCritical) this.upgrade(p);
			this.waitsOn(reader, p);
			return p.promise;
		}
		if (this.store.has(key)) return this.store.get(key).catch(() => this.piece(r, i, extraCritical, reader));
		if (!this.welcome || i >= this.count(r)) return Promise.reject(new Error('past the end'));
		const pend = this.expect(r, i, extraCritical);
		this.waitsOn(reader, pend);
		this.recheck([[r, i]]);
		this.pump();
		return pend.promise;
	}
	private waitsOn(reader: Reader | undefined, p: Pending) {
		if (!reader || reader.left) return;
		reader.on = p;
		this.readers.set(p, (this.readers.get(p) ?? 0) + 1);
	}
	/** A read no longer waits: it has its piece, or was given up. Given up, the piece it leaves may have nothing waiting
	 * on it (urgency). */
	private leaves(reader: Reader, givenUp: boolean) {
		if (reader.left) return;
		reader.left = true;
		const p = reader.on;
		if (!p) return;
		const k = (this.readers.get(p) ?? 1) - 1;
		if (k > 0) this.readers.set(p, k); else this.readers.delete(p);
		if (givenUp && !k && this.pending.get(`${p.r}:${p.i}`) === p) { this.urgency(); this.soon(); }
	}

	/** A piece on its way becomes extra critical: the lanes that owe its blocks are told (`up`), and raise them if they
	 * are still queued. Never asked again there: a block already sent would come twice. */
	private upgrade(p: Pending) {
		if (p.extraCritical) return;
		p.extraCritical = true;
		for (let b = 0; b < p.missing.length; b++) if (p.missing[b]) this.escalate(p, b, EXTRA_CRITICAL);
		this.pump();
	}

	/** A piece on its way is no longer extra critical. One its place still makes critical keeps its asks as they are:
	 * it is wanted now either way. Of another, as there is no asking a lane to lower a block, the blocks of which
	 * nothing has come are dropped where they were asked, and asked again (pump) when their place's priority has them
	 * asked. One that has begun to come is left to finish. */
	private relax(p: Pending) {
		p.extraCritical = false;
		if (this.priority(p, this.windows()) < CRITICAL) this.shed(p);
	}
	/** The blocks of a piece of which nothing has come are dropped where they were asked: to be asked again (pump) when
	 * they are wanted. */
	private shed(p: Pending) {
		for (let b = 0; b < p.missing.length; b++) if (p.missing[b] && p.asked[b].length && !started(p, b)) {
			for (const a of p.asked[b]) a.n.drop(p.r, p.i, b, a.lane);
			p.asked[b] = [];
		}
	}

	/** Whether a neighbour has block `b` of a piece on its way here: the piece, or the block of it (blocks). */
	private brings(n: Neighbour, p: Pending, b: number): boolean { return n.has(p.r, p.i) || n.hasBlock(p.r, p.i, b); }
	/** The holder that would bring block `b` soonest of those that have it and weren't asked for it; null if none has room. */
	private better(p: Pending, b: number, priority: Priority, hs = this.holders(priority === EXTRA_CRITICAL)): Holding | null {
		return choose(p.r, p.i, hs, priority, (h) => !this.brings(h.n, p, b) || p.asked[b].some((x) => x.n === h.n), { b });
	}
	/** Block `b`'s ask `a` goes to `to`: dropped where it was, asked there, labelled `why` (dupBy). Every move counts
	 * toward MAX_MOVES (`moved`), but escalate's single raise-or-move. */
	private move(p: Pending, b: number, a: Asked, to: Holding, priority: Priority, why: Why, capped = true) {
		a.n.drop(p.r, p.i, b, a.lane);
		p.asked[b] = p.asked[b].filter((x) => x !== a);
		if (capped) p.moved[b]++;
		this.ask(to.n, p, b, priority, undefined, why);
	}
	/** Block `b`, asked when it could wait, is now wanted at `priority`. Of a holder that has it, or (critical or extra
	 * critical only) one whose frames of it have begun to come, it is raised where it is; of one still fetching it, it
	 * moves to the holder that has it and would bring it soonest (or is raised, if none can): an extra critical or
	 * critical block isn't left waiting on another peer's own fetch (I3). */
	private escalate(p: Pending, b: number, priority: Priority) {
		for (const a of [...p.asked[b]]) {
			const o = a.lane.owed.get(blockKey(p.r, p.i, b));
			if (!o || o.p >= priority) continue;
			const to = priority >= CRITICAL && !this.brings(a.n, p, b) && !started(p, b) ? this.better(p, b, priority) : null;
			if (!to) { a.n.up(p.r, p.i, b, priority); continue; }
			this.waits.moves++;
			this.move(p, b, a, to, priority, 'escalate', false);
		}
	}
	/** Every tick, an ask that isn't coming is asked of the holder that has the block and would bring it soonest, without
	 * closing its lane:
	 * - Owed by a holder that doesn't have the block (soon ones too: viewers each waiting on another's fetch of a block only
	 *   the source has wait in a circle, and the buffer drains until the block is critical), with none of it sent for max(DEFER_MS, twice its expected arrival
	 *   from the source) since it was asked as one (or its last frame came): moved if none of it has come, else hedged
	 *   there once (one extra copy, I5) (`unwait`; its lane's stall clock leaves such blocks out).
	 * - Extra critical or critical, owed by one that has it, with nothing of it come max(UNHEARD_MS, twice the time it was expected to take) since it
	 *   was asked as one, whatever its lane delivers of others meanwhile: on a thin uplink a queued ask waits behind what
	 *   is ahead of it there, and the lane neither stalls nor looks slow (`quiet`).
	 * Moves count toward MAX_MOVES. */
	private unstick(now: number) {
		const w = this.windows(), all = this.holders(false), any = this.holders(true);
		for (const p of [...this.pending.values()]) {
			const priority = this.priority(p, w);
			if (priority < SOON) continue;
			const hs = priority === EXTRA_CRITICAL ? any : all, source = hs.find((h) => h.source);
			for (let b = 0; b < p.missing.length; b++) if (p.missing[b]) for (const a of [...p.asked[b]]) {
				const o = a.lane.owed.get(blockKey(p.r, p.i, b)), begun = started(p, b);
				if (!o || o.p < SOON) continue;
				if (!this.brings(a.n, p, b)) {
					const to = this.better(p, b, priority, hs);
					if (!to || now - Math.max(o.at, a.last ?? 0) < Math.max(DEFER_MS, 2 * eec(source ?? to, priority) * 1000)) continue;
					if (!begun && p.moved[b] < MAX_MOVES) {
						this.waits.moves++;
						this.move(p, b, a, to, priority, 'unwait');
					} else if (begun && p.asked[b].length < 2) {
						this.waits.hedges++;
						this.ask(to.n, p, b, priority, undefined, 'unwait', true);
					}
				} else if (priority >= CRITICAL && o.p >= CRITICAL && !begun && !a.got && p.moved[b] < MAX_MOVES && now - Math.max(a.at, o.at) >= Math.max(UNHEARD_MS, 2 * (a.eta ?? 0) * 1000)) {
					const to = this.better(p, b, priority, hs);
					if (!to) continue;
					this.waits.quiet++;
					this.move(p, b, a, to, priority, 'quiet');
					break;
				}
			}
		}
	}

	/** Block `b` of a piece for neighbour `to`, to send frame by frame: what this peer holds at once; of a piece on its
	 * way, its frames as they come (cut-through), without waiting for the rest of the block or the piece. Two viewers
	 * that asked each other for the same block, each fetching it, would wait for each other: the one with the smaller id
	 * says it can't send it (Unavailable), and the other asks elsewhere. A piece it no longer holds (memory keeps only
	 * the latest) is fetched again. */
	private async view(r: number, i: number, b: number, extraCritical: boolean, to?: Neighbour): Promise<FrameView> {
		const start = b * BLOCK, end = Math.min(start + BLOCK, this.length(r, i)), s = this.source, key = `${r}:${i}`;
		const whole = (bytes: Uint8Array): FrameView => ({ bytes, has: () => true, next: () => new Promise<void>(() => {}) });
		if (s) return whole(r === META ? s.meta.slice(i * PIECE + start, i * PIECE + end) :
			new Uint8Array(await s.file.slice(i * PIECE + start, i * PIECE + end).arrayBuffer()));
		if (!this.pending.has(key) && this.store.has(key)) {
			try { return whole((await this.store.get(key)).slice(start, end)); } catch { /* fetched again, below */ }
		}
		let p = this.pending.get(key);
		if (!p) {
			this.piece(r, i, extraCritical).catch(() => {});
			p = this.pending.get(key);
			if (!p) return whole((await this.piece(r, i, extraCritical)).slice(start, end));
		}
		const q = p;
		if (q.away || (to && this.me < to.id && q.asked[b].some((a) => a.n === to))) throw new Unavailable();
		if (extraCritical) this.upgrade(q);
		const f0 = start / FRAME;
		return { bytes: q.buf.subarray(start, end), has: (f) => !!q.frames[f0 + f],
			next: () => new Promise<void>((res, rej) => { q.waiting[b].push({ res, rej }); }) }; // rejected if nobody can bring it (recheck)
	}

	private expect(r: number, i: number, extraCritical: boolean): Pending {
		const len = this.length(r, i), frames = Math.ceil(len / FRAME), blocks = Math.ceil(len / BLOCK);
		let resolve!: (b: Bytes) => void, reject!: (e: Error) => void;
		const promise = new Promise<Bytes>((res, rej) => { resolve = res; reject = rej; });
		promise.catch(() => {});
		const missing = Array.from({ length: blocks }, (_, b) => Math.ceil(Math.min(BLOCK, len - b * BLOCK) / FRAME));
		const p: Pending = { r, i, buf: new Uint8Array(len), frames: new Uint8Array(frames), left: frames, missing,
			asked: missing.map(() => []), moved: new Uint8Array(blocks), born: performance.now(), extraCritical, waiting: missing.map(() => []), away: false, promise, resolve, reject };
		this.pending.set(`${r}:${i}`, p);
		return p;
	}

	/** A frame from a neighbour's lane: false if it came twice. */
	private frame(n: Neighbour, lane: Lane, b: ArrayBuffer): boolean {
		if (b.byteLength < HEADER) throw failure('transfer', 'truncatedFrame');
		const dv = new DataView(b), r = dv.getUint32(0), i = dv.getUint32(4), off = dv.getUint32(8);
		this.downloaded += b.byteLength;
		this.given.set(n.id, (this.given.get(n.id) ?? 0) + b.byteLength);
		const key = `${r}:${i}`, p = this.pending.get(key);
		if (!p) { this.twice(this.lately.get(key)?.[Math.floor(off / BLOCK)], lane, b.byteLength); return false; } // a block that came twice, the first time complete
		const part = new Uint8Array(b, HEADER), f = off / FRAME;
		if (off % FRAME || off + part.length > p.buf.length || (part.length !== FRAME && off + part.length !== p.buf.length))
			throw failure('transfer', 'frameOffset');
		if (p.frames[f]) { this.twice(p.asked[Math.floor(off / BLOCK)], lane, b.byteLength); return false; }
		p.frames[f] = 1;
		const blk0 = Math.floor(off / BLOCK);
		for (const w of p.waiting[blk0].splice(0)) w.res(); // what sends this block on, frame by frame, may go
		if (this.buffering && r === VIDEO) this.startFrom[n.id] = (this.startFrom[n.id] ?? 0) + part.length;
		if (this.buffering) this.startBytes += part.length;
		p.buf.set(part, off);
		p.left--;
		const blk = Math.floor(off / BLOCK), asks = p.asked[blk], mine = asks.find((a) => a.lane === lane);
		// The first frame of a block asked of several (hedged, asked again): the asks of it that have brought nothing go,
		// before they send it too. One whose lane then locks up is hedged again.
		if (mine) { mine.got = (mine.got ?? 0) + 1; mine.last = performance.now(); }
		if (mine?.got === 1 && asks.length > 1 && p.missing[blk] > 1) p.asked[blk] = asks.filter((a) => {
			if (a === mine || a.got) return true;
			a.n.drop(r, i, blk, a.lane);
			return false;
		});
		if (--p.missing[blk] === 0) {
			lane.owed.delete(blockKey(r, i, blk));
			for (const a of p.asked[blk]) a.n.drop(r, i, blk); // the others asked needn't send it
			if (p.left) {
				this.blocks.push([r, i, blk]);
				this.announce();
				this.soon();
			}
		}
		if (p.left) return true;
		this.pending.delete(key);
		this.lately.set(key, p.asked);
		if (this.lately.size > 64) this.lately.delete(this.lately.keys().next().value!);
		this.store.put(key, p.buf);
		this.done.push([r, i]);
		p.resolve(p.buf);
		if (r === VIDEO) this.onpiece();
		this.announce();
		this.pump();
		return true;
	}

	/** A frame that came twice, on `lane`, of a block asked as `asks`: counted, by why. */
	private twice(asks: Asked[] | undefined, lane: Lane, bytes: number) {
		this.duplicated += bytes;
		let why: Why | 'late' | 'unknown' = asks ? 'late' : 'unknown';
		if (asks?.some((a) => a.lane === lane)) why = asks.findLast((a) => a.why && a.why !== 'ask')?.why ?? 'ask';
		const k = `${why}${this.buffering ? ':start' : ''}`;
		this.dupBy[k] = (this.dupBy[k] ?? 0) + bytes;
	}

	/** `copy`: a second copy of a block already asked, sent from its end. */
	private ask(n: Neighbour, p: Pending, b: number, priority: Priority, lane?: Lane, why: Why = 'ask', copy = why === 'hedge' || why === 'hedge-lane') {
		const eta = eec({ owed: (q) => n.owedBytes(q), rate: n.rate(), prior: this.prior(n), lane: n.fastest() }, priority);
		const l = n.ask(p.r, p.i, b, priority, lane, { start: this.buffering, back: copy, probe: why === 'ask' || why === 'reask' });
		if (l) p.asked[b].push({ n, lane: l, at: performance.now(), why, eta });
	}

	/** The neighbours as the picker weighs them: room to take an ask, and how soon each would deliver. For extra critical
	 * blocks, room among the extra critical ones; for `later` ones, on slow lanes too. One
	 * that has asked this peer for a piece is fetching it from here, or has let it go since it said it had it (memory
	 * keeps only the latest): asked in turn, the two would wait for each other. */
	/** The later pieces in order, rebuilt when where they start or the windows change, and at most once a second as what
	 * the neighbours have changes: building it is O(film × neighbours), which pump, many times a second, can't afford. */
	private later(n: number, at: number, soon: number, reach: number, holders: Holding[], now: number): number[] {
		const key = [n, at, soon, reach, holders.some((h) => !h.source), this.tie.length].join();
		const c = this.lateOrder;
		if (c && c.key === key && (!this.lateChanged || now - c.at < 1000)) return c.pieces;
		this.lateChanged = false;
		// What it lacks: a piece pending now is passed over when asked for (order), and asked for if it is dropped.
		const pieces = laterOrder({ n, at, soon, reach, lacks: (i) => !this.store.has(`${VIDEO}:${i}`), holders, tie: this.tie, held: true });
		this.lateOrder = { key, at: now, pieces };
		return pieces;
	}
	private holders(extraCritical: boolean, at?: Priority): Holding[] {
		return [...this.peers.values()].map((n) => {
			const o = this.overlay.get(n.id), spare = o?.spare ?? n.info.spare, saturated = o?.saturated ?? false;
			let asking: Set<string> | undefined; // the pieces it is asking for, looked up once
			const asked = (r: number, i: number) => (asking ??= new Set(n.lanes.flatMap(({ link: l }) => [
				...(l.sending && l.sending !== 'waiting' && l.dropped !== l.sending ? [l.sending.split(':').slice(0, 2).join(':')] : []), // not one it has since dropped
				...l.asks.map((a) => `${a.r}:${a.i}`)]))).has(`${r}:${i}`);
			return { id: n.id, n, source: n.info.source, owed: (p: Priority) => n.owedBytes(p), get rate() { return n.rate(); }, get lane() { return n.fastest(); }, prior: this.prior(n),
				// A block it has of a piece it is still fetching it sends at once, whatever it asks of this peer.
				has: (r: number, i: number, b?: number) => (n.has(r, i) && !asked(r, i)) || (b !== undefined && n.hasBlock(r, i, b)),
				fetching: (r: number, i: number) => n.fetching(r, i) && !asked(r, i),
				get weight() {
					// An extra critical block waits for room among the extra critical ones a lane owes, not behind the rest (room).
					return weight(n.room(at ?? (extraCritical ? EXTRA_CRITICAL : CRITICAL)), spare, saturated);
				} };
		});
	}

	/** What a neighbour not yet measured is taken to deliver here: its capacity, shared with the others it serves, or
	 * the best rate this peer measures from any neighbour if more (optimism under uncertainty, design note §3): a
	 * viewer's capacity is its measured upload, 0 until someone asks it, so the floor would keep it from ever being asked,
	 * and measured. Its first lane measurement replaces this (young-lane rule). A wrong guess costs little: a lane not
	 * yet measured holds MIN_ASKED (2) blocks, 512 KiB, and an extra critical or critical one late on it is hedged (I5). */
	private prior(n: Neighbour): number {
		const o = this.overlay.get(n.id), capacity = o?.capacity ?? n.info.capacity, own = prior(capacity, o ? o.neighbours.filter((id) => id !== this.me).length : 0);
		if (n.info.source) return own;
		let best = 0;
		for (const m of this.peers.values()) if (m !== n) best = Math.max(best, m.rate());
		// A capacity it has told is no bound: it is what it was asked to send (demand), as much as what it can.
		return Math.max(own, best);
	}
	/** The source's upload is what the film enters the swarm through, so a viewer leaves it what another viewer can bring:
	 * a block a neighbour has is asked of that neighbour, and of a piece no neighbour has, the viewer first in its `rank`
	 * order of those lacking it fetches it, and the others have it from that one. Viewers at about the same place want the
	 * same blocks at the same moment, too soon to hear who fetched what, so the order is fixed in advance. Something waiting
	 * for the block stops waiting: DEFER_EXTRA_MS if the video waits for it, DEFER_MS if it is due within seconds. With
	 * source room left over, pump's second pass asks it anyway, so its upload never idles. */
	private defers(p: Pending, priority: Priority, hs: Holding[], now: number, starting: boolean, buffering: boolean): boolean {
		if (priority < SOON) return false;
		const patience = priority === EXTRA_CRITICAL ? (buffering ? DEFER_START_MS : DEFER_EXTRA_MS) : priority === CRITICAL && !starting ? DEFER_MS : Infinity;
		if (now - p.born >= patience) return false;
		return hs.some((h) => !h.source && (h.n.has(p.r, p.i) || rank(h.id, p.i) < rank(this.me, p.i)));
	}

	/** How far ahead are critical and soon: with the bitrate, and the seconds this peer has from its video on.
	 * `starting`: it buffers to start and doesn't yet have the start window (the critical one) whole from the playhead. */
	private windows() {
		const n = this.count(VIDEO), bitrate = this.seconds > 0 ? this.welcome!.sizes[VIDEO] / this.seconds : 0;
		let k = 0;
		const at = this.from();
		while (at + k < n && this.store.has(`${VIDEO}:${at + k}`)) k++;
		const byte = this.headByte(), offset = byte === null ? 0 : byte - at * PIECE, size = this.welcome!.sizes[VIDEO];
		// Seconds from the head: what the film's index (or its average bitrate) puts between them and the bytes.
		const buffered = !bitrate ? 0 : byte === null ? Math.max(0, k * PIECE - offset) / bitrate : Math.max(0, this.head.time(this.seconds, size, (at + k) * PIECE) - this.head.seconds!);
		const span = byte === null ? undefined : (s: number) => this.head.bytes(this.seconds, size, s)!;
		const w = windows({ bitrate, buffered, start: this.buffering ? JOIN_BUFFER : 0, offset, span });
		return { ...w, starting: this.buffering && k < Math.min(w.critical, n - at) };
	}
	private priority(p: Pending, w: { critical: number; soon: number }): Priority {
		if (p.extraCritical) return EXTRA_CRITICAL;
		if (p.r === META) return EXTRA_CRITICAL; // the player is made only once the meta has come: every start waits for it
		const n = this.count(VIDEO), k = (p.i - this.from() + n) % n;
		return k < w.critical ? CRITICAL : k < w.soon ? SOON : LATER;
	}

	/** Ask for what's missing: blocks of pieces on their way that nobody is sending, then new pieces in the picker's
	 * order, each block of the neighbour weighed best, while neighbours have room. While it buffers to start, nothing
	 * past the start window (but the meta and extra critical reads) until the window is whole: what it fetched beyond
	 * would share the source's link with the start buffer, and this peer's own with it. So what was asked of that
	 * before (playing where the room was, or at a join's earlier aim) is dropped where nothing of it has come (shed): on
	 * a link with little to spare those asks, each neighbour sending what it was asked, took most of what came in while
	 * the video waited. Not of a piece a neighbour has asked this peer for (passedOn): that fetch is counted on. */
	private pump() {
		if (this.source || this.closed || !this.welcome || !this.loaded || !this.peers.size) return;
		this.askCues();
		const all = this.holders(false), any = this.holders(true), soon = this.holders(false, SOON), later = this.holders(false, LATER), w = this.windows(), n = this.count(VIDEO), at = this.from();
		const hs = (priority: Priority) => (priority === EXTRA_CRITICAL ? any : priority === LATER ? later : priority === SOON ? soon : all);
		// Only with another viewer to stripe with: alone with the source, the start window comes in film order (I6).
		const spread = w.starting && all.some((h) => !h.source);
		const live = (a: Asked) => !a.lane.link.closed && !a.lane.stuck;
		const now = performance.now();
		const request = (p: Pending, b: number, priority: Priority, spare = false) => {
			// Asked again: of one that has it. Viewers each waiting on another's fetch of a block only the source has wait in a
			// circle until it comes within the critical window, however much upload is free.
			const stale = p.asked[b].length > 0, o = { b, start: w.starting, held: stale };
			let h = choose(p.r, p.i, hs(priority), priority, undefined, o);
			if (h?.source && !spare && this.defers(p, priority, hs(priority), now, w.starting, this.buffering)) h = choose(p.r, p.i, hs(priority), priority, (x) => !!x.source, o); // a viewer that has it, then, if one has room
			if (!h) return;
			// Asked again, its asks on lanes gone stuck having brought none of it: dropped there, or they would send it too
			// once they move (a lane is stuck as often waiting its turn at the sender as locked up).
			if (stale && !started(p, b)) {
				for (const a of p.asked[b]) a.n.drop(p.r, p.i, b, a.lane);
				p.asked[b] = [];
			}
			this.ask(h.n, p, b, priority, undefined, stale ? 'reask' : 'ask');
		};
		const from = (p: Pending) => (p.r === META ? -1 : (p.i - at + n) % n);
		const held = (r: number, priority: Priority) => w.starting && r === VIDEO && priority < CRITICAL;
		let passed: Set<number> | undefined;
		if (this.tie.length !== n) this.tie = Uint32Array.from({ length: n }, () => Math.random() * 2 ** 32);
		// Buffering to start, start pieces on their way (the video's reads among them) in the order the picker spreads
		// them in (picker.ts order): what no other viewer has or fetches first, then this peer's own order.
		const peers = (i: number) => all.reduce((k, h) => k + (!h.source && (h.has(VIDEO, i) || h.fetching(VIDEO, i)) ? 1 : 0), 0);
		// ... what another viewer has whole first, in film order (picker.ts order).
		const key = (p: Pending) => (p.r === META ? -1 : spread && from(p) < w.critical ? (heldByViewer(all, p.i) ? from(p) : (peers(p.i) + 1) * 2 ** 32 + this.tie[p.i]) : 2 ** 40 + from(p));
		for (const p of this.queue(key)) {
			const priority = this.priority(p, w);
			// Asked when it was further off: raised where it was asked, or moved (escalate; a block owed at critical is
			// timed from then).
			for (let b = 0; b < p.missing.length; b++)
				if (p.missing[b] && p.asked[b].some((a) => (a.lane.owed.get(blockKey(p.r, p.i, b))?.p ?? priority) < priority)) this.escalate(p, b, priority);
			if (held(p.r, priority)) { if (!(passed ??= this.passedOn()).has(p.i)) this.shed(p); continue; }
			for (let b = 0; b < p.missing.length; b++) if (p.missing[b] && !p.asked[b].some(live)) request(p, b, priority);
		}
		const lacks = (r: number) => (i: number) => !this.store.has(`${r}:${i}`) && !this.pending.has(`${r}:${i}`);
		const meta = Array.from({ length: this.count(META) }, (_, i) => i).filter(lacks(META));
		const reach = this.store.persistent ? n : Math.min(n, AHEAD_IN_MEMORY);
		for (const x of order({ n, at, ...w, reach, extraCritical: new Set(), meta, lacks: lacks(VIDEO), holders: all, tie: this.tie, spread: spread,
			later: this.later(n, at, w.soon, reach, all, now) })) {
			if (held(x.r, x.p)) break;
			// Slow lanes take only later asks: with no room above, there may still be room for those.
			if (!hs(x.p).some((h) => h.weight > 0)) { if (x.p === LATER || !later.some((h) => h.weight > 0)) break; continue; }
			if (!choose(x.r, x.i, hs(x.p), x.p, undefined, { start: w.starting })) continue;
			const p = this.expect(x.r, x.i, false);
			for (let b = 0; b < p.missing.length; b++) request(p, b, x.p);
		}
		// Room at the source left over, with nothing only this peer should fetch: another copy, rather than idle upload.
		for (const p of this.queue(key)) {
			const priority = this.priority(p, w), source = hs(priority).find((h) => h.source);
			if (held(p.r, priority)) continue;
			if (!source || !(source.weight > 0)) break;
			for (let b = 0; b < p.missing.length; b++) if (p.missing[b] && !p.asked[b].length) request(p, b, priority, true);
		}
	}

	/** The pieces on their way, extra critical first, then by `key`. */
	private queue(key: (p: Pending) => number): Pending[] {
		return [...this.pending.values()].sort((a, b) => Number(b.extraCritical) - Number(a.extraCritical) || key(a) - key(b));
	}

	/** The uplink is full: every link sending, and not stalled, waits for its queue to drain (one sending freely means
	 * the uplink has room; a stalled one can't use it). */
	private uplinkFull(now: number): boolean {
		const flowing = [...this.links.values()].filter((l) => !l.closed && l.sending && l.sending !== 'waiting' && now - l.lastSent <= FLOWING_MS);
		return flowing.length > 0 && flowing.every((l) => l.blocked);
	}

	/** Every TICK_MS: measure the lanes, note whether anything is being sent, hedge quiet blocks, ask for more. */
	private check() {
		const now = performance.now();
		for (const n of this.peers.values()) n.tick(now, this.prior(n));
		if (this.peers.size) {
			this.idle = [...this.idle, [...this.peers.values()].every((n) => n.idle())].slice(-SPARE_TICKS);
			this.full = [...this.full, this.uplinkFull(now)].slice(-SPARE_TICKS);
		} else { this.idle = []; this.full = []; }
		if (this.welcome && !this.source) {
			const plan = this.plan();
			reroute(plan, now);
			hedge(plan, now);
			this.unstick(now);
		}
		this.pump();
	}

	/** The pieces on their way, as the scheduler's ticks see them. */
	private plan(): Plan {
		const w = this.windows(), size = this.welcome!.sizes[VIDEO], head = this.headByte(), at = this.head.seconds;
		return { pending: [...this.pending.values()], priority: (p) => this.priority(p, w), holders: (extraCritical) => this.holders(extraCritical),
			ask: (n, p, b, priority, lane, why) => this.ask(n, p, b, priority, lane, why),
			// Once it plays: when the playhead reaches the block, through the film's index (or at its average bitrate) from
			// the anchored head.
			due: (p, b) => this.buffering || head === null || at === null ? null : p.r === VIDEO ? this.head.time(this.seconds, size, p.i * PIECE + b * BLOCK) - at : 0 };
	}

	/** Pieces on their way that no neighbour has or fetches (not counting those fetching them from here) can't come:
	 * neighbours waiting for their blocks are told so, and they aren't said to be fetched, until someone has them.
	 * Looked at again for these pieces when what a neighbour has, fetches or asks for them changes; for all of them
	 * when a neighbour comes or goes. */
	private recheck(pieces?: readonly [number, number][]) {
		if (!this.welcome || this.source || this.closed) return;
		const ps = pieces ? pieces.map(([r, i]) => this.pending.get(`${r}:${i}`)).filter((p): p is Pending => !!p) : [...this.pending.values()];
		if (!ps.length) return;
		const hs = this.holders(false);
		for (const p of ps) {
			const away = !hs.some((h) => h.has(p.r, p.i) || h.fetching(p.r, p.i));
			if (away === p.away) continue;
			p.away = away;
			if (away) for (const ws of p.waiting) for (const w of ws.splice(0)) w.rej(new Unavailable());
		}
	}

	/** Every BEAT_MS: the pieces completed since the last, the blocks completed of the others, and what it is fetching if
	 * that changed, to every neighbour. */
	private beat() {
		if (this.closed) return;
		this.beats++;
		this.announce();
		const fetching = this.fetching(), told = fetching.join();
		if (told !== this.told) for (const n of this.peers.values()) n.send({ t: 'fetching', pieces: fetching });
		this.told = told;
		if (this.beats % SECOND === 0) this.second();
		if (this.beats % PEX === 0) this.exchange();
		if (this.beats % REFRESH === 0) this.refresh();
		if (this.beats % CARD === 0) this.card();
	}
	/** The pieces and blocks completed and not yet told, to every neighbour: as they complete, so they can be asked of this
	 * peer at once, for what each hop adds to how long a block takes to go round. */
	private announce() {
		const have = this.done.slice(this.announced, this.announced + MAX_PIECES);
		this.announced += have.length;
		const whole = new Set(have.map(([r, i]) => `${r}:${i}`)), blocks = this.blocks.splice(0).filter(([r, i]) => !whole.has(`${r}:${i}`)).slice(-MAX_PIECES);
		if (have.length || blocks.length) for (const n of this.peers.values()) {
			if (have.length) n.send({ t: 'have', pieces: have });
			if (blocks.length) n.send({ t: 'blocks', blocks });
		}
	}
	/** Ask for more within PUMP_MS: what it can ask for changed, and pump is too much to run on each message. */
	private soon() {
		this.pumping ??= setTimeout(() => { this.pumping = undefined; this.pump(); }, PUMP_MS);
	}
	/** The pieces on their way: some of whose blocks it has asked for (one only waited for isn't coming yet). */
	private fetching(): [number, number][] {
		return [...this.pending.values()].filter((p) => !p.away && p.asked.some((a) => a.length)).slice(0, MAX_PIECES).map((p) => [p.r, p.i]);
	}

	/** Every second: this peer's upload measured and told; another neighbour dialled through the mesh while below the
	 * limit; complete neighbours left once complete. */
	private second() {
		const now = performance.now();
		this.measure(now);
		this.publishSelf();
		// While it buffers to start, what it has received over the last 2 s: a saturated sender gives one short of an even
		// share at least that (fair).
		this.rxSamples = this.buffering && !this.source && this.peers.size ? [...this.rxSamples, { at: now, bytes: this.startBytes }].slice(-3) : [];
		const s0 = this.rxSamples.length === 3 ? this.rxSamples[0] : null;
		const rate: Msg = { t: 'rate', ...this.forwarding(), ...(s0 && { rx: (this.startBytes - s0.bytes) / (now - s0.at) * 1000 }) };
		for (const n of this.peers.values()) n.send(rate);
		if (this.welcome && this.peers.size + this.dialling.size < this.limit()) {
			const next = this.next();
			// Only a pair that can't connect is remembered, and gossiped; a peer that was full, or didn't greet, rests.
			if (next) this.dial(next, false).catch((e: unknown) => {
				if (e instanceof ConnectionError && UNREACHABLE.includes(e.failure.stage)) this.overlay.fail(this.me, next);
				else this.rest(next);
			});
		}
		this.backToSource(now);
		this.toDirect(now);
		this.leaveSeeds();
	}

	/** A neighbour on a relay after a blip would otherwise stay there, and its lanes with it: the end with the smaller id
	 * (one end, or both would replace the link at once) tries a link without relays now and then, signalled over the one
	 * it has, which goes on carrying the film until the new one takes over. Not with a symmetric NAT at either end: there
	 * the relay is the path, and the try would open an allocation. */
	private toDirect(now: number) {
		for (const n of this.peers.values()) {
			if (this.me > n.id || this.natNow() === 'symmetric' || n.info.nat === 'symmetric' || !n.lanes.some((l) => l.link.relayed())) { this.directs.delete(n.id); continue; }
			const r = this.directs.get(n.id);
			if (!r) { this.directs.set(n.id, { at: now + DIRECT_MS, wait: DIRECT_MS, busy: false, tries: 0 }); continue; }
			if (r.busy || now < r.at) continue;
			r.busy = true;
			this.dialler.dial(n.id, { extra: true, once: true, ask: r.tries++ % 2 === 1 }).then(({ link }) => this.greetings.get(link)).catch(() => {}).finally(() => {
				r.busy = false;
				r.wait = Math.min(DIRECT_MAX_MS, r.wait * 2);
				r.at = performance.now() + r.wait;
			});
		}
	}

	/** The source, online and not a neighbour, while no neighbour says it is one of its own (their entries are fresh;
	 * a route further out may be stale), is dialled through Convex, whatever other neighbours this peer has: the
	 * source's links may all have dropped (a reload, a network out) while its viewers stayed neighbours of each other,
	 * and none of them is isolated. A dial to it as a further neighbour, if one is under way, is waited on first (the dialler makes one main link to a
	 * peer), and this one follows when that has failed. */
	private backToSource(now: number) {
		const src = this.sourceId, r = this.redial;
		if (src && this.peers.has(src)) { r.at = 0; r.wait = SOURCE_MS; return; }
		if (!src || r.busy || now < r.at || this.complete()) return;
		if ([...this.peers.keys()].some((id) => this.overlay.get(id)?.neighbours.includes(src))) return;
		r.busy = true;
		this.dial(src, true).catch(() => {
			r.at = performance.now() + r.wait;
			r.wait = Math.min(SOURCE_MAX_MS, r.wait * 2);
		}).finally(() => { r.busy = false; });
	}

	/** Capacity: the highest CAPACITY_S average upload seen. Spare: send queues empty over a quarter of the last 2 s.
	 * Saturated: neither, and its uplink full (uplinkFull) in most of the last 2 s. Want: under 90% of capacity for WANT_MS while it has pieces
	 * another peer lacks. */
	private measure(now: number) {
		const up = this.uploaded;
		this.samples = [...this.samples, { at: now, up }].slice(-(CAPACITY_S + 1));
		const first = this.samples[0], recent = this.samples[Math.max(0, this.samples.length - 3)];
		if (this.samples.length > CAPACITY_S) this.capacity = Math.max(this.capacity, ((up - first.up) / (now - first.at)) * 1000);
		const rate = now > recent.at ? ((up - recent.up) / (now - recent.at)) * 1000 : 0;
		this.spare = this.peers.size > 0 && this.idle.filter(Boolean).length > this.idle.length / 4;
		// Saturated: its uplink is what limits it, not what it is asked (its own best rate would say so of a peer asked
		// little): full in three-quarters of the samples.
		this.saturated = !this.spare && this.full.length > 0 && this.full.filter(Boolean).length >= 0.75 * this.full.length;
		const seen = this.saturated ? rate : this.forward.seen;
		this.forward = { c: Math.max(rate, seen), min: !seen || rate > seen, seen };
		// The neighbour limit still goes by time sending near its own best rate.
		const prev = this.samples.at(-2);
		if (!this.spare && this.capacity > 0 && rate >= 0.9 * this.capacity && prev) this.saturatedMs += now - prev.at;
		this.low = !this.capacity || rate < 0.9 * this.capacity ? this.low || now : 0;
		this.want = !!this.low && now - this.low >= WANT_MS && (!!this.source || this.progress() > 0) &&
			this.overlay.known().some((p) => p.id !== this.me && p.share < 1);
	}
	/** What it can forward, as hellos, its own entry and its rate messages carry it. */
	private forwarding(): { capacity: number; min?: true } { return { capacity: this.forward.c, ...(this.forward.min && { min: true as const }) }; }
	private publishSelf() {
		this.overlay.self({ neighbours: [...this.peers.keys()], share: this.progress(), ahead: this.ahead(), nat: this.natNow(), ...this.forwarding(),
			spare: this.spare, saturated: this.saturated, want: this.want });
	}

	/** Who to dial next as a further neighbour: the overlay's best candidate the session can signal without Convex. A complete peer wants nothing
	 * of complete ones. */
	private next(): string | undefined {
		const ids = new Set(this.peers.keys()), complete = this.complete(), lag = this.people.find((p) => p.id === this.me)?.lag ?? 0;
		return this.overlay.candidates(this.people, ids, { nat: this.natNow(), share: this.progress(), lag, relay: this.relayBrought })
			.find((c) => !this.dialling.has(c) && !this.dialler.dialling(c) && !this.resting(c) && !(complete && this.overlay.get(c)?.share === 1) && this.reachable(c));
	}
	/** `letGo`: this peer dropped it, so it is turned away too. Not one merely found full: that peer, turned away in turn
	 * when its own rest ends, would rest and turn this one away, and so on for good. */
	private rest(id: string, letGo = false) {
		const now = performance.now();
		for (const [k, r] of this.rests) if (r.until <= now) this.rests.delete(k);
		this.rests.set(id, { until: now + REST_MS, letGo });
	}
	private resting(id: string): boolean { return (this.rests.get(id)?.until ?? 0) > performance.now(); }
	private letGo(id: string): boolean { return this.resting(id) && !!this.rests.get(id)?.letGo; }

	/** Every CARD beats: this peer's card written afresh (once it knows who it is to the room), cards not refreshed lately
	 * forgotten, and those new since, to each neighbour that takes cards. */
	private card() {
		if (this.self) {
			const snap = this.telemetry(true);
			this.cards.own(cardOf(this.me, this.cardBefore, snap, { nat: this.natNow(), ...this.self.about() }));
			this.cardBefore = snap;
		}
		this.cards.expire(performance.now());
		for (const n of this.peers.values()) if (n.info.cards) for (const m of cardMessages(this.cards.changed(n.id))) n.send(m);
	}

	/** Every PEX beats: what changed in what this peer knows, to every neighbour; entries not heard of lately forgotten. */
	private exchange() {
		this.overlay.expire(ENTRY_STALE_MS, new Set(this.peers.keys()));
		this.publishSelf();
		const d = this.overlay.digest(false);
		if (d.peers.length || d.failed.length) for (const m of pexes(d)) for (const n of this.peers.values()) n.send(m);
	}

	/** A complete peer has nothing to get from neighbours that are complete too, the source among them: it leaves them
	 * room for peers that need what they have, while it keeps another neighbour and they aren't its only path. It tells
	 * the one it leaves its own entry first, whole: else that one, the source maybe with no other neighbour, would show
	 * its share as last heard (0, often) until the entry went stale. */
	private leaveSeeds() {
		if (this.source || this.peers.size < 2 || !this.complete()) return;
		const ids = new Set(this.peers.keys());
		for (const n of this.peers.values()) if (!this.leaving.has(n.id) && this.whole(n) && !this.overlay.onlyPath(n.id, ids)) {
			this.publishSelf();
			for (const m of pexes({ peers: [this.overlay.get(this.me)!], failed: [] })) n.send(m);
			this.leaving.add(n.id);
			setTimeout(() => { this.leaving.delete(n.id); n.close(); }, LEAVE_MS);
			return;
		}
	}
	/** A neighbour holds the whole film: by its share, which follows what it lets go, as its have-map doesn't. */
	private whole(n: Neighbour): boolean { return this.overlay.get(n.id)?.share === 1 && this.every((r, i) => n.has(r, i)); }
	private every(has: (r: number, i: number) => boolean): boolean {
		for (const r of [META, VIDEO]) for (let i = 0; i < this.count(r); i++) if (!has(r, i)) return false;
		return true;
	}

	/** Every REFRESH beats, over the limit, or at it with a candidate to dial instead: the least useful neighbour goes. */
	private refresh() {
		const given = this.given, sent = this.sentSince();
		this.given = new Map();
		this.out = new Map();
		for (const n of this.peers.values()) for (const { link } of n.lanes) this.out.set(link, link.bytesOut);
		// Over the limit (taken over it by bootstraps), it trims whether or not there is anyone to dial.
		if (this.peers.size < this.limit() || (this.peers.size === this.limit() && !this.next())) return;
		const worst = this.leastUseful(given, sent);
		if (!worst) return;
		this.rest(worst.id, true); // not dialled back at once, either way
		worst.close();
	}
	/** Bytes sent to each neighbour since the last refresh. */
	private sentSince(): Map<string, number> {
		const sent = new Map<string, number>();
		for (const n of this.peers.values()) for (const { link } of n.lanes) sent.set(n.id, (sent.get(n.id) ?? 0) + link.bytesOut - (this.out.get(link) ?? 0));
		return sent;
	}
	/** The least useful neighbour (overlay.ts leastUseful), if any. */
	private leastUseful(given: Map<string, number>, sent: Map<string, number>): Neighbour | undefined {
		const ids = new Set(this.peers.keys());
		const id = leastUseful([...this.peers.values()].map((n) => ({ id: n.id, idle: n.idle(), whole: this.whole(n), onlyPath: this.overlay.onlyPath(n.id, ids),
			lacksNothing: this.every((r, i) => !n.has(r, i) || this.holds(r, i)), gave: given.get(n.id) ?? 0, sent: sent.get(n.id) ?? 0, adopted: n.adopted })), performance.now());
		return id === undefined ? undefined : this.peers.get(id);
	}
	/** Taken over the limit by a bootstrap: the least useful neighbour goes, if there is one; otherwise it stays over
	 * until a refresh finds one. */
	private makeRoom() {
		if (this.peers.size <= this.limit()) return;
		const worst = this.leastUseful(this.given, this.sentSince());
		if (!worst) return;
		this.rest(worst.id, true);
		worst.close();
	}

	/** Whether this peer has the film's `span` seconds from `from`: every video piece from the byte the anchored head
	 * puts `from` at, for the bytes the film's index (or its average bitrate) puts in `span` seconds there (the source:
	 * all of it). The session's join waits for it (Session.reconcile). */
	covers(from: number, span: number): boolean {
		if (this.source) return true;
		const size = this.welcome?.sizes[VIDEO] ?? 0, byte = this.head.byte(this.seconds, size, from);
		if (byte === null) return false;
		const last = Math.min(size - 1, byte + this.head.bytes(this.seconds, size, span, from)!);
		for (let i = Math.floor(byte / PIECE); i <= Math.floor(last / PIECE); i++) if (!this.store.has(`${VIDEO}:${i}`)) return false;
		return true;
	}

	/** Whether this peer has, already, the film's bytes around the keyframe at or before `seconds`: what a picture of the
	 * film there takes, without playing it (render/scrub-preview.ts). Told by the film's index (Head.span): without
	 * one, false. */
	holdsAt(seconds: number): boolean {
		if (this.source) return true;
		const span = this.head.span(this.seconds, this.welcome?.sizes[VIDEO] ?? 0, seconds);
		if (!span) return false;
		const last = Math.min(Math.floor(span[1] / PIECE), this.count(VIDEO) - 1); // the piece the span ends in or at, whole: a reader may look a little past
		for (let i = Math.floor(span[0] / PIECE); i <= last; i++) if (!this.store.has(`${VIDEO}:${i}`)) return false;
		return true;
	}

	/** The film's bytes [start, end) if this peer has them all already; else null. Not the video's read (`read`): nothing
	 * is asked of anyone for them, no piece is made to come sooner, and the head stays where the video's reads put it. */
	async held(start: number, end: number): Promise<Bytes | null> {
		const size = this.welcome?.sizes[VIDEO] ?? 0;
		if (!(start >= 0 && end > start && end <= size)) return null;
		if (this.source) return new Uint8Array(await this.source.file.slice(start, end).arrayBuffer());
		const first = Math.floor(start / PIECE), last = Math.floor((end - 1) / PIECE);
		const parts = await Promise.all(Array.from({ length: last - first + 1 }, (_, k) =>
			this.store.peek(`${VIDEO}:${first + k}`, Math.max(0, start - (first + k) * PIECE), Math.min(PIECE, end - (first + k) * PIECE))));
		const out = new Uint8Array(end - start);
		let at = 0;
		for (const p of parts) { if (!p) return null; out.set(p, at); at += p.length; }
		return at === out.length ? out : null;
	}

	pieceAt(from: number): unknown {
		const byte = this.head.byte(this.seconds, this.welcome?.sizes[VIDEO] ?? 0, from);
		if (byte === null) return null;
		const i = Math.floor(byte / PIECE), key = `${VIDEO}:${i}`, p = this.pending.get(key);
		return { i, held: !!this.source || this.store.has(key), saved: this.store.retained(key), pending: p ? { left: p.left, extraCritical: p.extraCritical, asked: p.asked.flat().length } : null, starved: this.starved };
	}

	/** How much of the film this peer has, from 0 to 1. */
	progress() {
		if (this.source) return 1;
		const n = this.count(VIDEO);
		let have = 0;
		for (let i = 0; i < n; i++) if (this.store.has(`${VIDEO}:${i}`)) have++;
		return n ? have / n : 0;
	}

	/** How much of the film from the playhead on this peer has, from 0 to 1, by pieces: what is left to play (all of
	 * it until the playhead is known). The source has all of it. */
	ahead() {
		if (this.source) return 1;
		const n = this.count(VIDEO), b = this.welcome ? this.head.byte(this.seconds, this.welcome.sizes[VIDEO]) : null;
		const from = b === null ? 0 : Math.min(n - 1, Math.floor(b / PIECE));
		let have = 0;
		for (let i = from; i < n; i++) if (this.store.has(`${VIDEO}:${i}`)) have++;
		return n ? have / (n - from) : 0;
	}

	/** Seconds until this peer could play from `pos` (of `duration`, at `speed`) to the end without running out, at the
	 * rate its neighbours are sending: it gets the rest in order while it plays what it has. 0 once it can; Infinity if it
	 * never will, without disk to keep enough ahead; null while it can't tell (nothing measured yet). From the anchored
	 * head (head.ts): each missing piece needed when the film's index puts the playhead at it, or, without one, the rest
	 * of the film's bytes spread evenly over its duration. */
	wait(pos: number, duration: number, speed: number): number | null {
		if (this.source) return 0;
		if (!this.welcome || !this.loaded || !(duration > 0) || !Number.isFinite(duration) || !(speed > 0)) return null;
		const n = this.count(VIDEO), size = this.welcome.sizes[VIDEO], byte = this.head.byte(duration, size, Math.max(0, pos));
		const indexed = this.head.indexed(duration, size), time = indexed ? this.head.timer(duration, size) : null;
		const pieces: [number, number][] = []; // with an index: each piece's missing bytes, and the seconds until the playhead needs it
		let missing = 0;
		for (let i = byte === null ? n : Math.floor(byte / PIECE); i < n; i++) {
			if (this.store.has(`${VIDEO}:${i}`)) continue;
			const p = this.pending.get(`${VIDEO}:${i}`), bytes = p ? Math.min(p.buf.length, p.left * FRAME) : this.length(VIDEO, i);
			if (time) pieces.push([bytes, Math.max(0, time(Math.max(byte!, i * PIECE)) - pos) / speed]);
			else missing += bytes;
		}
		const rate = [...this.peers.values()].reduce((sum, n) => sum + Math.max(0, n.rate()), 0);
		const ahead = this.store.persistent ? Infinity : AHEAD_IN_MEMORY * PIECE;
		// With the film's index, each piece by when the playhead needs it; without, the rest spread evenly over the film.
		return indexed ? waitForPieces(pieces, rate, ahead) : waitFor(missing, rate, Math.max(0, duration - pos) / speed, ahead);
	}

	/** Bytes from `start` up to `end` (inclusive) or the end of their piece. `first`: the first read of a request, not
	 * the stream of one reading on. `given`: aborted when the reader gives the read up (the video's request cancelled,
	 * at a seek): its piece, if nothing else waits on it and the video isn't there, needn't come first any more (urgency).
	 * A read that can't say so waits until its piece comes, as far as the swarm knows. */
	async read(r: number, start: number, end: number, first: boolean, given?: AbortSignal) {
		const i = Math.floor(start / PIECE);
		const own = r === VIDEO && this.head.read(start, Math.min(end, (i + 1) * PIECE - 1), first, this.seconds, this.welcome?.sizes[VIDEO] ?? 0);
		if (r === VIDEO && i !== this.at) { this.at = i; this.urgency(); this.pump(); } // the piece a starved video read before isn't the one it waits on now
		// The head is anchored to the video's first read after a jump (head.ts), so the keyframe before where it joins, or
		// a seek back, is the head, not behind it. Buffering to start too, the read the video waits on goes first: it plays as
		// soon as it has it, not once the start window (asked in this peer's own order, with other viewers) is whole. A
		// starved video's reads go first wherever they are, and so does a read that starts a request of its own (head.ts),
		// wherever it is: the player is blocked on it (a seek; Matroska's first reads its Cues, holdsCues). A seeking video
		// counts as starved, buffering to start or not: mediabunny's reads for a seek join its read-ahead's request, so they
		// aren't a request's first, and the video waits on each until it lands. So a room seek has every guest's reads,
		// while their videos seek, asked extra critical at once, of the source too, in step. Buffering to start otherwise,
		// only the first of it: nothing waits on the rest until the video plays, and all the viewers would ask the source
		// for each piece they read, in step, at the top priority.
		const head = this.headPiece(), critical = this.buffering ? START_READ : this.windows().critical;
		const reader: Reader = { on: null, left: !!given?.aborted }, up = () => this.leaves(reader, true);
		given?.addEventListener('abort', up, { once: true });
		let data: Bytes;
		try { data = await this.piece(r, i, r !== VIDEO || this.starved || own || extraCriticalRead(i, head, critical), reader); }
		finally { given?.removeEventListener('abort', up); this.leaves(reader, false); }
		const c = this.cues, last = Math.min(end, (i + 1) * PIECE - 1);
		if (r === VIDEO && c && start < c.range[1] && last >= c.range[1] - 1) c.read = true; // the player has read them through
		return data.slice(start - i * PIECE, last + 1 - i * PIECE);
	}

	close() {
		this.closed = true;
		for (const timer of this.timers) clearInterval(timer);
		clearTimeout(this.pumping);
		this.dialler.close();
		this.store.close();
		for (const n of [...this.peers.values()]) n.close();
		for (const l of [...this.links.values()]) l.close();
		for (const p of this.pending.values()) p.reject(new Error('left the session'));
		this.pending.clear();
	}
}
