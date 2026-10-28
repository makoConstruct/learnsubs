import type { Nat } from './overlay';
import { rates, type Telemetry } from './telemetry';
import type { Mapping, Reach } from './webrtc';

/** What a peer says of itself to the room, passed on peer to peer over the swarm's links (telemetry only: nothing that
 * dials, routes or fetches reads it). `at`: its author's `Date.now()` when written; of two cards for one peer the newer
 * wins. A link: `relayed`, either end of its selected pair is a relay; `rtt`, ms; `down`/`up`, bits per second received
 * from and sent to that peer since the author's previous card. */
export type CardLink = { peer: string; relayed: boolean; rtt?: number; down: number; up: number; lanes: number };
export type Card = { id: string; at: number; nat?: Nat; mapping?: Mapping; ip?: Reach; buffer?: number; links: CardLink[] };
/** What a swarm's network tells it so it can write and take cards: who it is, who the room has, and its STUN probe. */
export type CardSelf = { me: string; member(id: string): boolean; about(): { mapping: Mapping; ip?: Reach } };

export const CARD_MS = 5000; // a peer writes its card this often
export const CARD_TTL_MS = 30_000; // a card not refreshed for this long, by when it was received here, is forgotten
export const MAX_CARD_LINKS = 32, MAX_CARDS = 16; // in a card; in a message
export const MAX_CARD_LANES = 12; // the most lanes either swarm opens between two peers: the mesh 8, the tree 12
const MAX_ID = 128; // characters in a peer id (protocol.ts)
const NATS = ['open', 'cone', 'symmetric', 'unknown'] as const satisfies readonly Nat[];
const MAPPINGS = ['stable', 'varies', 'unknown'] as const satisfies readonly Mapping[];
const REACHES = ['v4', 'v6', 'v4+v6'] as const satisfies readonly Reach[];
const one = (list: readonly string[], v: unknown): boolean => list.includes(v as string);

const id = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_ID;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const rate = (v: unknown): v is number => typeof v === 'number' && v >= 0 && Number.isFinite(v);

function link(v: unknown): CardLink | undefined {
	if (!record(v) || !id(v.peer) || typeof v.relayed !== 'boolean' || (v.rtt !== undefined && !rate(v.rtt)) || !rate(v.down) || !rate(v.up) ||
		!Number.isInteger(v.lanes) || Number(v.lanes) < 1 || Number(v.lanes) > MAX_CARD_LANES) return;
	return { peer: v.peer, relayed: v.relayed, ...(v.rtt !== undefined && { rtt: v.rtt }), down: v.down, up: v.up, lanes: Number(v.lanes) };
}
function card(v: unknown): Card | undefined {
	if (!record(v) || !id(v.id) || !Number.isSafeInteger(v.at) || Number(v.at) < 0 || (v.nat !== undefined && !one(NATS, v.nat)) ||
		(v.mapping !== undefined && !one(MAPPINGS, v.mapping)) || (v.ip !== undefined && !one(REACHES, v.ip)) ||
		(v.buffer !== undefined && !rate(v.buffer)) || !Array.isArray(v.links) || v.links.length > MAX_CARD_LINKS) return;
	const links: CardLink[] = [];
	for (const l of v.links) {
		const ok = link(l);
		if (!ok) return;
		links.push(ok);
	}
	return { id: v.id, at: Number(v.at), ...(v.nat !== undefined && { nat: v.nat as Nat }), ...(v.mapping !== undefined && { mapping: v.mapping as Mapping }),
		...(v.ip !== undefined && { ip: v.ip as Reach }), ...(v.buffer !== undefined && { buffer: v.buffer as number }), links };
}
/** A message's valid cards, checked field by field (anything else dropped), each invalid one left out; none if it isn't
 * an array of at most MAX_CARDS. A bad card never fails the link: a newer peer's may not parse here. */
export function parseCards(v: unknown): Card[] {
	if (!Array.isArray(v) || v.length > MAX_CARDS) return [];
	const out: Card[] = [];
	for (const c of v) {
		const ok = card(c);
		if (ok) out.push(ok);
	}
	return out;
}
/** Cards as messages within what `parseCards` takes; none for none. */
export function cardMessages(cards: Card[]): { t: 'cards'; cards: Card[] }[] {
	const out: { t: 'cards'; cards: Card[] }[] = [];
	for (let k = 0; k < cards.length; k += MAX_CARDS) out.push({ t: 'cards', cards: cards.slice(k, k + MAX_CARDS) });
	return out;
}

/** `x` to 2 significant figures. */
export const sig2 = (x: number): number => (x === 0 ? 0 : Number(x.toPrecision(2)));

/** This peer's card from its telemetry now (`after`) and at its previous card (`before`, for rates). */
export function cardOf(id: string, before: Telemetry | null, after: Telemetry, about: { nat?: Nat; mapping?: Mapping; ip?: Reach }): Card {
	const { peers } = rates(before, after);
	const links = after.links.slice(0, MAX_CARD_LINKS).map((l): CardLink => {
		const r = peers.get(l.peer), rtt = l.path?.rttMs;
		return { peer: l.peer, relayed: l.path?.local === 'relay' || l.path?.remote === 'relay', ...(rtt !== undefined && { rtt }),
			down: sig2(r?.down ?? 0), up: sig2(r?.up ?? 0), lanes: l.lanes };
	});
	return { id, at: Date.now(), ...(about.nat && { nat: about.nat }), ...(about.mapping && { mapping: about.mapping }), ...(about.ip && { ip: about.ip }),
		...(after.buffer !== undefined && { buffer: Math.round(after.buffer * 10) / 10 }), links };
}

/** A card's links other than to this peer (`me`) and to peers the room doesn't have. */
export const otherLinks = (card: Card, me: string, inRoom: (id: string) => boolean): CardLink[] =>
	card.links.filter((l) => l.peer !== me && inRoom(l.peer));

/** The cards a swarm holds: its own and the newest it has received of each other room peer's. Each version crosses each
 * link at most once each way and never back over a link it has come over (`changed`), and no peer is sent its own, so
 * loops in the mesh die out without a hop limit. */
export class Cards {
	private held = new Map<string, { card: Card; from?: string; got: number }>(); // by author; `from`: the link peer it came on; `got`: performance.now() then
	private sent = new Map<string, Map<string, number>>(); // by link peer: the `at` of each author's card last sent on it
	private mine?: string;

	get size(): number { return this.held.size; }
	/** This peer's card, replacing the previous one; it never expires. */
	own(card: Card): void {
		this.mine = card.id;
		this.held.set(card.id, { card, got: performance.now() });
	}
	/** Takes each card newer than the one held, for a peer the room has (`member`) other than this one (`me`), as come
	 * from link peer `from`. Each version of this peer's card or a room peer's that `from` sends counts as sent to it,
	 * taken or not: `from` has it. */
	merge(cards: Card[], from: string, me: string, member: (id: string) => boolean): void {
		const got = performance.now(), sent = this.sentTo(from);
		for (const card of cards) {
			if (card.id !== me && !member(card.id)) continue;
			if ((sent.get(card.id) ?? -1) < card.at) sent.set(card.id, card.at);
			const was = this.held.get(card.id);
			if (card.id === me || (was && was.card.at >= card.at)) continue;
			this.held.set(card.id, { card, from, got });
		}
	}
	/** The cards newer than those last sent on link `to` or come from it, other than its own; marked sent. */
	changed(to: string): Card[] {
		const sent = this.sentTo(to), out: Card[] = [];
		for (const { card, from } of this.held.values()) {
			if (card.id === to || from === to || sent.get(card.id) === card.at) continue;
			sent.set(card.id, card.at);
			out.push(card);
		}
		return out;
	}
	/** Every card held but its own, for a link that just opened; marked sent. */
	all(to: string): Card[] {
		const sent = this.sentTo(to), out: Card[] = [];
		for (const { card } of this.held.values()) {
			if (card.id === to) continue;
			sent.set(card.id, card.at);
			out.push(card);
		}
		return out;
	}
	/** Forgets what was sent on link `to` and which cards came from it: the link closed. */
	drop(to: string): void {
		this.sent.delete(to);
		for (const h of this.held.values()) if (h.from === to) delete h.from;
	}
	/** Forgets cards not refreshed for CARD_TTL_MS since they were received (`now`: performance.now()). */
	expire(now: number): void {
		for (const [id, h] of this.held) {
			if (id === this.mine || now - h.got <= CARD_TTL_MS) continue;
			this.held.delete(id);
			for (const sent of this.sent.values()) sent.delete(id);
		}
	}
	/** The cards held other than this peer's (`me`). */
	list(me: string): Card[] {
		return [...this.held.values()].filter((h) => h.card.id !== me).map((h) => h.card);
	}
	private sentTo(to: string): Map<string, number> {
		let sent = this.sent.get(to);
		if (!sent) this.sent.set(to, sent = new Map());
		return sent;
	}
}
