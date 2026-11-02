// A session's room state: what signed records say, merged so that every browser comes to the same answer. Pure and
// synchronous: signatures are checked before `apply` (links.ts). Timestamps are the records' own, on the Convex clock.
import { CHAT_SHOWN, cleanAngle, cleanHue, cleanName, FUTURE_MS, MAX_FILM, MEDIA_TYPE, STALE_MS } from '../../../../convex/cowatchRules';
import type { Body, Key, Rec, Sync } from './wire';

export type PeerView = { _id: Key; name: string; hue: number; angle: number; control: boolean; online: true; film?: string; unreachable: boolean; joining: boolean; lag: number; readyAt?: number | null; relay?: true };
export type RoomView = { film?: { id: string; title: string; name?: string; size: number; type: string; fp?: string; duration: number; source: Key }; paused: boolean; pos: number; at: number; rate: number; epoch: number; ctrlTs: number; acted?: { peer: Key; at: number }; everyone?: boolean; peers: PeerView[]; gone: { _id: Key; name: string; hue: number; angle: number }[] };
export type ChatMsg = { _id: string; at: number; peer: Key; text: string; film?: string; t?: number };

type Of<K extends Body['kind']> = Rec & { body: Extract<Body, { kind: K }> };
type Step = { at: number; controllers: Set<Key>; everyone: boolean };

const GRANTS = 256; // the grant log's most entries
const HOLD_MS = 30_000, HOLD = 64; // how long and how many records wait for the grant that allows them
const LIVE_MS = 5000; // a message this much older than the last shown came by a sync, not the flood: it sorts into place
const FILM_ID = /^[A-Za-z0-9_-]{20,64}$/;
const SECOND = 1000, CHAT_GAP = 500, PLAYBACK_PER_SECOND = 4;
const NO_LOOK = { name: '', hue: cleanHue(NaN), angle: 0 };

const is = <K extends Body['kind']>(r: Rec, kind: K): r is Of<K> => r.body.kind === kind;
/** Any fixed order does, so long as each key has one spelling (wire.ts). */
const byKey = (a: Key, b: Key) => (a < b ? -1 : a > b ? 1 : 0);
/** Time, then key, then sequence: the order of the grant replay and of who wins. */
const order = (a: Rec, b: Rec) => a.at - b.at || byKey(a.author, b.author) || a.seq - b.seq;
const later = (a: Rec, b: Rec | undefined) => !b || order(a, b) > 0;
const crowded = (ats: number[], at: number, within: number, most: number) => ats.filter((x) => Math.abs(x - at) < within).length >= most;
const playable = (b: { pos: number; rate: number }) => b.pos >= 0 && b.rate >= 0.25 && b.rate <= 4;

/** What no honest peer sends, beyond what the wire format refuses. */
function sane(b: Body) {
	switch (b.kind) {
		case 'chat': return b.text.trim() !== '';
		case 'status': return b.lag >= 0;
		case 'film': return FILM_ID.test(b.id) && Number.isSafeInteger(b.size) && b.size > 0 && b.size <= MAX_FILM && MEDIA_TYPE.test(b.type) && b.duration >= 0 && playable(b);
		case 'playback': return playable(b);
		case 'signal': return false; // not room state: links.ts routes these
		default: return true;
	}
}

export class RoomState {
	private messages: Of<'chat'>[] = []; // in the order shown
	private statuses = new Map<Key, Of<'status'>>(); // a goodbye stays until stale, so nothing older brings its peer back
	private looks = new Map<Key, { r: Of<'look'>; got: number }>();
	private log: Of<'grant'>[] = [];
	private steps: Step[] = [];
	private stepsOf = 0; // the log's length when `steps` was worked out: it only grows
	private lastGrant?: Of<'grant'>;
	private film?: Of<'film'>;
	private playback?: Of<'film' | 'playback'>;
	private seek?: Of<'playback'>; // the latest seek, which a later playback record can beat and which still sets `epoch`
	private spent = new Map<string, number[]>(); // by kind and author: the latest `at`s of films and playback taken
	private held: { r: Rec; got: number }[] = [];
	private freed: Rec[] = [];

	constructor(private o: { root: Key; me: Key; now: () => number }) {}

	/** True if it's new and valid: forward it. False: drop. Records waiting on a grant are held and return false until then. */
	apply(r: Rec): boolean {
		this.dropHeld();
		if (r.at > this.o.now() + FUTURE_MS || !sane(r.body)) return false;
		if (this.waiting(r)) {
			this.hold(r);
			return false;
		}
		if (!this.take(r)) return false;
		if (is(r, 'grant')) this.free();
		return true;
	}

	/** Held records that a later grant made valid, as applied since the last call: forward these too. */
	released(): Rec[] {
		const out = this.freed;
		this.freed = [];
		return out;
	}

	view(): RoomView {
		const f = this.film?.body, p = this.playback, s = p?.body;
		const peers: PeerView[] = [...this.statuses.values()].filter((r) => !r.body.leaving).map(({ author, body: b }) => ({
			_id: author, ...this.lookOf(author), control: this.hasControl(author), online: true,
			...(b.film !== undefined && { film: b.film }), unreachable: b.unreachable, joining: b.joining, lag: b.lag,
			...(b.wait !== undefined && { readyAt: b.wait }), ...(b.relay && { relay: true as const })
		}));
		const here = new Set(peers.map((x) => x._id));
		const gone = [...new Set(this.messages.map((m) => m.author))].filter((k) => !here.has(k) && this.looks.has(k)).map((k) => ({ _id: k, ...this.lookOf(k) }));
		this.replay();
		const acted = [p, this.film, this.lastGrant].reduce<Rec | undefined>((a, x) => (x && later(x, a) ? x : a), undefined);
		return {
			...(f && { film: { id: f.id, title: f.title, ...(f.name !== undefined && { name: f.name }), size: f.size, type: f.type.toLowerCase(), ...(f.fp !== undefined && { fp: f.fp }), duration: f.duration, source: f.source } }),
			paused: s?.paused ?? true, pos: s?.pos ?? 0, at: s ? (s.kind === 'playback' ? s.start : p!.at) : 0, rate: s?.rate ?? 1,
			epoch: Math.max(this.film?.at ?? 0, this.seek?.at ?? 0), ctrlTs: p?.at ?? 0,
			...(acted && { acted: { peer: acted.author, at: acted.at } }),
			...(this.steps.at(-1)?.everyone && { everyone: true }),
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

	/** Peers silent for STALE_MS go; returns those that went without a goodbye. */
	expire(): Key[] {
		this.dropHeld();
		const now = this.o.now(), went: Key[] = [];
		for (const [k, r] of this.statuses) {
			if (k === this.o.me || now - r.at <= STALE_MS) continue;
			this.statuses.delete(k);
			if (!r.body.leaving) went.push(k);
		}
		const said = new Set(this.messages.map((m) => m.author));
		// By when it came: a look can come just before its peer's first status, and needn't be new.
		for (const [k, { got }] of this.looks) if (!said.has(k) && !this.statuses.has(k) && now - got > STALE_MS) this.looks.delete(k);
		return went;
	}

	/** Everything a newly opened link gets, but chat. In an order a new state can apply: grants first. */
	snapshot(): Rec[] {
		this.replay();
		const seek = this.seek && this.seek !== this.playback && later(this.seek, this.film) ? [this.seek] : [];
		const playback = this.playback && this.playback !== this.film ? [this.playback] : [];
		return [...this.log, ...(this.film ? [this.film] : []), ...seek, ...playback, ...[...this.looks.values()].map((l) => l.r), ...this.statuses.values()];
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
		return [...this.snapshot(), ...this.messages];
	}

	private take(r: Rec) {
		if (is(r, 'chat')) return this.takeChat(r);
		if (is(r, 'status')) return this.takeStatus(r);
		if (is(r, 'look')) return this.takeLook(r);
		if (is(r, 'grant')) return this.takeGrant(r);
		if (is(r, 'film')) return this.takeFilm(r);
		if (is(r, 'playback')) return this.takePlayback(r);
		return false;
	}

	private takeChat(r: Of<'chat'>) {
		const m = this.messages, own = m.filter((x) => x.author === r.author);
		if (own.some((x) => x.seq === r.seq) || crowded(own.map((x) => x.at), r.at, CHAT_GAP, 1)) return false;
		const last = m.at(-1);
		const i = !last || r.at >= last.at - LIVE_MS ? m.length : m.findLastIndex((x) => x.at <= r.at) + 1;
		if (i === 0 && m.length >= CHAT_SHOWN) return false;
		m.splice(i, 0, r);
		if (m.length > CHAT_SHOWN) m.shift();
		return true;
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
		this.looks.set(r.author, { r, got: this.o.now() });
		return true;
	}

	private takeGrant(r: Of<'grant'>) {
		const own = this.log.filter((x) => x.author === r.author);
		if (own.some((x) => x.seq === r.seq) || this.log.length >= GRANTS) return false;
		if (r.author !== this.o.root && crowded(own.map((x) => x.at), r.at, SECOND, 1)) return false;
		this.log.push(r);
		return true;
	}

	private takeFilm(r: Of<'film'>) {
		if (!later(r, this.film) || !this.spend(r, 1)) return false;
		this.film = r;
		if (later(r, this.playback)) this.playback = r;
		return true;
	}

	private takePlayback(r: Of<'playback'>) {
		const newest = later(r, this.playback), newestSeek = r.body.seek && later(r, this.seek);
		if ((!newest && !newestSeek) || !this.spend(r, PLAYBACK_PER_SECOND)) return false;
		if (newest) this.playback = r;
		if (newestSeek) this.seek = r;
		return true;
	}

	/** On the record's own `at`, as a sync delivers bursts. */
	private spend(r: Rec, most: number) {
		const key = `${r.body.kind} ${r.author}`, ats = this.spent.get(key) ?? [];
		if (crowded(ats, r.at, SECOND, most)) return false;
		this.spent.set(key, [...ats, r.at].sort((a, b) => a - b).slice(-most));
		return true;
	}

	private waiting(r: Rec) {
		const needs = is(r, 'film') || is(r, 'playback') || (is(r, 'grant') && r.author !== this.o.root);
		return needs && !this.hasControl(r.author, r.at);
	}

	private hold(r: Rec) {
		if (this.held.some((h) => h.r.author === r.author && h.r.seq === r.seq && h.r.body.kind === r.body.kind)) return;
		if (this.held.length >= HOLD) this.held.shift();
		this.held.push({ r, got: this.o.now() });
	}

	private dropHeld() {
		const now = this.o.now();
		this.held = this.held.filter((h) => now - h.got <= HOLD_MS);
	}

	/** In replay order, so one pass frees a chain: what allows a record comes before it. */
	private free() {
		for (const h of [...this.held].sort((a, b) => order(a.r, b.r))) {
			if (this.waiting(h.r)) continue;
			this.held.splice(this.held.indexOf(h), 1);
			if (this.take(h.r)) this.freed.push(h.r);
		}
	}

	/** Each counted statement's result, in a fixed order, so all browsers reach the same answer. */
	private replay() {
		if (this.stepsOf === this.log.length) return this.steps;
		this.log.sort(order);
		const controllers = new Set<Key>();
		let everyone = false;
		this.steps = [];
		this.lastGrant = undefined;
		for (const r of this.log) {
			const { subject, on } = r.body, root = r.author === this.o.root;
			if (!root && !everyone && !controllers.has(r.author)) continue;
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
			this.steps.push({ at: r.at, controllers: new Set(controllers), everyone });
			if (!root) this.lastGrant = r;
		}
		this.stepsOf = this.log.length;
		return this.steps;
	}

	private lookOf(k: Key) {
		const b = this.looks.get(k)?.r.body ?? NO_LOOK;
		return { name: cleanName(b.name), hue: cleanHue(b.hue), angle: cleanAngle(b.angle) };
	}
}
