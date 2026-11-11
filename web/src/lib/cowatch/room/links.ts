// Room neighbours: Links that carry no film, flooding signed records, syncing as they open, relaying signals along the
// graph, and keeping the door list and graph whole. Bad input from a neighbour is dropped without closing its link.
import { STALE_MS } from '../../../../convex/cowatchRules';
import { Dialler, type Group } from '../dialler';
import type { Link } from '../transport';
import { signalObject, type Signal, type SignalBody } from '../webrtc';
import { doorHolders, NEIGHBOURS, repair, surplus, suspicious, type Graph } from './graph';
import { compareKeys, type RoomState } from './state';
import { Packer, sign, verify, type Body, type Key, type Rec, type Sync } from './wire';

export const ROOM_CHANNEL = 'room/2';
export type RoomLinksHost = {
	me: Key; room: Uint8Array; state: RoomState; signer: CryptoKey;
	/** The Convex clock, as the state's. */
	now(): number;
	/** This peer's next sequence number for a kind of record, saved before it goes out. */
	next(kind: Body['kind']): number;
	/** A new Link to `remote`, with signals going through `send`; `relay`: with the session's relays. Injected so tests use fakes. */
	make(remote: Key, id: string, role: 'offerer' | 'answerer', send: (s: SignalBody) => Promise<unknown>, relay: boolean): Promise<Link>;
	/** Through Convex, for a peer with no path over the mesh; signed by the caller. False if Convex didn't take it for them. */
	convexSignal(to: Key, signal: Rec): Promise<unknown>;
	/** One of this peer's room signals over a film link to that very peer (`mendOver`); false if there is none. */
	carry?(to: Key, signal: Rec): boolean;
	/** Refresh this peer's row; returns the door list. */
	door(): Promise<Key[]>;
	changed(): void; // room state changed
	/** Waited for, so what comes next from `from` goes after it. */
	filmSignal(from: Key, s: Signal, seq: number): void | Promise<void>;
	/** What this peer's status says, but for its neighbours. */
	status(): Omit<Extract<Body, { kind: 'status' }>, 'neighbours'>;
};

const TICK_MS = 15_000, STATUS_GAP_MS = 1000, STATUS_MARGIN_MS = 10; // a timer can fire early by the clock; a status under the gap is refused
/** A film neighbour the room's graph shows no way to is dialled a room link after this long (`mendOver`): a joiner's
 * status has not flooded yet in its first moments. */
export const MEND_MS = 3000;
export const SIGNAL_MS = 30_000; // a signal older than this by its signed `at`, or as far ahead, is dropped
const DOOR_MS = 300_000, DOOR_JITTER_MS = 30_000;
const BACKOFF_MS = 15_000; // first wait after a failed dial or a door refresh for help; doubles up to DOOR_MS
const BAN_MS = 600_000, BUDGET = 512 << 10, REFILL = 32 << 10, STRIKES = 3, STRIKE_MS = 60_000, STRIKE_GAP_MS = 1000;
const RATE = { film: 1, playback: 4 } as Partial<Record<Body['kind'], number>>; // per second, per author, per link
const KEY_TABLE = 1024, SHOWN_NEIGHBOURS = 64;
const SEEN = 4096;

/** A link to a peer, from when it is made (the dialler's doing, dialler.ts): a neighbour once its channel opens. There's
 * at most one live per peer. */
type Live = {
	remote: Key; link: Link; packer: Packer;
	live: boolean; ended: boolean;
	inbox: Promise<void>; // incoming records, in order, once it's open
	start(): void; // it has opened: what came meanwhile goes on
	tokens: number; filled: number; strikes: number[]; rates: Map<string, number[]>; synced: boolean;
	waiting: Map<string, Rec>; waitTimer?: ReturnType<typeof setTimeout>; // over the rate: the latest per author, kind and seek (waitKey), for when its window opens
};
type Of<K extends Body['kind']> = Rec & { body: Extract<Body, { kind: K }> };

/** As state.ts tells records apart: Convex's grants, by their subject too. */
const idOf = (r: Rec) => `${r.author} ${r.body.kind} ${r.seq}${r.body.kind === 'grant' ? ` ${r.body.subject}` : ''}`;
const rateKey = (r: Rec) => `${r.body.kind} ${r.author}`;
/** A seek and the play after it are both playback: neither waits in the other's place, or the seek is lost on this hop. */
const waitKey = (r: Rec) => `${rateKey(r)}${r.body.kind === 'playback' && r.body.seek ? ' seek' : ''}`;
const remember = <T>(set: Set<T>, x: T, most: number) => {
	set.add(x);
	if (set.size > most) set.delete(set.values().next().value!);
};

export class RoomLinks {
	private peers = new Map<Key, Live>(); // neighbours: the live links, by peer
	private live = new Set<Key>();
	private made = new Map<Link, Live>(); // every link not yet closed, live or still being made
	private dialler: Dialler; // makes the links: the dial, its second try, crossing dials (dialler.ts)
	private dials = new Map<Key, Promise<void>>(); // this peer's dials under way
	private seen = new Set<string>(); // applied, sent or relayed: never a record that failed, so a forgery can't block the real one
	private queues = new Map<string, Promise<void>>(); // signals per author, in order
	private signing = Promise.resolve();
	private failed = new Map<Key, { until: number; wait: number; banned?: boolean }>();
	private silent: number[] = []; // when peers went quiet without a goodbye
	private tick: ReturnType<typeof setInterval>;
	private doorTimer: ReturnType<typeof setTimeout> | undefined;
	private refreshing = false;
	private rescueAt = 0;
	private rescueWait = BACKOFF_MS;
	private apart = new Map<Key, number>(); // film neighbours the graph shows no way to, and since when (mendOver)
	private mending: Key | undefined; // ... the one being dialled a room link over its film link
	private carried = new Set<string>(); // links (peer and id) whose signals came over a film link: what answers them goes back that way
	private statusTimer: ReturnType<typeof setTimeout> | undefined;
	private lastStatus = -Infinity;
	private closed = false;

	constructor(private host: RoomLinksHost) {
		this.dialler = new Dialler({
			me: host.me, channel: { label: ROOM_CHANNEL, ordered: true }, compare: compareKeys,
			make: (remote, id, role, publish, relay) => this.make(remote, id, role, publish, relay),
			// `sure`: it answers what came through Convex, so it goes that way, as a route the graph still shows may be gone.
			send: (remote, id, s, how) => this.signal(remote, { film: ROOM_CHANNEL, link: id, ...s } as Signal, how.sure, this.overFilm(remote, id)),
			throughConvex: (remote, id, how) => !this.overFilm(remote, id) && ((how.sure && !this.live.has(remote)) || !this.hop(remote)), // as `signal` sends it
			// A room has one link to a peer: a dial that says it is beside it, or a way into a film, isn't a room's.
			answers: (remote, _id, about) => (about.extra || about.join || this.banned(remote) ? 'ignore' : 'take'),
			opened: (link) => this.opened(link)
		});
		this.tick = setInterval(() => this.onTick(), TICK_MS);
	}

	get neighbours(): ReadonlySet<Key> { return this.live; }

	/** Dial these through Convex until one answers: joining. */
	async bootstrap(peers: Key[]): Promise<boolean> {
		for (let at = 0; at < peers.length && !this.closed; at += NEIGHBOURS) {
			const group: Group = { done: false };
			try {
				await Promise.any(peers.slice(at, at + NEIGHBOURS).map((k) => this.dial(k, true, group))); // the others go on: neighbours too
				return !this.closed;
			}
			catch { /* the next few */ }
			finally { group.done = true; }
		}
		return false;
	}

	/** Sign and send a new record of this peer's, stamped `at` (now if not given): applied here, then flooded. */
	async publish(body: Body, at?: number): Promise<void> {
		if (!this.closed) await this.emit(body, at);
	}

	/** Records signed elsewhere, signatures checked: what this browser saved, or Convex's grant. As a link may have opened
	 * before they got here, they're sent on too. */
	restore(records: Rec[]): void {
		if (this.closed) return;
		const taken = records.filter((r) => this.host.state.apply(r));
		for (const r of taken) {
			remember(this.seen, idOf(r), SEEN);
			this.flood(r);
		}
		if (taken.length) this.host.changed();
		this.drain();
	}

	/** A film signal for a peer, along the known graph; throws if there's no route. */
	async sendFilmSignal(to: Key, s: Signal): Promise<void> {
		if (this.closed || !this.hop(to)) throw new Error('no route');
		const r = await this.signed({ kind: 'signal', to, signal: JSON.stringify(s) });
		remember(this.seen, idOf(r), SEEN);
		if (!this.forward(r)) throw new Error('no route');
	}

	/** Whether a film signal for `to` goes along the known graph (`sendFilmSignal`), not through Convex. */
	reaches(to: Key): boolean { return !this.closed && !!this.hop(to); }

	/** A signed signal from Convex's inbox. */
	onConvexSignal(from: Key, r: Rec): void {
		if (this.closed || r.author !== from || r.body.kind !== 'signal' || r.body.to !== this.host.me) return;
		this.enqueue(`convex ${from}`, () => this.onSignal(r as Of<'signal'>));
	}

	/** A signed room signal that came over a film link from the peer it is from: the other end mending the room
	 * (`mendOver`), or answering this peer's mending. */
	onCarried(from: Key, r: Rec): void {
		if (this.closed || r.author !== from || r.body.kind !== 'signal' || r.body.to !== this.host.me) return;
		this.enqueue(`carried ${from}`, () => this.onSignal(r as Of<'signal'>, undefined, true));
	}

	/** A film link mends the room. `peers`: the film's neighbours now. One of them the graph shows no way to, for
	 * MEND_MS, is dialled a room link, its signals carried over the film link the two share (never Convex); once it
	 * opens statuses flood again, and repair and surplus go on as ever. One at a time, the lowest key first, and not a
	 * peer the room is backing off from. Both ends may see the same and dial: one link is made (dialler.ts, rule 3).
	 * The session calls this each second while a film is on. */
	mendOver(peers: Key[]): void {
		if (this.closed) return;
		const now = this.host.now();
		const apart = peers.filter((k) => k !== this.host.me && !this.live.has(k) && !this.hop(k));
		for (const k of [...this.apart.keys()]) if (!apart.includes(k)) this.apart.delete(k);
		for (const k of apart) if (!this.apart.has(k)) this.apart.set(k, now);
		if (this.mending !== undefined) return;
		const to = apart.filter((k) => now - this.apart.get(k)! >= MEND_MS && !this.dialler.dialling(k) && !this.failing(k)).sort(compareKeys)[0];
		if (to === undefined) return;
		this.mending = to;
		this.dial(to).catch(() => {}).finally(() => { if (this.mending === to) this.mending = undefined; });
	}


	/** This peer's status changed: it goes out at once, at most 1 per second. */
	statusChanged(): void {
		if (this.closed || this.statusTimer !== undefined) return;
		const wait = this.lastStatus + STATUS_GAP_MS - this.host.now();
		if (wait <= 0) this.sendStatus();
		else this.statusTimer = setTimeout(() => { this.statusTimer = undefined; this.sendStatus(); }, wait + STATUS_MARGIN_MS);
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		clearInterval(this.tick);
		clearTimeout(this.doorTimer);
		clearTimeout(this.statusTimer);
		this.dialler.close();
		// A goodbye, best effort: this may be a closing tab. In Chromium one sent just before the close arrives, a tab's closing too.
		void this.emit(this.status(true)).catch(() => {}).finally(() => {
			for (const p of [...this.peers.values()]) p.link.close();
		});
	}

	private status(leaving = false): Body {
		return { ...this.host.status(), ...(leaving && { leaving }), neighbours: [...this.live].slice(0, SHOWN_NEIGHBOURS) };
	}

	private sendStatus() {
		const at = this.lastStatus = this.host.now();
		void this.emit(this.status(), at).catch(() => {});
	}

	/** In the order asked. `at` now, as what asked for it may be keeping records this peer's `at`s apart. */
	private signed(body: Body, at = this.host.now()): Promise<Rec> {
		const { me, room, signer } = this.host;
		const out = this.signing.then(() => sign(room, signer, { author: me, seq: this.host.next(body.kind), at, body }));
		this.signing = out.then(() => {}, () => {});
		return out;
	}

	private async emit(body: Body, at?: number) {
		const r = await this.signed(body, at);
		remember(this.seen, idOf(r), SEEN);
		if (this.host.state.apply(r)) {
			this.flood(r);
			if (!this.closed) this.host.changed();
		}
		this.drain();
	}

	private flood(r: Rec, except?: Live) {
		for (const k of this.live) {
			const p = this.peers.get(k);
			if (p && p !== except) this.send(p, r);
		}
	}

	/** Records the state freed, or whose win the log changed, go on every link, the one that freed them too. */
	private drain() {
		const out = this.host.state.released();
		for (const r of out) {
			remember(this.seen, idOf(r), SEEN);
			this.flood(r);
		}
		if (out.length && !this.closed) this.host.changed();
	}

	/** Packed here, at the point of send, in order. A frame not delivered puts the key tables out of step, so the link goes. */
	private send(p: Live, m: Rec | Sync) {
		const link = p.link;
		if (p.ended) return false;
		let bytes;
		try { bytes = p.packer.pack(m); }
		catch { return false; } // over a limit: this record alone, and its table is as it was
		try { link.sendPacked(bytes); }
		catch { link.close(); return false; }
		if (p.packer.size > KEY_TABLE) { link.close(); return false; }
		return true;
	}

	private frame(p: Live, b: ArrayBuffer) {
		if (p.ended || this.closed) return;
		const m = p.packer.unpack(b); // always: a frame passed over would put the key tables out of step
		if (p.packer.size > KEY_TABLE) return p.link.close();
		if (!this.spend(p, b.byteLength) || !m) return;
		p.inbox = p.inbox.then(() => ('body' in m ? this.receive(p, m) : this.onSync(p, m))).catch(() => {});
	}

	/** Every frame draws on the budget. One a neighbour can't afford is dropped, and a strike, at most one a second. */
	private spend(p: Live, size: number) {
		const now = this.host.now();
		p.tokens = Math.min(BUDGET, p.tokens + (now - p.filled) / 1000 * REFILL);
		p.filled = now;
		if (p.tokens >= size) { p.tokens -= size; return true; }
		if (now - (p.strikes.at(-1) ?? -Infinity) >= STRIKE_GAP_MS) {
			p.strikes = [...p.strikes.filter((t) => now - t < STRIKE_MS), now];
			if (p.strikes.length >= STRIKES) {
				this.failed.set(p.remote, { until: now + BAN_MS, wait: BACKOFF_MS, banned: true });
				p.link.close();
			}
		}
		return false;
	}

	private async receive(p: Live, r: Rec) {
		if (r.body.kind === 'signal') return this.onSignal(r as Of<'signal'>, p);
		const id = idOf(r);
		if (this.seen.has(id) || !(await verify(this.host.room, r)) || this.seen.has(id) || this.closed) return;
		if (this.allowed(p, r)) this.take(p, r);
		else this.defer(p, r);
	}

	private take(p: Live, r: Rec) {
		if (this.host.state.apply(r)) {
			remember(this.seen, idOf(r), SEEN);
			this.flood(r, p);
			this.host.changed();
			if (r.body.kind === 'status' && r.body.leaving) this.watchDoor();
		}
		this.drain();
	}

	/** Film and playback rates on this link, by author, once its signature has shown it's that author's. */
	private allowed(p: Live, r: Rec) {
		const most = RATE[r.body.kind];
		if (!most) return true;
		const key = rateKey(r), now = this.host.now(), times = (p.rates.get(key) ?? []).filter((t) => now - t < 1000);
		const room = times.length < most;
		if (room) times.push(now);
		p.rates.set(key, times);
		return room;
	}

	/** Dropping what's over would lose the end of a burst, which may be the seek that counts: the latest waits, and what's
	 * between goes. A seek and a play wait apart (waitKey). */
	private defer(p: Live, r: Rec) {
		const key = waitKey(r), was = p.waiting.get(key);
		if (!was || r.at > was.at || (r.at === was.at && r.seq > was.seq)) p.waiting.set(key, r);
		this.wake(p);
	}

	/** One timer a link, for the first window to open. */
	private wake(p: Live) {
		if (p.waitTimer !== undefined || !p.waiting.size) return;
		const now = this.host.now();
		const opens = [...p.waiting.values()].map((r) => (p.rates.get(rateKey(r)) ?? []).find((t) => now - t < 1000) ?? now - 1000);
		p.waitTimer = setTimeout(() => {
			p.waitTimer = undefined;
			if (p.ended || this.closed) return;
			for (const [key, r] of [...p.waiting]) {
				if (this.seen.has(idOf(r))) p.waiting.delete(key); // another link brought it
				else if (this.allowed(p, r)) {
					p.waiting.delete(key);
					this.take(p, r);
				}
			}
			this.wake(p);
		}, Math.min(...opens) + 1000 - now);
	}

	/** Once per link: it makes this peer send its chat. */
	private onSync(p: Live, m: Sync) {
		if (p.synced) return;
		p.synced = true;
		for (const r of this.host.state.missing(m)) this.send(p, r);
	}

	/** Never room state, whoever it's for: a relaying peer only passes it on. */
	private async onSignal(r: Of<'signal'>, from?: Live, carried = false) {
		const id = idOf(r);
		if (this.seen.has(id) || Math.abs(this.host.now() - r.at) > SIGNAL_MS || !(await verify(this.host.room, r)) || this.seen.has(id) || this.closed) return;
		remember(this.seen, id, SEEN);
		if (r.body.to !== this.host.me) {
			if (from) this.forward(r, from.remote);
			return;
		}
		let s: Signal;
		try { s = signalObject(JSON.parse(r.body.signal)); }
		catch { return; }
		// Apart: a swarm that's slow to take a film's signal can't hold up this room's.
		if (s.film !== ROOM_CHANNEL) this.enqueue(`film ${r.author}`, async () => { if (!this.closed) await this.host.filmSignal(r.author, s, r.seq); });
		else {
			if (carried) remember(this.carried, `${r.author} ${s.link}`, 256);
			this.enqueue(r.author, () => this.deliver(r.author, s, r.seq, !from && !carried));
		}
	}

	/** Later work waits for what came earlier from the same place, but never for a channel to open. */
	private enqueue(key: string, work: () => Promise<void>) {
		const next: Promise<void> = (this.queues.get(key) ?? Promise.resolve()).then(work).catch(() => {}).finally(() => {
			if (this.queues.get(key) === next) this.queues.delete(key);
		});
		this.queues.set(key, next);
	}

	/** A room link's signal: the dialler's (dialler.ts). `seq` tells a dial the other end has dropped from one it made
	 * after reloading; `convex`: it came through Convex, and what answers it goes back that way. */
	private async deliver(from: Key, s: Signal, seq: number, convex: boolean) {
		if (!this.closed) await this.dialler.onSignal(from, s.link, s, seq, convex);
	}

	/** One of this peer's room signals, over the mesh if there's a way, else through Convex. Throws if Convex didn't take it:
	 * a dial nobody will hear of would hold the pair's tie-break (dialler.ts, rule 3) until it timed out, as a page that reloaded dials. */
	private async signal(to: Key, s: Signal, convex = false, overFilm = false) {
		const r = await this.signed({ kind: 'signal', to, signal: JSON.stringify(s) });
		remember(this.seen, idOf(r), SEEN);
		if (overFilm) {
			if (!this.host.carry?.(to, r)) throw new Error('no film link'); // the reason for the dial went with it: never Convex
			return;
		}
		if (((convex && !this.live.has(to)) || !this.forward(r)) && (await this.host.convexSignal(to, r)) === false) throw new Error('not taken');
	}

	/** Whether a room link's signals go over the pair's film link: this peer's mending dial to `remote`, or what answers a
	 * signal that came that way. */
	private overFilm(remote: Key, id: string) {
		return this.mending === remote || this.carried.has(`${remote} ${id}`);
	}

	private forward(r: Rec, avoid?: Key) {
		const to = (r as Of<'signal'>).body.to, hop = this.hop(to, avoid), p = hop && this.peers.get(hop);
		return p ? this.send(p, r) : false;
	}

	/** What the status records say, this peer's own as it is now. */
	private graph(): Graph {
		const g: Graph = new Map();
		for (const { author, body } of this.host.state.records()) if (body.kind === 'status' && !body.leaving) g.set(author, body.neighbours);
		g.set(this.host.me, [...this.live]);
		return g;
	}

	/** The neighbour on a shortest path to `to` over the graph, either end of a link listing it; a peer known only by being listed counts. */
	private hop(to: Key, avoid?: Key): Key | null {
		if (this.live.has(to)) return to;
		const near = new Map<Key, Set<Key>>(), add = (a: Key, b: Key) => { if (!near.has(a)) near.set(a, new Set()); near.get(a)!.add(b); };
		for (const [a, listed] of this.graph()) for (const b of listed) { add(a, b); add(b, a); }
		const first = [...this.live].filter((k) => k !== avoid).sort(compareKeys);
		const seen = new Set([this.host.me, ...(avoid ? [avoid] : []), ...first]), queue = first.map((k) => [k, k]);
		for (const [k, via] of queue) {
			if (k === to) return via;
			for (const n of near.get(k) ?? []) if (!seen.has(n)) { seen.add(n); queue.push([n, via]); }
		}
		return null;
	}

	/** A link the dialler asked for. `onbinary` at once, as the channel can open before signalling finishes: what comes
	 * meanwhile waits for `opened`. */
	private async make(remote: Key, id: string, role: 'offerer' | 'answerer', publish: (s: SignalBody) => Promise<unknown>, relay: boolean) {
		const link = await this.host.make(remote, id, role, publish, relay);
		let start!: () => void;
		const inbox = new Promise<void>((res) => { start = res; });
		const p: Live = { remote, link, packer: new Packer(), live: false, ended: false, inbox, start, tokens: BUDGET, filled: this.host.now(), strikes: [], rates: new Map(), synced: false, waiting: new Map() };
		this.made.set(link, p);
		link.onbinary = (b) => this.frame(p, b);
		const before = link.onclose;
		link.onclose = () => { before(); this.gone(p); };
		return link;
	}

	/** Its channel opened, whichever end dialled: a neighbour. */
	private opened(link: Link) {
		const p = this.made.get(link);
		if (!p || p.ended) return;
		p.live = true;
		this.peers.set(p.remote, p);
		this.live.add(p.remote);
		this.failed.delete(p.remote);
		for (const r of this.host.state.snapshot()) this.send(p, r);
		this.send(p, this.host.state.vector());
		p.start();
		this.statusChanged();
	}

	/** To a peer, if it's allowed now. `forced`: another try at a peer in backoff, not one disconnected for its budget.
	 * A dial that fails both ways backs off from that peer. */
	private dial(remote: Key, forced = false, group?: Group): Promise<void> {
		if (this.peers.has(remote)) return Promise.resolve();
		const under = this.dials.get(remote);
		if (under) return under;
		if (this.closed || remote === this.host.me || (!this.dialler.dialling(remote) && this.failing(remote, forced))) return Promise.reject(new Error('not now'));
		const dial: Promise<void> = this.dialler.dial(remote, { group }).then(() => {}, (e: unknown) => {
			if (!this.closed) {
				this.backOff(remote);
				this.lonely();
			}
			throw e;
		}).finally(() => { if (this.dials.get(remote) === dial) this.dials.delete(remote); });
		dial.catch(() => {});
		this.dials.set(remote, dial);
		return dial;
	}

	/** A link closed: one that was live is a neighbour gone. */
	private gone(p: Live) {
		if (p.ended) return;
		p.ended = true;
		clearTimeout(p.waitTimer);
		this.made.delete(p.link);
		const was = p.live;
		p.live = false;
		if (this.peers.get(p.remote) === p) {
			this.peers.delete(p.remote);
			this.live.delete(p.remote);
		}
		if (this.closed) return;
		if (was) this.statusChanged();
		void Promise.resolve().then(() => this.lonely()); // once the dialler has let it go too
	}

	/** Nothing live and nothing being made: help. */
	private lonely() {
		if (!this.closed && !this.live.size && !this.dialler.busy) this.rescue();
	}

	private backOff(remote: Key) {
		const wait = Math.min((this.failed.get(remote)?.wait ?? BACKOFF_MS / 2) * 2, DOOR_MS);
		this.failed.set(remote, { until: this.host.now() + wait, wait });
	}

	private banned(remote: Key) {
		const f = this.failed.get(remote);
		return !!f?.banned && this.host.now() < f.until;
	}

	private failing(remote: Key, forced = false) {
		const f = this.failed.get(remote);
		return !!f && this.host.now() < f.until && (!forced || !!f.banned);
	}

	private onTick() {
		const now = this.host.now(), went = this.host.state.expire();
		this.drain();
		if (went.length) this.host.changed();
		this.statusChanged();
		this.silent = [...this.silent.filter((t) => now - t <= STALE_MS), ...went.map(() => now)];
		const known = this.host.state.view().peers.length + this.silent.length;
		if ((!this.live.size && !this.dialler.busy) || suspicious(this.silent.length, known)) {
			this.silent = [];
			this.rescue();
		}
		else if (this.live.size && !this.silent.length) {
			this.rescueWait = BACKOFF_MS;
			this.rescueAt = 0;
		}
		this.watchDoor();
		this.mend();
	}

	/** At most one change a tick; answers that name a link already gone do nothing. */
	private mend() {
		const g = this.graph(), me = this.host.me;
		const to = repair(g, me, (a, b) => (a === me && this.failing(b)) || (b === me && this.failing(a)));
		if (to) return void this.dial(to).catch(() => {});
		const drop = surplus(g, me);
		if (drop) {
			this.peers.get(drop)?.link.close();
			return;
		}
		const have = this.live.size + this.dialler.busy;
		if (have >= NEIGHBOURS || have === 1) return; // with one, it's a leaf: repair's, by one peer alone
		// Only a peer with room: a full one would have to drop someone else, who'd then dial, for ever if the number's odd.
		const degree = new Map<Key, number>();
		for (const [a, listed] of g) for (const b of listed) {
			degree.set(a, (degree.get(a) ?? 0) + 1);
			if (!g.get(b)?.includes(a)) degree.set(b, (degree.get(b) ?? 0) + 1);
		}
		const room = [...g.keys()].filter((k) => k !== me && !this.peers.has(k) && !this.dialler.dialling(k) && !this.failing(k) && (degree.get(k) ?? 0) < NEIGHBOURS);
		if (room.length) void this.dial(room[Math.floor(Math.random() * room.length)]).catch(() => {});
	}

	private present() {
		return [this.host.me, ...this.host.state.view().peers.map((p) => p._id)];
	}

	/** A door holder; or a peer bringing a relay, on the same schedule, so that its row is recent enough for Convex to hand it out. */
	private refreshes() {
		return doorHolders(this.present()).includes(this.host.me) || this.host.status().relay;
	}

	/** A door holder keeps refreshing; one that's just become one starts now. */
	private watchDoor() {
		if (!this.refreshes()) {
			clearTimeout(this.doorTimer);
			this.doorTimer = undefined;
		}
		else if (this.doorTimer === undefined) void this.refresh();
	}

	/** Help, with backoff: no neighbours, or a part of the room went quiet at once. */
	private rescue() {
		const now = this.host.now();
		if (now < this.rescueAt) return;
		this.rescueAt = now + this.rescueWait;
		this.rescueWait = Math.min(this.rescueWait * 2, DOOR_MS);
		void this.refresh();
	}

	private async refresh() {
		if (this.closed || this.refreshing) return;
		this.refreshing = true;
		clearTimeout(this.doorTimer);
		this.doorTimer = this.refreshes() ? setTimeout(() => { this.doorTimer = undefined; void this.refresh(); }, DOOR_MS + Math.random() * DOOR_JITTER_MS) : undefined;
		try {
			const list = await this.host.door(), known = new Set(this.present());
			// Alone, all it knows are statuses that last 40 s, of peers it may have just lost: it dials as a joiner does.
			if (!this.live.size) void this.bootstrap(list);
			else for (const k of list) if (!known.has(k)) this.dial(k).catch(() => {});
		}
		catch { /* the next one */ }
		finally { this.refreshing = false; }
	}
}
