import { filmType, JOIN_BUFFER, MAX_FILM, MAX_KIDS, MAX_META, MEDIA_TYPE } from '../../../../convex/cowatchRules';
import { Pieces } from '../pieces';
import { extraCriticalRead, windows } from '../picker';
import { Head, type Index } from '../head';
import { buffered, linkTelemetry, type Telemetry } from '../telemetry';
import { CARD_MS, cardMessages, cardOf, Cards, parseCards, type Card, type CardSelf } from '../cards';
import { waitFor, waitForPieces } from '../wait';
import { t } from '../../i18n/index.svelte';
import { CHANNEL, Link } from './transport';
import { ConnectionError, DEFAULT_ICE, failure, FRAME, HEADER, signalBody, within, type Diagnostic, type Failure, type Ice, type Signal, type SignalBody } from '../webrtc';
export type { Signal } from '../webrtc';

// "Watch together" sessions (a room's mode 'tree'): the swarm as deployed before the mesh (../swarm.ts, "Watch
// together (P2P mesh)"), and still speaking its protocol, so tabs open across a deploy keep working.

/** The film and the learnsub travel peer to peer, down trees rooted at the original file or a complete cached seed: each peer gets them from one
 * parent and passes them on to at most MAX_KIDS children. Both are cut into 1 MiB pieces, and pieces into BLOCKs; a
 * peer asks its parent for blocks, the parent answers from what it has or asks its own parent first.
 *
 * A parent and child talk over LANES peer connections, not one: each is its own SCTP association with its own
 * congestion window, and a single one collapses on a lossy or long path (after a loss it can send almost nothing for
 * seconds). The first connection is signalled through Convex; the others through it. A block goes over whichever lane
 * has room, and an extra critical block that a lane is slow with is asked for on another too.
 *
 * Every peer fetches the whole film as fast as its parent sends it, from where its video is reading on (then wrapping
 * round to the start), keeping as much asked for on each lane as it delivers in a second. A block the video is waiting
 * for is extra critical, and one it will need soon is near: a parent sends extra critical blocks, for any child, before
 * others.
 *
 * Either endpoint may create the WebRTC offer, independently of which supplies the film. STUN is the default;
 * a deployment can supply authenticated TURN credentials when neither negotiation direction connects. */

export const PIECE = 1 << 20;
export const BLOCK = 1 << 18; // what a child asks for at once: a quarter piece, so an extra critical piece comes over several lanes
const BLOCKS = PIECE / BLOCK;
export const LANES = 8; // peer connections between a parent and a child: under random loss, throughput grows with each
const MAX_LANES = 12; // a parent accepts no more from one child
const NEAR = 32; // pieces past the one the video reads that are asked for before the rest
const AHEAD_IN_MEMORY = 96; // without disk to keep pieces on, how far ahead of its video a peer fetches
const LANE_S = 1; // a lane is kept this many seconds of what it delivers asked for
const MIN_ASKED = 2, MAX_ASKED = 64; // ... in blocks
const DIRECT_MS = 30_000, DIRECT_MAX_MS = 5 * 60_000; // a relayed parent is tried directly after this, doubling up to the max
const HEDGE_MS = 600; // an extra critical block on a lane that has delivered nothing for this long is asked for on another too
const FLOWING_MS = 500; // a link that has sent nothing for this long, while sending, doesn't hold back the others' blocks
const STUCK_MS = 2500; // a lane that delivered nothing for this long while owing blocks hands them to the others
const STALL_MS = 45_000; // ... and is given up on after this long
const TICK_MS = 200;
const DIAL_MS = 30_000;
const EXTRA_CRITICAL = 2, SOON = 1, LATER = 0;

/** Resource 0 is the meta JSON (the learnsub and the film's details), resource 1 the video file. */
export const META = 0, VIDEO = 1;
export type Welcome = { t: 'welcome'; sizes: [number, number]; video: { type: string; name: string } };
/** `cards` on an attach or a welcome: its sender takes telemetry cards (../cards.ts); a `cards` message goes only to one
 * that said so. */
type Msg = { t: 'attach'; cards?: true } | { t: 'full' } | (Welcome & { cards?: true }) | { t: 'req'; r: number; i: number; b: number; p: number } |
	{ t: 'drop'; r: number; i: number; b: number } | { t: 'lane'; lane: string; s: SignalBody } | { t: 'cards'; cards: Card[] };
type Bytes = Uint8Array<ArrayBuffer>;

/** A peer's message, checked: a welcome's sizes are capped (MAX_META, MAX_FILM) and its type is a media type; a bad card
 * is left out, not a failure (../cards.ts). */
export function message(value: unknown): Msg {
	if (value && typeof value === 'object' && 't' in value) {
		const takes = 'cards' in value && value.cards === true && { cards: true as const };
		if (value.t === 'attach') return { t: 'attach', ...takes };
		if (value.t === 'full') return { t: 'full' };
		if ((value.t === 'req' || value.t === 'drop') && 'r' in value && 'i' in value && 'b' in value && (value.r === META || value.r === VIDEO) &&
			Number.isInteger(value.i) && Number(value.i) >= 0 && Number.isInteger(value.b) && Number(value.b) >= 0 && Number(value.b) < BLOCKS) {
			const base = { r: value.r, i: Number(value.i), b: Number(value.b) };
			if (value.t === 'drop') return { t: 'drop', ...base };
			if ('p' in value && (value.p === EXTRA_CRITICAL || value.p === SOON || value.p === LATER)) return { t: 'req', ...base, p: value.p };
		}
		if (value.t === 'lane' && 'lane' in value && typeof value.lane === 'string' && value.lane.length <= 128 && 's' in value)
			return { t: 'lane', lane: value.lane, s: signalBody(value.s) };
		if (value.t === 'welcome' && 'sizes' in value && Array.isArray(value.sizes) && value.sizes.length === 2 &&
			value.sizes.every((s: unknown) => Number.isSafeInteger(s) && Number(s) > 0) && value.sizes[META] <= MAX_META && value.sizes[VIDEO] <= MAX_FILM &&
			'video' in value && value.video && typeof value.video === 'object' &&
			'type' in value.video && typeof value.video.type === 'string' && MEDIA_TYPE.test(value.video.type) &&
			'name' in value.video && typeof value.video.name === 'string' && value.video.name.length <= 300)
			return { t: 'welcome', sizes: [value.sizes[0], value.sizes[1]], video: { type: value.video.type, name: value.video.name }, ...takes };
		if (value.t === 'cards') return { t: 'cards', cards: parseCards('cards' in value ? value.cards : undefined) };
	}
	throw failure('welcome', t('cowatch.failure.invalidApp'));
}

/** A film's details as the room has them (convex/cowatch.ts putOn), which a peer's welcome must match. */
export type Expected = { size: number; type: string };
export const matches = (w: Welcome, e: Expected | null) => !e || (w.sizes[VIDEO] === e.size && w.video.type === filmType(e.type));

const rid = () => Math.random().toString(36).slice(2, 10);

/** A lane to the parent, as the child sees it. `owed`: blocks asked for on it and not yet arrived. */
type Lane = { link: Link; owed: Set<string>; last: number; since: number; got: number; rate: number; mark: { at: number; got: number }; stuck: boolean };
type Asked = { lane: Lane; at: number; p: number };
/** A piece on its way: which of its frames have come, and where each of its blocks was asked for. */
type Pending = {
	r: number; i: number; buf: Bytes; frames: Uint8Array; left: number; missing: number[]; asked: Asked[][];
	extraCritical: boolean; waiting: (() => void)[][]; promise: Promise<Bytes>; resolve: (b: Bytes) => void; reject: (e: Error) => void
};
const blockKey = (r: number, i: number, b: number) => `${r}:${i}:${b}`;

export class Swarm {
	parent: Link | null = null;
	readonly kids = new Set<Link>();
	welcome: Welcome | null;
	/** Peer connections to open to a parent. */
	width = LANES;
	onchange: () => void = () => {};
	onparentlost: (problem?: Failure) => void = () => {};
	ondiagnostic: (d: Diagnostic, remote: string) => void = () => {};
	/** Who it is to the room, who the room has, and its STUN probe: while null it writes no card and takes none. */
	self: CardSelf | null = null;
	readonly diagnostics = new Map<string, Diagnostic>();
	lastFailure: Failure | null = null;
	/** A piece of the film arrived. */
	onpiece: () => void = () => {};
	/** Bytes of frames received from the parent and sent to children, over every lane. */
	downloaded = 0;
	uploaded = 0;
	/** Of the bytes received, those that came twice: a block asked for on a second lane arriving on both. */
	duplicated = 0;
	private links = new Map<string, Link>();
	private reversed = new Set<string>(); // Download attempts asking the supplier to create the offer.
	private retired = new Set<string>(); // Ignore late descriptions/candidates from cancelled attempts.
	private preferred = new Map<string, boolean>(); // The negotiation direction that actually worked for this pair.
	private earlyIce = new Map<string, { from: string; candidates: (RTCIceCandidateInit | null)[]; timer: ReturnType<typeof setTimeout> }>();
	private store: Pieces;
	private loaded = false; // the pieces already on disk are known
	private dialling = 0; // lanes being opened
	private described = false;
	readonly ready: Promise<void>;
	private lanes: Lane[] = []; // to the parent; the first is the parent link's own
	private direct = { at: 0, wait: DIRECT_MS, busy: false, tries: 0 }; // the relayed parent's next try at a direct link
	private opening = new Map<string, Link>(); // lanes to the parent being connected
	private reopened = 0; // lanes opened again to this parent after one closed: it stops, in case the path refuses them
	private kidLanes = new Map<Link, Map<string, Link>>(); // each child's lanes besides its first
	private pending = new Map<string, Pending>();
	private extraCritical = new Set<string>(); // pieces this peer's video, or a child's, waits for
	private at = 0; // the piece of the film this peer's video last read
	private head = new Head(); // the video's playhead, in seconds and in the film's bytes
	private buffering = true; // ... whether it is buffering to start (joining), not yet playing
	private starved = false; // ... and whether it waits for data while it should play
	private seconds = 0; // the film's duration
	private tick: ReturnType<typeof setInterval> | undefined;
	private nudges: (() => void)[] = [];
	private cards = new Cards(); // its own telemetry card and the newest of each room peer's
	private cardBefore: Telemetry | null = null; // its telemetry at its previous card
	private carded = new WeakSet<Link>(); // the parent's and children's first links whose other end takes cards
	private cardTick: ReturnType<typeof setInterval>;
	private closed = false;

	/** One swarm per film put on. `source`: the file, on the peer that put it on. */
	constructor(
		readonly film: string,
		private signal: (to: string, s: Signal) => Promise<unknown>,
		private source: { meta: Uint8Array<ArrayBuffer>; file: File } | null,
		private ice: Ice = async () => DEFAULT_ICE,
		/** On a peer without the file: what the room says the film is. */
		private expected: Expected | null = null
	) {
		this.store = new Pieces(source ? null : film);
		this.store.onchange = () => { if (!this.closed) this.onpiece(); };
		this.welcome = source && {
			t: 'welcome',
			sizes: [source.meta.length, source.file.size],
			video: { type: filmType(source.file.type), name: source.file.name.slice(0, 300) }
		};
		this.ready = this.restore();
		this.cardTick = setInterval(() => this.card(), CARD_MS);
	}

	private async restore(): Promise<void> {
		await this.store.ready;
		if (this.closed) return;
		if (!this.source) {
			const info = await this.store.info();
			if (info) {
				try {
					const welcome = message(info);
					if (welcome.t === 'welcome' && matches(welcome, this.expected)) {
						this.welcome = welcome;
						await this.store.validate(welcome.sizes, PIECE);
						this.described = true;
					}
				} catch { /* A malformed old descriptor is not an available seed; obtain a fresh welcome. */ }
			}
		}
		if (this.closed) return;
		this.loaded = true;
		this.pump();
		this.onpiece();
	}

	get readyState(): boolean { return this.loaded; }
	get persistent(): boolean { return this.store.persistent; }
	/** Its parent and children as its links show them (the tree tells no NAT classes, nor what others hold), and its own
	 * buffer; `measure`: measure each one's path again (a later call sees it). */
	telemetry(measure = false): Telemetry {
		const one = (kind: 'parent' | 'child', lanes: Link[]) => {
			if (measure) void lanes[0].measure();
			return linkTelemetry(lanes[0].remote, kind, lanes);
		};
		const links = [...this.parent ? [one('parent', this.lanes.length ? this.lanes.map((l) => l.link) : [this.parent])] : [],
			...[...this.kids].map((k) => one('child', [k, ...this.kidLanes.get(k)?.values() ?? []]))];
		const size = this.welcome?.sizes[VIDEO] ?? 0, from = this.head.seconds;
		const own = from === null || !size || !(this.seconds > 0) ? undefined : buffered({ from: Math.max(0, from), duration: this.seconds,
			count: this.count(VIDEO), piece: PIECE, has: (i) => !!this.source || this.store.has(`${VIDEO}:${i}`),
			byteAt: (s) => this.head.byte(this.seconds, size, s), timeAt: this.head.timer(this.seconds, size) });
		return { at: performance.now(), links, nats: {}, ...(own !== undefined && { buffer: own }), cards: this.self ? this.cards.list(this.self.me) : [] };
	}
	complete(): boolean {
		if (this.source) return true;
		if (!this.loaded || !this.described || !this.store.persistent || !this.welcome) return false;
		for (const r of [META, VIDEO]) for (let i = 0; i < this.count(r); i++) if (!this.store.retained(`${r}:${i}`)) return false;
		return true;
	}

	/** `relay`: with the session's relays. `publish`: how its signals reach the other end; Convex unless the link is a
	 * further lane of one already open. */
	private async connect(remote: string, id: string, role: Diagnostic['role'], relay: boolean, publish?: (s: SignalBody) => Promise<unknown>): Promise<Link> {
		let config: RTCConfiguration;
		try { config = await within(this.ice(relay), 10_000, () => failure('setup', t('cowatch.failure.iceConfigTimeout'))); }
		catch (e) { throw e instanceof ConnectionError ? e : failure('setup', t('cowatch.failure.iceConfigFail'), e); }
		if (this.closed) throw failure('setup', t('cowatch.failure.connectionsClosed'));
		let pc: RTCPeerConnection;
		try { pc = new RTCPeerConnection(config); } catch (e) { throw failure('setup', t('cowatch.failure.webrtcStart'), e); }
		let reported = false;
		const link = new Link(remote, id, pc, role, publish ?? ((s) => this.signal(remote, { ...s, film: this.film, link: id } as Signal)), publish ? () => {} : (d) => {
			this.diagnostics.set(d.link, d);
			while (this.diagnostics.size > 12) this.diagnostics.delete(this.diagnostics.keys().next().value!);
			this.ondiagnostic(d, remote);
			if (d.failure?.stage === 'transfer' && !reported) {
				reported = true;
				void this.signal(remote, { k: 'error', film: this.film, link: id, stage: 'transfer' }).catch(() => {});
			}
		}, relay);
		this.links.set(id, link);
		link.onclose = () => {
			this.links.delete(id);
			this.reversed.delete(id);
			this.retire(id);
		};
		return link;
	}

	private retire(id: string): void {
		this.retired.add(id);
		while (this.retired.size > 256) this.retired.delete(this.retired.values().next().value!);
		const early = this.earlyIce.get(id);
		if (early) clearTimeout(early.timer);
		this.earlyIce.delete(id);
	}

	/** Connect to the first of these peers that answers and has room for a child; the second try at each the
	 * other way, with the session's relays only if the first found no path. */
	async attach(candidates: string[]): Promise<Link | null> {
		await this.ready;
		this.lastFailure = null;
		for (let at = 0; at < candidates.length && !this.closed; at += 3) {
			const group = { done: false, links: new Set<Link>() };
			const tries = candidates.slice(at, at + 3).map(async (c) => {
				const reverse = this.preferred.get(c) ?? false;
				try { const link = await this.dial(c, reverse, false, group); this.preferred.set(c, reverse); return link; }
				catch (e) {
					if (group.done || this.closed || (e instanceof ConnectionError && e.failure.stage === 'welcome')) throw e;
					const link = await this.dial(c, !reverse, e instanceof ConnectionError && e.failure.stage === 'ice', group);
					this.preferred.set(c, !reverse);
					return link;
				}
			});
			try {
				const link = await Promise.any(tries);
				group.done = true;
				for (const pending of group.links) if (pending !== link) pending.close();
				for (const t of tries) t.then((l) => l !== link && l.close(), () => {});
				if (this.closed) return link.close(), null;
				this.adopt(link);
				return link;
			} catch (e) {
				group.done = true;
				const errors: unknown[] = e instanceof AggregateError ? e.errors : [e];
				this.lastFailure = errors.find((e): e is ConnectionError => e instanceof ConnectionError)?.failure ?? failure('setup', t('cowatch.failure.noPeer')).failure;
			}
		}
		return null;
	}

	private async dial(remote: string, reverse: boolean, relay: boolean, group: { done: boolean; links: Set<Link> }): Promise<Link> {
		const link = await this.connect(remote, rid(), reverse ? 'answerer' : 'offerer', relay), pc = link.pc;
		link.transfer = 'download';
		try {
			if (group.done) throw failure('setup', t('cowatch.failure.anotherSelected'));
			group.links.add(link);
			if (reverse) {
				this.reversed.add(link.id);
				pc.ondatachannel = (e) => link.channel(e.channel);
				link.setStage('signalling');
				await within(this.signal(remote, { k: 'reverse', film: this.film, link: link.id }), 10_000,
					() => failure('signalling', t('cowatch.failure.reverseTimeout')));
			} else {
				link.channel(pc.createDataChannel(CHANNEL, { ordered: true }));
				await link.describe('offer');
			}
			await link.ready(DIAL_MS);
			link.setStage('welcome');
			const reply = await link.wait<Msg>(8000, 'welcome', t('cowatch.failure.noWelcome'), (res) => {
				link.onjson = (m) => res(message(m));
				link.send({ t: 'attach', cards: true });
				return () => { link.onjson = () => {}; };
			});
			if (reply.t !== 'welcome') throw failure('welcome', t('cowatch.failure.noRoom'));
			const { cards, ...welcome } = reply; // kept without `cards`: the next parent's welcome must match it byte for byte
			if (!matches(welcome, this.expected)) throw failure('welcome', t('cowatch.failure.filmMismatch'));
			if (this.welcome && JSON.stringify(this.welcome) !== JSON.stringify(welcome)) throw failure('welcome', t('cowatch.failure.descriptorMismatch'));
			this.welcome = welcome;
			await this.store.validate(welcome.sizes, PIECE);
			await this.store.describe(welcome);
			this.described = this.store.persistent;
			if (link.closed) throw failure('welcome', t('cowatch.failure.leftEarly'));
			if (cards) this.carded.add(link);
			return link;
		} catch (e) {
			const error = e instanceof ConnectionError ? e : failure(link.stage, t('cowatch.failure.attemptFailed'), e);
			link.fail(error);
			void this.signal(remote, { k: 'cancel', film: this.film, link: link.id }).catch(() => {});
			throw error;
		} finally {
			group.links.delete(link);
		}
	}

	private adopt(link: Link) {
		this.parent = link;
		this.reopened = 0;
		link.onjson = (m) => this.fromParent(link, message(m));
		link.setStage('transfer');
		this.addLane(link);
		const cleanup = link.onclose;
		link.onclose = () => {
			cleanup();
			if (this.parent !== link) return;
			this.parent = null;
			this.cards.drop(link.remote);
			for (const l of [...this.opening.values(), ...this.lanes.map((l) => l.link)]) l.close();
			this.lanes = [];
			for (const p of this.pending.values()) p.asked = p.asked.map(() => []);
			clearInterval(this.tick);
			this.tick = undefined;
			this.onchange();
			if (!this.closed) this.onparentlost(link.problem);
		};
		this.tick = setInterval(() => this.check(), TICK_MS);
		for (let k = 1; k < this.width; k++) void this.openLane(link).catch(() => {});
		this.sendCards(link, true);
		this.onchange();
		this.pump();
		this.onpiece(); // it may have the film already
	}

	/** A parent on a relay after a blip would otherwise stay there, its lanes with it, and this peer would take no children:
	 * it tries a link without relays now and then, and keeps it if that isn't relayed either. The relayed one goes on
	 * carrying the film meanwhile. */
	private toDirect(now: number) {
		const parent = this.parent, r = this.direct;
		if (!parent || !(parent.relayed() || this.lanes.some((l) => l.link.relayed()))) { r.at = 0; r.wait = DIRECT_MS; return; }
		if (!r.at) r.at = now + DIRECT_MS;
		if (r.busy || now < r.at) return;
		r.busy = true;
		this.dial(parent.remote, r.tries++ % 2 === 1, false, { done: false, links: new Set() }).then(async (link) => {
			await link.measure();
			if (this.closed || this.parent !== parent || link.relayed()) return link.close();
			this.replaceParent(link);
		}).catch(() => {}).finally(() => {
			r.busy = false;
			r.wait = Math.min(DIRECT_MAX_MS, r.wait * 2);
			r.at = performance.now() + r.wait;
		});
	}
	/** The same parent over `link`: what was asked of the old lanes is asked again on the new. Not a parent lost. */
	private replaceParent(link: Link) {
		const old = [...this.opening.values(), ...this.lanes.map((l) => l.link)];
		this.parent = link; // the old link's close finds it isn't the parent
		this.lanes = [];
		for (const p of this.pending.values()) p.asked = p.asked.map(() => []);
		clearInterval(this.tick);
		for (const l of old) l.close();
		this.adopt(link);
	}

	private addLane(link: Link) {
		const lane: Lane = { link, owed: new Set(), last: performance.now(), since: performance.now(), got: 0, rate: 0, mark: { at: performance.now(), got: 0 }, stuck: false };
		this.lanes.push(lane);
		link.onbinary = (b) => this.frame(lane, b);
		if (link !== this.parent) {
			const cleanup = link.onclose;
			link.onclose = () => {
				cleanup();
				this.lanes = this.lanes.filter((l) => l !== lane);
				this.pump(); // its blocks go to the other lanes
				this.replace();
			};
		}
		this.pump();
	}

	/** A lane closed or never opened: open another in a while, as long as the parent stays. */
	private replace() {
		const parent = this.parent;
		if (!parent || this.closed || this.reopened >= 2 * this.width) return;
		this.reopened++;
		setTimeout(() => {
			if (this.parent === parent && !this.closed && this.lanes.length + this.opening.size < this.width) void this.openLane(parent).catch(() => {});
		}, 3000);
	}

	/** Another peer connection to the parent, while it is being opened counted in `dialling`. */
	private async openLane(parent: Link): Promise<void> {
		this.dialling++;
		try { await this.dialLane(parent); }
		finally { this.dialling--; this.pump(); }
	}
	/** Signalled over the first; with relays if that asked for them. */
	private async dialLane(parent: Link): Promise<void> {
		const id = rid(), link = await this.connect(parent.remote, id, 'offerer', parent.relay, async (s) => parent.send({ t: 'lane', lane: id, s }));
		if (this.parent !== parent) return link.close();
		link.transfer = 'download';
		this.opening.set(id, link);
		try {
			link.channel(link.pc.createDataChannel(CHANNEL, { ordered: false }));
			await link.describe('offer');
			await link.ready(DIAL_MS);
			if (this.parent !== parent) return link.close();
			link.setStage('transfer');
			this.addLane(link);
		} catch (e) {
			link.fail(e instanceof ConnectionError ? e : failure(link.stage, t('cowatch.failure.attemptFailed'), e));
			this.opening.delete(id);
			this.replace();
		} finally {
			this.opening.delete(id);
		}
	}

	/** The parent's cards, and its side of a lane's negotiation. */
	private async fromParent(parent: Link, m: Msg) {
		if (m.t === 'cards' && this.self) this.cards.merge(m.cards, parent.remote, this.self.me, this.self.member);
		if (m.t !== 'lane') return;
		const link = this.opening.get(m.lane);
		if (!link) return;
		try {
			if (m.s.k === 'answer' && !link.pc.remoteDescription) await link.description('answer', m.s.sdp);
			else if (m.s.k === 'ice') for (const c of m.s.candidates) await link.candidate(c);
			else if (m.s.k === 'cancel' || m.s.k === 'error') link.close();
		} catch (e) { link.fail(e instanceof ConnectionError ? e : failure('answer', t('cowatch.failure.answerApply'), e)); }
	}

	/** An offer or answer from another peer, through Convex. */
	async onSignal(from: string, s: Signal) {
		if (this.closed || s.film !== this.film || this.retired.has(s.link)) return;
		const existing = this.links.get(s.link);
		if (existing && existing.remote !== from) return;
		if (s.k === 'cancel') { existing?.close(); this.retire(s.link); return; }
		if (s.k === 'error') { existing?.fail(failure(s.stage, t('cowatch.failure.remoteFailed', { stage: s.stage }))); return; }
		if (s.k === 'ice') {
			if (existing) {
				try { for (const c of s.candidates) await existing.candidate(c); } catch (e) { existing.fail(e instanceof ConnectionError ? e : failure('ice', t('cowatch.failure.candidateApply'), e)); }
			} else {
				// Candidate notifications can overtake their offer. Bound and expire orphaned links.
				let early = this.earlyIce.get(s.link);
				if (!early && this.earlyIce.size < 32) {
					early = { from, candidates: [], timer: setTimeout(() => this.earlyIce.delete(s.link), DIAL_MS) };
					this.earlyIce.set(s.link, early);
				}
				if (early?.from === from) early.candidates.push(...s.candidates.slice(0, 128 - early.candidates.length));
			}
			return;
		}
		if (s.k === 'answer') {
			const link = existing;
			if (link && link.role === 'offerer' && !link.closed && !link.pc.remoteDescription) {
				try { await link.description('answer', s.sdp); } catch (e) { link.fail(e instanceof ConnectionError ? e : failure('answer', t('cowatch.failure.answerApply'), e)); }
			}
			return;
		}
		if (existing) {
			if (s.k === 'offer' && this.reversed.has(s.link) && !existing.pc.remoteDescription) {
				try { await existing.description('offer', s.sdp); await existing.describe('answer'); }
				catch (e) { existing.fail(e instanceof ConnectionError ? e : failure('answer', t('cowatch.failure.reverseAnswer'), e)); }
			}
			return;
		}
		const link = await this.connect(from, s.link, s.k === 'reverse' ? 'offerer' : 'answerer', false), pc = link.pc;
		if (this.retired.has(s.link)) return link.close();
		link.transfer = 'upload';
		if (s.k === 'offer') pc.ondatachannel = (e) => link.channel(e.channel);
		const drop = setTimeout(() => !this.kids.has(link) && link.fail(failure(link.stage, t('cowatch.failure.incomingUnfinished'))), DIAL_MS + 10_000);
		const cleanup = link.onclose;
		link.onclose = () => {
			clearTimeout(drop);
			cleanup();
			for (const lane of this.kidLanes.get(link)?.values() ?? []) lane.close();
			this.kidLanes.delete(link);
			if (this.kids.delete(link)) { this.cards.drop(link.remote); this.onchange(); }
			this.nudge();
		};
		link.onjson = (m) => this.fromKid(link, link, message(m));
		try {
			const early = this.earlyIce.get(s.link);
			if (early) { clearTimeout(early.timer); this.earlyIce.delete(s.link); }
			if (early?.from === from) for (const c of early.candidates) await link.candidate(c);
			if (s.k === 'reverse') {
				link.channel(pc.createDataChannel(CHANNEL, { ordered: true }));
				await link.describe('offer');
			} else {
				await link.description('offer', s.sdp);
				await link.describe('answer');
			}
		} catch (e) {
			const error = e instanceof ConnectionError ? e : failure(link.stage, t('cowatch.failure.offerAnswer'), e);
			link.fail(error);
			await this.signal(from, { k: 'error', film: this.film, link: s.link, stage: error.failure.stage }).catch(() => {});
		}
	}

	/** A message from a child: `kid` is its first link, `link` the lane it came on. */
	private fromKid(kid: Link, link: Link, m: Msg) {
		if (m.t === 'attach' && link === kid) {
			// Only a peer with the film (or on its way to it) can pass it on; not one whose parent link goes through a relay,
			// unless it has the whole film: then it serves its own copy and its children put nothing through the relay.
			const complete = this.complete();
			if (this.kids.size >= MAX_KIDS || !this.welcome || (!this.source && !this.parent && !complete) || (this.parent?.relayed() && !complete))
				return link.send({ t: 'full' }), void link.close();
			this.kids.add(link);
			link.send(m.cards ? { ...this.welcome, cards: true } : this.welcome);
			// Its cards come at the next card(), not now: until it adopts this peer (after its welcome is stored) it drops
			// anything else. Nothing has been sent to it yet, so `changed` gives it every card but its own.
			if (m.cards) this.carded.add(link);
			this.onchange();
		} else if (m.t === 'lane' && link === kid && this.kids.has(kid)) {
			void this.kidLane(kid, m.lane, m.s);
		} else if (m.t === 'req' && this.kids.has(kid)) {
			if (m.i >= this.count(m.r) || m.i * PIECE + m.b * BLOCK >= this.welcome!.sizes[m.r]) throw failure('transfer', t('cowatch.failure.pastEnd'));
			const key = blockKey(m.r, m.i, m.b);
			if (link.sending === key || link.sent.has(key)) return; // a higher-priority ask for a block already on its way
			const ask = link.asks.find((a) => a.r === m.r && a.i === m.i && a.b === m.b);
			if (ask) ask.p = Math.max(ask.p, m.p);
			else link.asks.push({ r: m.r, i: m.i, b: m.b, p: m.p });
			// Get it here, hurried if it's extra critical.
			if (!this.source && !this.store.has(`${m.r}:${m.i}`)) this.piece(m.r, m.i, m.p === EXTRA_CRITICAL).catch(() => {});
			this.serve(link);
			this.nudge();
		} else if (m.t === 'cards' && this.kids.has(kid) && this.self) {
			this.cards.merge(m.cards, kid.remote, this.self.me, this.self.member);
		} else if (m.t === 'drop') {
			const k = link.asks.findIndex((a) => a.r === m.r && a.i === m.i && a.b === m.b);
			if (k >= 0) link.asks.splice(k, 1);
			if (link.sending === blockKey(m.r, m.i, m.b)) link.dropped = link.sending; // the rest of it isn't needed
		}
	}

	/** A child's further lane, negotiated over its first. */
	private async kidLane(kid: Link, id: string, s: SignalBody) {
		let lanes = this.kidLanes.get(kid);
		if (!lanes) this.kidLanes.set(kid, lanes = new Map());
		let link = lanes.get(id);
		try {
			if (s.k === 'offer' && !link) {
				if (lanes.size >= MAX_LANES - 1 || this.retired.has(id) || this.links.has(id)) return;
				const lane = link = await this.connect(kid.remote, id, 'answerer', kid.relay, async (s) => kid.send({ t: 'lane', lane: id, s }));
				if (kid.closed) return lane.close();
				lanes.set(id, lane);
				lane.transfer = 'upload';
				const cleanup = lane.onclose;
				lane.onclose = () => { cleanup(); lanes.delete(id); this.nudge(); };
				lane.onjson = (m) => this.fromKid(kid, lane, message(m));
				lane.pc.ondatachannel = (e) => lane.channel(e.channel);
				await lane.description('offer', s.sdp);
				await lane.describe('answer');
			} else if (link && s.k === 'ice') for (const c of s.candidates) await link.candidate(c);
			else if (link && (s.k === 'cancel' || s.k === 'error')) link.close();
		} catch (e) { link?.fail(e instanceof ConnectionError ? e : failure('answer', t('cowatch.failure.offerAnswer'), e)); }
	}

	/** Every lane to every child, the first ones included. */
	private *uploads(): Generator<Link> {
		for (const kid of this.kids) {
			yield kid;
			yield* this.kidLanes.get(kid)?.values() ?? [];
		}
	}

	/** Whether a block can go at once: the source has everything; others what they've got. */
	private servable(a: { r: number; i: number; b: number }): boolean {
		if (this.source || this.store.has(`${a.r}:${a.i}`)) return true;
		const p = this.pending.get(`${a.r}:${a.i}`);
		return !!p && p.missing[a.b] === 0;
	}

	/** Whether another lane is sending, or about to send, an extra critical block: blocks that can wait leave it the
	 * upload. A lane whose association has stalled doesn't count: it can't use the upload, and holding the others back for
	 * it would stall everything. */
	private extraCriticalElsewhere(link: Link): boolean {
		const now = performance.now();
		for (const l of this.uploads()) {
			if (l === link || l.closed || (l.sending && now - l.lastSent > FLOWING_MS)) continue;
			if (l.extraCriticalSince > now - 1000 || l.asks.some((a) => a.p === EXTRA_CRITICAL && this.servable(a))) return true;
		}
		return false;
	}

	private nudge() { for (const n of this.nudges.splice(0)) n(); }
	private nudged(ms: number) { return new Promise<void>((res) => { this.nudges.push(res); setTimeout(res, ms); }); }

	/** Send a lane the blocks asked for on it: the highest priority first, then those this peer has, then in the order asked. */
	private async serve(link: Link) {
		if (link.sending) return;
		while (!link.closed && link.asks.length && !this.closed) {
			let k = 0;
			for (let j = 1; j < link.asks.length; j++) {
				const a = link.asks[j], best = link.asks[k];
				if (a.p > best.p || (a.p === best.p && !this.servable(best) && this.servable(a))) k = j;
			}
			const a = link.asks[k];
			if (a.p < EXTRA_CRITICAL && this.extraCriticalElsewhere(link)) {
				link.sending = 'waiting';
				await this.nudged(100);
				link.sending = null;
				continue;
			}
			link.asks.splice(k, 1);
			const key = blockKey(a.r, a.i, a.b);
			link.sending = key;
			if (a.p === EXTRA_CRITICAL) link.extraCriticalSince = performance.now();
			try {
				const data = await this.block(a.r, a.i, a.b, a.p === EXTRA_CRITICAL), before = link.bytesOut;
				try { await link.sendBlock(a.r, a.i, a.b * BLOCK, data, () => link.dropped === key); }
				finally { this.uploaded += link.bytesOut - before; }
				link.sent.add(key);
			} catch (e) {
				link.fail(e instanceof ConnectionError ? e : failure('transfer', t('cowatch.failure.pieceSend'), e));
			} finally {
				link.sending = link.dropped = null;
				link.extraCriticalSince = 0;
				this.nudge();
			}
		}
	}

	/** Pieces of a resource; the last is short. */
	count(r: number) {
		return this.welcome ? Math.ceil(this.welcome.sizes[r] / PIECE) : 0;
	}
	private length(r: number, i: number) {
		return Math.min(PIECE, this.welcome!.sizes[r] - i * PIECE);
	}

	/** Piece `i` of resource `r`: from the source's file, what this peer has, or the parent (waiting for one if need be).
	 * `extraCritical`: something is waiting for it, so the parent sends it before the others asked for. */
	piece(r: number, i: number, extraCritical = false): Promise<Bytes> {
		const s = this.source;
		if (s) return r === META ? Promise.resolve(s.meta.slice(i * PIECE, (i + 1) * PIECE)) : s.file.slice(i * PIECE, (i + 1) * PIECE).arrayBuffer().then((b) => new Uint8Array(b));
		const key = `${r}:${i}`;
		const p = this.pending.get(key);
		if (p) {
			if (extraCritical && !p.extraCritical) {
				p.extraCritical = true;
				this.extraCritical.add(key);
				// Blocks already asked for: ask again, urgently, on the same lanes.
				for (let b = 0; b < p.asked.length; b++) if (p.missing[b]) for (const a of p.asked[b]) if (a.p < EXTRA_CRITICAL) {
					a.p = EXTRA_CRITICAL;
					this.ask(a.lane, p, b, EXTRA_CRITICAL, false);
				}
				this.pump();
			}
			return p.promise;
		}
		if (this.store.has(key)) return this.store.get(key).catch(() => this.piece(r, i, extraCritical));
		if (!this.welcome || i >= this.count(r)) return Promise.reject(new Error('past the end'));
		const pend = this.expect(r, i, extraCritical);
		this.pump();
		return pend.promise;
	}

	/** Block `b` of a piece, as soon as it has come, without waiting for the rest of the piece. */
	private async block(r: number, i: number, b: number, extraCritical: boolean): Promise<Bytes> {
		const start = b * BLOCK, end = Math.min(start + BLOCK, this.length(r, i)), s = this.source;
		if (s) return r === META ? s.meta.slice(i * PIECE + start, i * PIECE + end) :
			new Uint8Array(await s.file.slice(i * PIECE + start, i * PIECE + end).arrayBuffer());
		const p = this.pending.get(`${r}:${i}`);
		if (p && p.missing[b]) {
			if (extraCritical) this.piece(r, i, true).catch(() => {});
			await new Promise<void>((res, rej) => { p.waiting[b].push(res); p.promise.catch(rej); });
			return p.buf.slice(start, end);
		}
		if (p) return p.buf.slice(start, end);
		return (await this.piece(r, i, extraCritical)).slice(start, end);
	}

	private expect(r: number, i: number, extraCritical: boolean): Pending {
		const len = this.length(r, i), frames = Math.ceil(len / FRAME), blocks = Math.ceil(len / BLOCK);
		let resolve!: (b: Bytes) => void, reject!: (e: Error) => void;
		const promise = new Promise<Bytes>((res, rej) => { resolve = res; reject = rej; });
		promise.catch(() => {});
		const missing = Array.from({ length: blocks }, (_, b) => Math.ceil(Math.min(BLOCK, len - b * BLOCK) / FRAME));
		const p: Pending = { r, i, buf: new Uint8Array(len), frames: new Uint8Array(frames), left: frames, missing,
			asked: missing.map(() => []), extraCritical, waiting: missing.map(() => []), promise, resolve, reject };
		this.pending.set(`${r}:${i}`, p);
		if (extraCritical) this.extraCritical.add(`${r}:${i}`);
		return p;
	}

	private frame(lane: Lane, b: ArrayBuffer) {
		if (b.byteLength < HEADER) throw failure('transfer', t('cowatch.failure.truncatedFrame'));
		const dv = new DataView(b), r = dv.getUint32(0), i = dv.getUint32(4), off = dv.getUint32(8);
		const now = performance.now();
		lane.last = now;
		lane.got += b.byteLength;
		this.downloaded += b.byteLength;
		lane.stuck = false;
		const key = `${r}:${i}`, p = this.pending.get(key);
		if (!p) { this.duplicated += b.byteLength; return; } // a block that came twice, the first time complete
		const part = new Uint8Array(b, HEADER), f = off / FRAME;
		if (off % FRAME || off + part.length > p.buf.length || (part.length !== FRAME && off + part.length !== p.buf.length))
			throw failure('transfer', t('cowatch.failure.frameOffset'));
		if (p.frames[f]) { this.duplicated += b.byteLength; return; }
		p.frames[f] = 1;
		p.buf.set(part, off);
		p.left--;
		const blk = Math.floor(off / BLOCK);
		if (--p.missing[blk] === 0) {
			const bk = blockKey(r, i, blk);
			for (const a of p.asked[blk]) {
				a.lane.owed.delete(bk);
				if (a.lane !== lane && !a.lane.link.closed) try { a.lane.link.send({ t: 'drop', r, i, b: blk }); } catch { /* it's going anyway */ }
			}
			for (const w of p.waiting[blk].splice(0)) w();
		}
		if (p.left) return;
		this.pending.delete(key);
		this.extraCritical.delete(key);
		this.store.put(key, p.buf);
		p.resolve(p.buf);
		if (r === VIDEO) this.onpiece();
		this.pump();
	}

	/** Ask for block `b` of a pending piece on a lane. `track`: record the ask (false when re-asking with more urgency). */
	private ask(lane: Lane, p: Pending, b: number, priority: number, track = true) {
		const key = blockKey(p.r, p.i, b);
		if (track) {
			if (!lane.owed.size) lane.since = performance.now();
			lane.owed.add(key);
			p.asked[b].push({ lane, at: performance.now(), p: priority });
		}
		try { lane.link.send({ t: 'req', r: p.r, i: p.i, b, p: priority }); }
		catch (e) { lane.link.fail(e instanceof ConnectionError ? e : failure('transfer', t('cowatch.failure.pieceRequest'), e)); }
	}

	private priority(p: Pending): number {
		if (p.extraCritical) return EXTRA_CRITICAL;
		const n = this.count(VIDEO);
		return p.r === META || (n && (p.i - this.at + n) % n < NEAR) ? SOON : LATER;
	}

	/** Blocks a lane is kept asked for: what it delivers in LANE_S. */
	private room(lane: Lane): number {
		return Math.min(MAX_ASKED, Math.max(MIN_ASKED, Math.ceil(lane.rate * LANE_S / BLOCK))) - lane.owed.size;
	}

	/** Ask for what's missing, from where the video reads on, wrapping round to the start: extra critical pieces first,
	 * then pieces on their way, then new ones, while lanes have room. */
	private pump() {
		if (this.source || this.closed || !this.parent || !this.welcome || !this.loaded) return;
		const lanes = this.lanes.filter((l) => !l.link.closed && !l.stuck);
		if (!lanes.length) return;
		const best = () => lanes.reduce((a, b) => (this.room(b) > this.room(a) ? b : a));
		const live = (a: Asked) => !a.lane.link.closed && !a.lane.stuck;
		const n = this.count(VIDEO), from = (p: Pending) => p.r === META ? -1 : (p.i - this.at + n) % n;
		const pending = [...this.pending.values()].sort((a, b) => Number(b.extraCritical) - Number(a.extraCritical) || from(a) - from(b));
		for (const p of pending) {
			const priority = this.priority(p);
			for (let b = 0; b < p.missing.length; b++) {
				if (!p.missing[b] || p.asked[b].some(live)) continue;
				const lane = best();
				// What is waited for goes on the lanes there are, past their room, unless more are opening: all of the meta on
				// the first lane, as a parent is found, is a burst its one association may not recover from for tens of seconds.
				if (this.room(lane) <= 0 && (priority < EXTRA_CRITICAL || this.dialling)) return;
				this.ask(lane, p, b, priority);
			}
		}
		// While it buffers to start, from the join window too, where the video will read (the anchored head) when that is
		// before where it read last.
		const head = this.buffering ? this.near()?.head : undefined, start = head === undefined ? this.at : Math.min(head, this.at);
		const reach = this.store.persistent ? n : Math.min(n, AHEAD_IN_MEMORY);
		for (let k = 0; k < reach; k++) {
			const i = (start + k) % n, key = `${VIDEO}:${i}`;
			if (this.store.has(key) || this.pending.has(key)) continue;
			if (this.room(best()) <= 0) return;
			const p = this.expect(VIDEO, i, false), priority = this.priority(p);
			for (let b = 0; b < p.missing.length; b++) this.ask(best(), p, b, priority);
		}
	}

	/** Every TICK_MS while there is a parent: measure the lanes, hedge late extra critical blocks, move blocks off stuck
	 * lanes. */
	private check() {
		const now = performance.now();
		this.toDirect(now);
		for (const lane of this.lanes) {
			if (now - lane.mark.at >= 1000) {
				const rate = (lane.got - lane.mark.got) / (now - lane.mark.at) * 1000;
				// Idle lanes keep their rate: they delivered all they were asked for, not all they could.
				if (lane.owed.size || rate > lane.rate) lane.rate = lane.rate ? 0.6 * lane.rate + 0.4 * rate : rate;
				lane.mark = { at: now, got: lane.got };
			}
			const quiet = now - Math.max(lane.last, lane.since);
			if (lane.owed.size && quiet > STALL_MS) lane.link.fail(failure('transfer', t('cowatch.failure.pieceStalled')));
			else if (lane.owed.size && quiet > STUCK_MS) lane.stuck = true;
		}
		// Only a lane that has gone quiet: one that is merely slow, sharing a bottleneck, would send the block no later
		// than another lane, and both would send it.
		const usable = this.lanes.filter((l) => !l.link.closed && !l.stuck);
		for (const key of this.extraCritical) {
			const p = this.pending.get(key);
			if (!p) continue;
			for (let b = 0; b < p.missing.length; b++) {
				if (!p.missing[b] || !p.asked[b].length) continue;
				const last = p.asked[b].at(-1)!;
				if (now - last.at < HEDGE_MS || now - last.lane.last < HEDGE_MS) continue;
				const lane = usable.filter((l) => !p.asked[b].some((a) => a.lane === l)).sort((x, y) => x.owed.size - y.owed.size || y.rate - x.rate)[0];
				if (lane) this.ask(lane, p, b, EXTRA_CRITICAL);
			}
		}
		this.pump();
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

	/** Where the video is, in seconds, whether it is buffering to start (joining), and whether it is starved (waits for
	 * data while it should play); and the film's duration. Only reads near the playhead are extra critical (read), so the
	 * video's read-ahead doesn't hold up blocks a child's video waits for, or the video is starved. Pieces on their way
	 * that it comes near become extra critical, and, starved, the one it reads. */
	playhead(seconds: number, buffering: boolean, starved = false): void {
		this.head.move(seconds);
		this.buffering = buffering;
		this.starved = starved;
		const near = this.near();
		for (const p of [...this.pending.values()])
			if (p.r === VIDEO && !p.extraCritical && ((near && extraCriticalRead(p.i, near.head, near.critical)) || (starved && p.i === this.at)))
				this.piece(VIDEO, p.i, true).catch(() => {});
	}
	duration(seconds: number): void { this.seconds = seconds; }
	/** The film's index from its meta (meta.ts), or null: how far ahead is extra critical is measured through it. */
	index(index: Index | null): void { this.head.index = index; }
	/** The playhead's piece (anchored, head.ts), and how far either side of it a read is extra critical: the next seconds
	 * of the film (the bytes its index, or its average bitrate, puts in them), or the start buffer while it buffers to
	 * start (the mesh's critical window, picker.ts). Null until the playhead and the duration are known. */
	private near(): { head: number; critical: number } | null {
		const size = this.welcome?.sizes[VIDEO] ?? 0, byte = this.head.byte(this.seconds, size);
		if (byte === null) return null;
		const head = Math.floor(byte / PIECE), offset = byte - head * PIECE, span = (s: number) => this.head.bytes(this.seconds, size, s)!;
		return { head, critical: windows({ bitrate: size / this.seconds, buffered: 0, start: this.buffering ? JOIN_BUFFER : 0, offset, span }).critical };
	}

	/** Seconds until this peer could play from `pos` (of `duration`, at `speed`) to the end without running out, at the
	 * rate its parent is sending: it gets the rest in order while it plays what it has. 0 once it can; Infinity if it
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
		const rate = this.parent ? this.lanes.reduce((sum, l) => sum + (l.link.closed ? 0 : l.rate), 0) : 0;
		const ahead = this.store.persistent ? Infinity : AHEAD_IN_MEMORY * PIECE;
		// With the film's index, each piece by when the playhead needs it; without, the rest spread evenly over the film.
		return indexed ? waitForPieces(pieces, rate, ahead) : waitFor(missing, rate, Math.max(0, duration - pos) / speed, ahead);
	}

	/** Bytes from `start` up to `end` (inclusive) or the end of their piece. */
	async read(r: number, start: number, end: number) {
		const i = Math.floor(start / PIECE);
		if (r === VIDEO) this.head.read(start, Math.min(end, (i + 1) * PIECE - 1));
		if (r === VIDEO && i !== this.at) { this.at = i; this.pump(); }
		const near = this.near();
		const data = await this.piece(r, i, r !== VIDEO || this.starved || !near || extraCriticalRead(i, near.head, near.critical));
		return data.slice(start - i * PIECE, Math.min(end + 1, (i + 1) * PIECE) - i * PIECE);
	}

	/** Every CARD_MS: this peer's card written afresh (once it knows who it is to the room), cards not refreshed lately
	 * forgotten, and those new since, to its parent and children that take cards. */
	private card() {
		if (this.self) {
			const snap = this.telemetry(true);
			this.cards.own(cardOf(this.self.me, this.cardBefore, snap, this.self.about()));
			this.cardBefore = snap;
		}
		this.cards.expire(performance.now());
		for (const l of [this.parent, ...this.kids]) if (l) this.sendCards(l);
	}
	/** To a parent's or child's first link whose other end takes cards: those new since (`all`: every one, it just opened). */
	private sendCards(link: Link, all = false) {
		if (!this.carded.has(link) || link.closed) return;
		try { for (const m of cardMessages(all ? this.cards.all(link.remote) : this.cards.changed(link.remote))) link.send(m); }
		catch { /* closing: its onclose drops it */ }
	}

	/** Children lose their source when this peer can't reach anyone: let them find another. */
	dropKids() {
		for (const k of this.kids) k.close();
	}

	close() {
		this.closed = true;
		clearInterval(this.tick);
		clearInterval(this.cardTick);
		for (const early of this.earlyIce.values()) clearTimeout(early.timer);
		this.earlyIce.clear();
		this.store.close();
		this.parent?.close();
		for (const l of [...this.links.values()]) l.close();
		for (const p of this.pending.values()) p.reject(new Error('left the session'));
		this.pending.clear();
		this.nudge();
	}
}
