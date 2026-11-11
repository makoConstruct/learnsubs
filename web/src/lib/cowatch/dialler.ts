// How a WebRTC connection to a peer gets made, once, for whoever needs one: a room's links (room/links.ts), a film's
// (swarm.ts) and a film neighbour's further lanes (neighbour.ts) each hold a Dialler and give it their own way of
// sending signals. Link (transport.ts) is one connection; this is the negotiation around it. The rules
// (docs/superpowers/specs/2026-11-11-cowatch-dialler-design.md):
//
// 1. The dialling end makes the link and an offer, the other end answers, and the link is the dial's once its channel
//    opens: within DIAL_MS.links when its signals go over links, DIAL_MS.convex when they go through Convex.
// 2. A dial that fails before then is tried once more the other way: this end asks, the other end offers. A join's
//    second try is sent `sure`. It asks for the session's relays only if the first found no network path. Not when the
//    other end failed at the welcome, when another dial of its group has won, or for a dial made `once`.
// 3. For the main link to a peer, a dial of the other end's that arrives while this end's own dial to it has had
//    nothing back is settled the same way at both ends: a dial whose signals go through Convex wins over one sent
//    over links, which may never be heard (a route that has gone); between two of a kind, the lower key's wins. The
//    loser drops its own dial and takes the other's, and whoever waits on the dropped dial gets the winning link. One
//    connection is made.
// 4. An offer older than the signal that made the present main link is a dial the other end has since dropped, and
//    is ignored. A newer one means it let the link go, or reloaded: the new offer replaces the link.
// 5. A dial marked `extra` is beside the main link. Rules 3 and 4 don't apply to it, and its offer says so.
// 6. Over links candidates trickle; through Convex a description goes whole and none follow. Candidates that come
//    before their offer wait for it.
// 7. An attempt that ends before its channel opens tells the other end the stage it failed at, or that it was
//    cancelled; not when the other end said so first, or never heard of it.
// 8. A link id that is over is remembered, and signals for it are ignored.
import { DIAL_MS, type Link } from './transport';
import { ConnectionError, failure, within, type Failure, type SignalBody } from './webrtc';

/** Dials that went out together: once one has won, the others aren't tried a second time. */
export type Group = { done: boolean };
/** What a dial is for. `join`: a peer's way into a film. `extra`: beside the pair's main link (a lane; the link that
 * replaces a relayed one). */
export type About = { join: boolean; extra: boolean };
/** How one of its signals goes. `sure`: a join's second try, or a reply to what came through Convex: not by a route that
 * may be gone. */
export type How = About & { sure: boolean };
export type DialHost = {
	me: string;
	channel: { label: string; ordered: boolean };
	/** Key order: the lower key's offer wins when two cross. */
	compare(a: string, b: string): number;
	/** A new Link to `remote` whose signals go out through `publish`. `relay`: with the session's relays. */
	make(remote: string, id: string, role: 'offerer' | 'answerer', publish: (s: SignalBody) => Promise<unknown>, relay: boolean, about: About): Promise<Link>;
	/** One signal for `remote` about link `id`. Rejects if nothing took it. The owner decides the path, and so which
	 * dials may cost a Convex call. */
	send(remote: string, id: string, s: SignalBody, how: How): Promise<unknown>;
	/** Whether that signal would go through Convex, where each is a call: the link's descriptions then go whole. */
	throughConvex(remote: string, id: string, how: How): boolean;
	/** A dial from `remote`: taken; refused, and told so (no room for it); or ignored. */
	answers(remote: string, id: string, about: About): 'take' | 'refuse' | 'ignore';
	/** A link's channel has opened: this end's dial (`mine`) or the other's. */
	opened(link: Link, about: About & { mine: boolean }): void;
};

const RETIRED = 256, EARLY = 32, EARLY_ICE = 128;
const rid = () => Math.random().toString(36).slice(2, 10);
/** A link by its peer and id: ids are each peer's own, so one peer can't take or block another's by using its id. */
const key = (remote: string, id: string) => `${remote} ${id}`;
const remember = <T>(set: Set<T>, x: T, most: number) => {
	set.add(x);
	if (set.size > most) set.delete(set.values().next().value!);
};

type Opened = { link: Link; mine: boolean };
/** A link being made, then open, until it closes. */
type Attempt = About & {
	remote: string; id: string; role: 'offerer' | 'answerer';
	tries: 0 | 1 | 2; // of this end's dial: the second the other way; 0: the other end's dial
	ask: boolean; // this end asked, and the other offers
	once: boolean; group?: Group;
	relay: boolean; // it asked for the session's relays
	convex: boolean; // its first signal came through Convex: replies go that way, as a route over links may be gone
	seq: number; // of the other end's signal that made this link theirs: its offer or answer; -1 before any
	link?: Link; open: boolean; ended: boolean;
	quiet: boolean; // its end isn't a failed dial, and the other end needn't be told
	told: boolean; // the other end let it go: it needn't be told
	heard: boolean; // the other end has heard of it: this end's first signal for it went, or it is the other end's dial
	failure?: Failure; // why it ended, where its link doesn't say
	done: Promise<Opened>; settle(outcome: Opened | Promise<Opened>): void; lost(e: ConnectionError): void;
};

export class Dialler {
	private attempts = new Map<string, Attempt>(); // by peer and link id (key)
	private main = new Map<string, Attempt>(); // by peer: its one main attempt or link
	private retired = new Set<string>(); // links over with (key): late signals for them are ignored
	private early = new Map<string, { candidates: (RTCIceCandidateInit | null)[]; timer: ReturnType<typeof setTimeout> }>(); // ICE that overtook its offer, by key
	private preferred = new Map<string, boolean>(); // by peer: this end asked, the last time a dial to it opened
	private arrivals = 0; // the order signals came in, for those that bring no number of their own
	private closed = false;

	constructor(private host: DialHost) {}

	/** Dials and links not yet open. */
	get busy(): number { return [...this.attempts.values()].filter((p) => !p.open).length; }

	/** Whether the main link to `remote` is being made, by either end's dial. */
	dialling(remote: string): boolean {
		const p = this.main.get(remote);
		return !!p && !p.open;
	}

	/** An open link to `remote`: this dial's, the main one there already is or is being made, or the other end's if
	 * its dial crossed this one and won (`mine` false). Rejects with the failure of the last try. `ask`: this end asks
	 * and the other offers (default: the way that last worked with `remote`, else this end offers). */
	dial(remote: string, how: { join?: boolean; extra?: boolean; once?: boolean; ask?: boolean; group?: Group } = {}): Promise<Opened> {
		if (this.closed) return Promise.reject(failure('setup', 'connectionsClosed'));
		const known = how.extra ? undefined : this.main.get(remote);
		if (known) return known.done;
		const ask = how.ask ?? this.preferred.get(remote) ?? false;
		const p = this.track(remote, rid(), ask ? 'answerer' : 'offerer', { join: !!how.join, extra: !!how.extra });
		p.tries = 1;
		p.ask = ask;
		p.once = !!how.once;
		p.group = how.group;
		void (ask ? this.ask(p) : this.offer(p));
		return p.done;
	}

	/** A signal from `from` about link `id`. `seq`: its place among `from`'s signals, where they have one (else the
	 * order it came in). `convex`: it came through Convex. */
	async onSignal(from: string, id: string, s: SignalBody, seq = ++this.arrivals, convex = false): Promise<void> {
		const k = key(from, id);
		if (this.closed || this.retired.has(k)) return;
		const p = this.attempts.get(k);
		if (p) return this.own(p, s, seq);
		if (s.k === 'cancel' || s.k === 'error') {
			remember(this.retired, k, RETIRED);
			const e = this.early.get(k);
			if (e) { clearTimeout(e.timer); this.early.delete(k); }
		}
		else if (s.k === 'ice') this.hold(from, id, s.candidates);
		else if (s.k === 'offer' || s.k === 'reverse') await this.incoming(from, id, s, seq, convex);
	}

	/** Ends dials under way, telling nobody. Open links are their owner's to close. */
	close(): void {
		if (this.closed) return;
		this.closed = true;
		for (const e of this.early.values()) clearTimeout(e.timer);
		this.early.clear();
		for (const p of [...this.attempts.values()]) if (!p.open) this.end(p);
	}

	private how(p: Attempt): How { return { join: p.join, extra: p.extra, sure: p.convex || (p.tries === 2 && p.join) }; }

	private track(remote: string, id: string, role: Attempt['role'], about: About): Attempt {
		let settle!: Attempt['settle'], lost!: Attempt['lost'];
		const done = new Promise<Opened>((res, rej) => { settle = res; lost = rej; });
		done.catch(() => {});
		const p: Attempt = { ...about, remote, id, role, tries: 0, ask: false, once: false, relay: false, convex: false, seq: -1, open: false, ended: false, quiet: false, told: false, heard: false, done, settle, lost };
		this.attempts.set(key(remote, id), p);
		if (!p.extra) this.main.set(remote, p);
		return p;
	}

	/** Its link, with what an offer says added to its offer or its request for one. The channel can open before
	 * signalling finishes, so the wait for it starts here. */
	private async connect(p: Attempt): Promise<Link> {
		const flags = { ...(p.join && { join: true as const }), ...(p.extra && { extra: true as const }) };
		const publish = (s: SignalBody) => { p.heard = true; return this.host.send(p.remote, p.id, s.k === 'offer' ? { ...s, ...flags } : s, this.how(p)); };
		const link = await this.host.make(p.remote, p.id, p.role, publish, p.relay, { join: p.join, extra: p.extra });
		if (p.ended || this.closed) {
			link.close();
			throw failure('setup', 'connectionsClosed');
		}
		p.link = link;
		link.whole = () => this.host.throughConvex(p.remote, p.id, this.how(p));
		const before = link.onclose;
		link.onclose = () => { before(); this.gone(p); };
		const early = this.early.get(key(p.remote, p.id));
		if (early) {
			clearTimeout(early.timer);
			this.early.delete(key(p.remote, p.id));
			for (const c of early.candidates) await link.candidate(c);
		}
		void link.ready(link.whole() ? DIAL_MS.convex : DIAL_MS.links).then(() => this.opened(p), (e: unknown) => {
			if (e instanceof ConnectionError) link.fail(e); // so its end says at what stage
			else link.close();
		});
		return link;
	}

	private async offer(p: Attempt) {
		try {
			const link = await this.connect(p);
			if (p.group?.done) throw failure('setup', 'anotherSelected');
			link.channel(link.pc.createDataChannel(this.host.channel.label, { ordered: this.host.channel.ordered }));
			await link.describe('offer');
		} catch (e) { this.fail(p, e, () => failure(p.link?.stage ?? 'setup', 'attemptFailed', e)); }
	}

	/** This end asks, and the other makes the offer. */
	private async ask(p: Attempt) {
		try {
			const link = await this.connect(p);
			if (p.group?.done) throw failure('setup', 'anotherSelected'); // before it opens an allocation
			link.pc.ondatachannel = (e) => link.channel(e.channel);
			link.setStage('signalling');
			const flags = { ...(p.join && { join: true as const }), ...(p.extra && { extra: true as const }) };
			p.heard = true;
			await within(this.host.send(p.remote, p.id, { k: 'reverse', ...flags }, this.how(p)), 10_000, () => failure('signalling', 'reverseTimeout'));
		} catch (e) { this.fail(p, e, () => failure(p.link?.stage ?? 'setup', 'attemptFailed', e)); }
	}

	/** One of this attempt's own signals. */
	private async own(p: Attempt, s: SignalBody, seq: number) {
		const link = p.link;
		try {
			if (s.k === 'answer' && p.role === 'offerer' && link && !link.pc.remoteDescription) {
				p.seq = seq;
				await link.description('answer', s.sdp, s.whole);
			}
			else if (s.k === 'offer' && p.ask && link && !link.pc.remoteDescription) {
				p.seq = seq;
				await link.description('offer', s.sdp, s.whole);
				await link.describe('answer');
			}
			else if (s.k === 'ice' && link) for (const c of s.candidates) await link.candidate(c);
			else if (s.k === 'ice') this.hold(p.remote, p.id, s.candidates); // its link is still being made
			else if (s.k === 'cancel' || s.k === 'error') {
				p.told = true;
				const why = s.k === 'error' ? failure(s.stage, 'remoteFailed') : failure('signalling', 'remoteCancelled');
				p.failure = why.failure;
				if (s.k === 'error') link?.fail(why);
				this.end(p);
			}
		} catch (e) { this.fail(p, e, () => (s.k === 'ice' ? failure('ice', 'candidateApply', e) : failure('answer', s.k === 'offer' ? 'reverseAnswer' : 'answerApply', e))); }
	}

	/** The other end's dial: its offer, or its request for one. */
	private async incoming(from: string, id: string, s: Extract<SignalBody, { k: 'offer' | 'reverse' }>, seq: number, convex: boolean) {
		const about = { join: s.join === true, extra: s.extra === true };
		const answer = this.host.answers(from, id, about);
		if (answer !== 'take') {
			remember(this.retired, key(from, id), RETIRED);
			if (answer === 'refuse') void this.host.send(from, id, { k: 'cancel' }, { ...about, sure: convex }).catch(() => {});
			return;
		}
		const p = about.extra ? undefined : this.main.get(from);
		// This end's own dial, with nothing back for it yet: its offer unanswered, or its request for one not yet met.
		const dialling = !!p && p.tries > 0 && !p.open && p.seq < 0;
		// Which of two crossing dials is kept: both ends see the same of each (rule 3).
		const heard = (convex: boolean) => (convex ? 0 : 1);
		const mine = dialling ? heard(this.host.throughConvex(p.remote, p.id, this.how(p))) - heard(convex) || this.host.compare(this.host.me, from) : 0;
		if (p && (seq < p.seq || mine < 0)) return void remember(this.retired, key(from, id), RETIRED);
		const next = this.track(from, id, s.k === 'reverse' ? 'offerer' : 'answerer', about);
		next.seq = seq;
		next.convex = convex;
		next.heard = true;
		if (p) {
			p.settle(next.done); // whoever waits on that dial gets this link
			p.quiet = true;
			this.end(p);
		}
		if (s.k === 'reverse') return this.offer(next);
		try {
			const link = await this.connect(next);
			link.pc.ondatachannel = (e) => link.channel(e.channel);
			await link.description('offer', s.sdp, s.whole);
			await link.describe('answer');
		} catch (e) { this.fail(next, e, () => failure('answer', 'offerAnswer', e)); }
	}

	private hold(from: string, id: string, candidates: (RTCIceCandidateInit | null)[]) {
		const k = key(from, id);
		let e = this.early.get(k);
		if (!e && this.early.size < EARLY) {
			e = { candidates: [], timer: setTimeout(() => this.early.delete(k), DIAL_MS.convex) };
			this.early.set(k, e);
		}
		e?.candidates.push(...candidates.slice(0, EARLY_ICE - e.candidates.length));
	}

	private opened(p: Attempt) {
		if (p.ended) return;
		p.open = true;
		if (p.tries) this.preferred.set(p.remote, p.ask);
		this.host.opened(p.link!, { mine: p.tries > 0, join: p.join, extra: p.extra });
		p.settle({ link: p.link!, mine: p.tries > 0 });
	}

	/** It failed: its link says at what stage, and closes. */
	private fail(p: Attempt, e: unknown, otherwise: () => ConnectionError) {
		const error = e instanceof ConnectionError ? e : otherwise();
		if (p.link && !p.link.closed) return p.link.fail(error);
		p.failure ??= error.failure;
		this.end(p);
	}

	private end(p: Attempt) {
		p.link?.close();
		this.gone(p);
	}

	/** However it ended. One that never opened tells the other end, and a dial's first try goes on to its second. */
	private gone(p: Attempt) {
		if (p.ended) return;
		p.ended = true;
		remember(this.retired, key(p.remote, p.id), RETIRED);
		if (this.attempts.get(key(p.remote, p.id)) === p) this.attempts.delete(key(p.remote, p.id));
		if (this.main.get(p.remote) === p) this.main.delete(p.remote);
		const was = p.open, problem = p.link?.problem ?? p.failure;
		p.open = false;
		if (!was && !p.quiet && !this.closed) {
			if (!p.told && p.heard) void this.host.send(p.remote, p.id, problem ? { k: 'error', stage: problem.stage } : { k: 'cancel' }, this.how(p)).catch(() => {});
			if (p.tries === 1 && !p.once && problem?.stage !== 'welcome' && !p.group?.done) return p.settle(this.again(p, problem));
		}
		// The other end's dial: whoever waited on it here (its own dial dropped for it, or made while it was under way)
		// learns only that it didn't open. Not the stage, which its owner would read as this pair's: the other end may
		// yet try the other way, or with relays.
		if (!p.tries && !was && !this.closed) return p.lost(failure('signalling', 'remoteFailed'));
		p.lost(new ConnectionError(problem ?? { stage: 'setup', code: this.closed ? 'connectionsClosed' : 'peerClosed' }));
	}

	/** A dial's second try: the other way. With the relays only if the first found no path, as they'd open an allocation. */
	private again(first: Attempt, problem?: Failure): Promise<Opened> {
		const p = this.track(first.remote, rid(), first.ask ? 'offerer' : 'answerer', { join: first.join, extra: first.extra });
		p.tries = 2;
		p.ask = !first.ask;
		p.group = first.group;
		p.relay = problem?.stage === 'ice';
		void (p.ask ? this.ask(p) : this.offer(p));
		return p.done;
	}
}
