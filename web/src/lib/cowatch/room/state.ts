// A session's room state: what signed records say, merged so that every browser comes to the same answer. Pure and
// synchronous: signatures are checked before `apply` (links.ts). Timestamps are the records' own, on the Convex clock.
import { CHAT_SHOWN, cleanAngle, cleanHue, cleanName, FUTURE_MS, MAX_FILM, MEDIA_TYPE, STALE_MS } from '../../../../convex/cowatchRules';
import type { Body, Key, Rec, Sync } from './wire';

export type PeerView = { _id: Key; name: string; hue: number; angle: number; control: boolean; online: true; film?: string; unreachable: boolean; joining: boolean; lag: number; readyAt?: number | null; relay?: true };
export type RoomView = { film?: { id: string; title: string; name?: string; size: number; type: string; fp?: string; duration: number; source: Key }; paused: boolean; pos: number; at: number; rate: number; epoch: number; ctrlTs: number; acted?: { peer: Key; at: number }; everyone?: boolean; peers: PeerView[]; gone: { _id: Key; name: string; hue: number; angle: number }[] };
export type ChatMsg = { _id: string; at: number; peer: Key; text: string; film?: string; t?: number };

type Of<K extends Body['kind']> = Rec & { body: Extract<Body, { kind: K }> };
type Step = { at: number; controllers: Set<Key>; everyone: boolean };

const COUNTED = 256, UNCOUNTED = 64; // the log keeps the latest of each, by the replay, and all of root's
const CANDIDATES = 8, CANDIDATES_PER_AUTHOR = 2; // film, playback and seek each keep their latest: a revocation can void the winner
const HOLD_MS = 30_000, HOLD_PER_AUTHOR = 8; // how long and how many records wait to be valid
const AHEAD_MS = 30_000; // further ahead than this, any record is dropped
const START_MS = 10_000; // how far past its `at` a play can start
export const CHAT_PER_AUTHOR = 150;
const LOOK_MS = STALE_MS * 3; // how long a look outlasts its peer and their messages
const LIVE_MS = 5000; // a message this much older than the last shown came by a sync, not the flood: it sorts into place
const FILM_ID = /^[A-Za-z0-9_-]{20,64}$/;
const SECOND = 1000;
export const CHAT_GAP = 500;
export const STATEMENT_GAP = SECOND; // a statement this soon after its author's last that counted doesn't count
const NO_LOOK = { name: '', hue: cleanHue(NaN), angle: 0 };

const is = <K extends Body['kind']>(r: Rec, kind: K): r is Of<K> => r.body.kind === kind;
/** Any fixed order does, so long as each key has one spelling (wire.ts). Whatever must agree on an order of keys uses this. */
export const compareKeys = (a: Key, b: Key) => (a < b ? -1 : a > b ? 1 : 0);
/** Time, then key, then sequence: the order of the grant replay and of who wins. */
const order = (a: Rec, b: Rec) => a.at - b.at || compareKeys(a.author, b.author) || a.seq - b.seq;
const later = (a: Rec, b: Rec | undefined) => !b || order(a, b) > 0;
/** Convex numbers its grants by the millisecond it signs them, so two can share a sequence (cowatch.ts attest). */
const same = (a: Rec, b: Rec) => a.author === b.author && a.seq === b.seq && a.body.kind === b.body.kind &&
	(a.body.kind !== 'grant' || a.body.subject === (b.body as typeof a.body).subject);
const oldest = <R extends Rec>(rs: R[]) => rs.reduce((a, b) => (order(b, a) < 0 ? b : a));
const remove = <T>(xs: T[], x: T) => { xs.splice(xs.indexOf(x), 1); };
const playable = (b: { pos: number; rate: number }) => b.pos >= 0 && b.rate >= 0.25 && b.rate <= 4;

/** What no honest peer sends, beyond what the wire format refuses. */
function sane({ at, body: b }: Rec) {
	switch (b.kind) {
		case 'chat': return b.text.trim() !== '';
		case 'status': return b.lag >= 0;
		case 'film': return FILM_ID.test(b.id) && Number.isSafeInteger(b.size) && b.size > 0 && b.size <= MAX_FILM && MEDIA_TYPE.test(b.type) && b.duration >= 0 && playable(b);
		case 'playback': return playable(b) && b.start <= at + START_MS;
		case 'signal': return false; // not room state: links.ts routes these
		default: return true;
	}
}

/** Into the sorted `rs`, keeping the latest. False if it's there already, or too old to keep. */
function admit<R extends Rec>(rs: R[], r: R) {
	if (rs.some((x) => same(x, r))) return false;
	rs.push(r);
	rs.sort(order);
	const own = rs.filter((x) => x.author === r.author);
	if (own.length > CANDIDATES_PER_AUTHOR) remove(rs, own[0]);
	if (rs.length > CANDIDATES) rs.shift();
	return rs.includes(r);
}

export class RoomState {
	private messages: Of<'chat'>[] = []; // in the order shown
	private statuses = new Map<Key, Of<'status'>>(); // a goodbye stays until stale, so nothing older brings its peer back
	private looks = new Map<Key, { r: Of<'look'>; needed: number }>();
	private log: Of<'grant'>[] = []; // in replay order
	private steps: Step[] | null = [];
	private counted = new Set<Rec>();
	private stated = new Map<Key, number>(); // each author's latest statement that counted
	private lastGrant?: Of<'grant'>;
	private films: Of<'film'>[] = []; // in order, each: the winner is the latest whose author had control at its `at`
	private plays: Of<'playback'>[] = [];
	private seeks: Of<'playback'>[] = []; // apart: a later play can't push out what sets `epoch`
	private held: { r: Rec; got: number }[] = []; // too far ahead of this clock, or from someone without control (yet)
	private freed: Rec[] = [];

	constructor(private o: { root: Key; me: Key; now: () => number }) {}

	/** True if it's new and valid: forward it. False: drop. Records waiting on their time or a grant are held and return false until then. */
	apply(r: Rec): boolean {
		this.sweep();
		if (r.at > this.o.now() + AHEAD_MS || !sane(r)) return false;
		if (this.early(r) || this.unallowed(r)) {
			this.hold(r);
			return false;
		}
		const was = this.winners();
		if (!this.take(r)) return false;
		if (is(r, 'grant')) {
			this.free();
			this.announce(was);
		}
		return true;
	}

	/** Records that became valid since the last call, or the winner again if the log changed it: forward these too, on every link. */
	released(): Rec[] {
		const out = this.freed;
		this.freed = [];
		return out;
	}

	view(): RoomView {
		const { film, playback, seek } = this.winners(), f = film?.body, s = playback?.body;
		const peers: PeerView[] = [...this.statuses.values()].filter((r) => !r.body.leaving).map(({ author, body: b }) => ({
			_id: author, ...this.lookOf(author), control: this.hasControl(author), online: true,
			...(b.film !== undefined && { film: b.film }), unreachable: b.unreachable, joining: b.joining, lag: b.lag,
			...(b.wait !== undefined && { readyAt: b.wait }), ...(b.relay && { relay: true as const })
		}));
		const here = new Set(peers.map((x) => x._id));
		const gone = [...new Set(this.messages.map((m) => m.author))].filter((k) => !here.has(k) && this.looks.has(k)).map((k) => ({ _id: k, ...this.lookOf(k) }));
		const steps = this.replay();
		const acted = [playback, film, this.lastGrant].reduce<Rec | undefined>((a, x) => (x && later(x, a) ? x : a), undefined);
		return {
			...(f && { film: { id: f.id, title: f.title, ...(f.name !== undefined && { name: f.name }), size: f.size, type: f.type.toLowerCase(), ...(f.fp !== undefined && { fp: f.fp }), duration: f.duration, source: f.source } }),
			paused: s?.paused ?? true, pos: s?.pos ?? 0, at: s ? (s.kind === 'playback' ? s.start : playback!.at) : 0, rate: s?.rate ?? 1,
			epoch: Math.max(film?.at ?? 0, seek?.at ?? 0), ctrlTs: playback?.at ?? 0,
			...(acted && { acted: { peer: acted.author, at: acted.at } }),
			...(steps.at(-1)?.everyone && { everyone: true }),
			peers, gone
		};
	}

	chat(): ChatMsg[] {
		return this.messages.map(({ author, seq, at, body: { text, film, t } }) => ({ _id: `${author}:${seq}`, at, peer: author, text, ...(film !== undefined && { film }), ...(t !== undefined && { t }) }));
	}

	/** At the time `at`, or now. */
	hasControl(key: Key, at = Infinity): boolean {
		const steps = this.replay();
		for (let i = steps.length - 1; i >= 0; i--) if (steps[i].at <= at) return steps[i].everyone || steps[i].controllers.has(key);
		return false;
	}

	/** The earliest time from `from` at which `key` has control, or `from` if none is. A grant stamped ahead of this clock
	 * (its author's runs ahead) allows only what comes after it. */
	controlFrom(key: Key, from: number): number {
		const after = this.replay().flatMap((s) => (s.at >= from ? [s.at + 1] : []));
		return [from, ...after].find((at) => this.hasControl(key, at)) ?? from;
	}

	/** When `key`'s latest statement that counted was made: its next counts only a second after that. */
	lastStatement(key: Key): number | undefined {
		this.replay();
		return this.stated.get(key);
	}

	/** Peers silent for STALE_MS go; returns those that went without a goodbye. Time also frees held records: see `released`. */
	expire(): Key[] {
		this.sweep();
		const now = this.o.now(), went: Key[] = [], said = new Set(this.messages.map((m) => m.author));
		for (const [k, l] of this.looks) {
			if (said.has(k) || this.statuses.has(k)) l.needed = now;
			else if (now - l.needed > LOOK_MS) this.looks.delete(k);
		}
		for (const [k, r] of this.statuses) {
			if (k === this.o.me || now - r.at <= STALE_MS) continue;
			this.statuses.delete(k);
			if (!r.body.leaving) went.push(k);
		}
		return went;
	}

	/** Everything a newly opened link gets, but chat. In an order a new state can apply: grants first. Of film and playback, only the winners. */
	snapshot(): Rec[] {
		const { film, seek, playback } = this.winners();
		const useful = seek && seek !== playback && later(seek, film);
		return [...this.log, ...(film ? [film] : []), ...(useful ? [seek] : []), ...(playback && playback !== film ? [playback] : []), ...this.heldLooks(), ...this.statuses.values()];
	}

	vector(): Sync {
		const top = new Map<Key, number>();
		for (const { author, seq } of this.messages) top.set(author, Math.max(seq, top.get(author) ?? seq));
		return { kind: 'sync', chat: [...top] };
	}

	missing(theirs: Sync): Rec[] {
		const have = new Map(theirs.chat);
		return this.messages.filter((m) => m.seq > (have.get(m.author) ?? -Infinity)).sort((a, b) => a.at - b.at);
	}

	/** For saving and restoring (store.ts): every record held. */
	records(): Rec[] {
		return [...this.log, ...this.films, ...new Set([...this.seeks, ...this.plays]), ...this.heldLooks(), ...this.statuses.values(), ...this.messages];
	}

	private heldLooks() {
		return [...this.looks.values()].map((l) => l.r);
	}

	private take(r: Rec) {
		if (is(r, 'chat')) return this.takeChat(r);
		if (is(r, 'status')) return this.takeStatus(r);
		if (is(r, 'look')) return this.takeLook(r);
		if (is(r, 'grant')) return this.takeGrant(r);
		if (is(r, 'film')) return admit(this.films, r);
		if (is(r, 'playback')) {
			const play = admit(this.plays, r), seek = r.body.seek && admit(this.seeks, r);
			return play || seek;
		}
		return false;
	}

	/** The limit needs arrival order, but what's kept doesn't: the latest per author, then the latest of those. */
	private takeChat(r: Of<'chat'>) {
		const m = this.messages, own = m.filter((x) => x.author === r.author);
		if (own.some((x) => x.seq === r.seq || Math.abs(x.at - r.at) < CHAT_GAP)) return false;
		const last = m.at(-1);
		m.splice(!last || r.at >= last.at - LIVE_MS ? m.length : m.findLastIndex((x) => x.at <= r.at) + 1, 0, r);
		if (own.length >= CHAT_PER_AUTHOR) remove(m, oldest([...own, r]));
		if (m.length > CHAT_SHOWN) remove(m, oldest(m));
		return m.includes(r);
	}

	private takeStatus(r: Of<'status'>) {
		const was = this.statuses.get(r.author);
		if (this.o.now() - r.at > STALE_MS || !later(r, was)) return false;
		// A goodbye can follow a status closely: the tab is closing. It can't follow a goodbye.
		if (was && r.at - was.at < SECOND && (!r.body.leaving || was.body.leaving)) return false;
		this.statuses.set(r.author, r);
		return true;
	}

	private takeLook(r: Of<'look'>) {
		if (!later(r, this.looks.get(r.author)?.r)) return false;
		this.looks.set(r.author, { r, needed: this.o.now() });
		return true;
	}

	/** Every grant enters, and the replay decides what counts. What doesn't can't push out what does. */
	private takeGrant(r: Of<'grant'>) {
		if (this.log.some((x) => same(x, r))) return false;
		this.log.push(r);
		this.log.sort(order);
		const others = () => this.log.filter((x) => x.author !== this.o.root);
		for (;;) { // dropping a statement that counted can change what counts after it
			this.steps = null;
			this.replay();
			const counted = others().filter((x) => this.counted.has(x));
			if (counted.length <= COUNTED) break;
			remove(this.log, counted[0]);
		}
		// Dropping what didn't count changes nothing.
		for (const x of others().filter((x) => !this.counted.has(x)).slice(0, -UNCOUNTED)) remove(this.log, x);
		return this.log.includes(r);
	}

	private early(r: Rec) {
		return (is(r, 'film') || is(r, 'playback') || is(r, 'grant')) && r.at > this.o.now() + FUTURE_MS;
	}

	private unallowed(r: Rec) {
		return (is(r, 'film') || is(r, 'playback')) && !this.hasControl(r.author, r.at);
	}

	private hold(r: Rec) {
		if (this.held.some((h) => same(h.r, r))) return;
		this.held.push({ r, got: this.o.now() });
		const own = this.held.filter((h) => h.r.author === r.author);
		if (r.author !== this.o.root && own.length > HOLD_PER_AUTHOR) remove(this.held, own.reduce((a, b) => (order(b.r, a.r) < 0 ? b : a)));
	}

	/** Time passing can free held records, or let them go. A record's wait for a grant starts once its time has come. */
	private sweep() {
		const now = this.o.now();
		this.held = this.held.filter((h) => now - Math.max(h.got, h.r.at - FUTURE_MS) <= HOLD_MS);
		if (!this.held.length) return;
		const was = this.winners();
		this.free();
		this.announce(was);
	}

	/** A freed grant can free what was passed over, so until nothing changes. */
	private free() {
		for (let again = true; again;) {
			again = false;
			for (const h of [...this.held].sort((a, b) => order(a.r, b.r))) {
				if (this.early(h.r) || this.unallowed(h.r)) continue;
				remove(this.held, h);
				if (!this.take(h.r)) continue;
				this.freed.push(h.r);
				again ||= is(h.r, 'grant');
			}
		}
	}

	/** A winner the log brought back may be news to a neighbour, who got only the one it replaced in a snapshot. */
	private announce(was: ReturnType<RoomState['winners']>) {
		const now = this.winners();
		const changed = [now.film !== was.film && now.film, now.playback !== was.playback && now.playback, now.seek !== was.seek && now.seek];
		for (const r of changed) if (r && !this.freed.includes(r)) this.freed.push(r);
	}

	/** `playback` is the latest of the winning film, play and seek: a film sets its playback too, and void plays can push a seek out of `plays`. */
	private winners() {
		const best = <R extends Rec>(rs: R[]) => rs.findLast((r) => this.hasControl(r.author, r.at));
		const film = best(this.films), play = best(this.plays), seek = best(this.seeks);
		const lastPlay = seek && later(seek, play) ? seek : play;
		const playback: Of<'film' | 'playback'> | undefined = lastPlay && later(lastPlay, film) ? lastPlay : film;
		return { film, seek, playback };
	}

	/** Each counted statement's result, in a fixed order, so all browsers reach the same answer. */
	private replay() {
		if (this.steps) return this.steps;
		const steps: Step[] = [], controllers = new Set<Key>(), counted = new Map<Key, number>();
		let everyone = false;
		this.counted = new Set();
		this.stated = counted;
		this.lastGrant = undefined;
		for (const r of this.log) {
			const { subject, on } = r.body, root = r.author === this.o.root, prior = counted.get(r.author);
			if (!root && ((!everyone && !controllers.has(r.author)) || (prior !== undefined && r.at - prior < SECOND))) continue;
			if (subject === null) {
				if (!on && !root) controllers.add(r.author);
				if (!on && !controllers.size) continue;
				everyone = on;
			}
			else if (on) controllers.add(subject);
			else {
				if (!everyone && controllers.size === 1 && controllers.has(subject)) continue;
				controllers.delete(subject);
			}
			steps.push({ at: r.at, controllers: new Set(controllers), everyone });
			counted.set(r.author, r.at);
			this.counted.add(r);
			if (!root) this.lastGrant = r;
		}
		return this.steps = steps;
	}

	private lookOf(k: Key) {
		const b = this.looks.get(k)?.r.body ?? NO_LOOK;
		return { name: cleanName(b.name), hue: cleanHue(b.hue), angle: cleanAngle(b.angle) };
	}
}
