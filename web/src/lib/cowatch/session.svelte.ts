import type { ConvexClient } from 'convex/browser';
import type { FunctionReturnType } from 'convex/server';
import { PUBLIC_CONVEX_URL } from '$app/env/public';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { CHAT_SHOWN, filmType, follow, JOIN_BUFFER, JOIN_LEAD, joinTarget, lag, position, START_DELAY, type Playback } from '../../../convex/cowatchRules';
import { isMediaRecovering } from '../render/media-recovery';
import { recallFilm, rememberFilm } from '../saveas';
import { parseMeta, type Meta } from './meta';
import { META, Swarm, type Signal } from './swarm';
import { streamUrl } from './stream';
import { parentsFor } from './tree';
import { SignalInbox } from './signals';
import { ConnectionError, failure, type Diagnostic, type Failure } from './transport';
import { t } from '../i18n/index.svelte';
import { errorText } from '../errors';

export type Room = NonNullable<FunctionReturnType<typeof api.cowatch.room>>;
export type PeerRow = Room['peers'][number];
export type Film = NonNullable<Room['film']>;
export type ChatMsg = FunctionReturnType<typeof api.cowatch.chat>[number];
export { parseMeta, type Meta };
/** What the source keeps of a film it put on (saveas.ts rememberFilm), to send it again after a reload. The room has
 * the file's name and fingerprint too, except rooms from when it didn't (21 Oct 2026). */
type Kept = { meta: Meta; name?: string; fp?: string };
type PeerId = Id<'cowatchPeers'>;
type State = Playback & { epoch: number; ctrlTs: number };

const secret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_');
// The chat comes in two subscriptions split at a time: the messages before it, and those after it, which is sent again
// with each new message. Once the second has CHAT_LIVE, the split moves up to leave it CHAT_LIVE_KEPT.
const CHAT_LIVE = 50, CHAT_LIVE_KEPT = 10;
const siteUrl = PUBLIC_CONVEX_URL.replace(/\.convex\.cloud\/?$/, '.convex.site').replace(/:3210\/?$/, ':3211');

// Kept in this browser: the name and colour shown in chat, and who this browser is in each session it joined.
function stored<T>(key: string, fallback: T, where: () => Storage = () => localStorage): T {
	try { return JSON.parse(where().getItem(key) ?? '') ?? fallback; } catch { return fallback; }
}
function store(key: string, value: unknown, where: () => Storage = () => localStorage) {
	try { where().setItem(key, JSON.stringify(value)); } catch { /* private window */ }
}
/** Who this browser has been in a session: a row per tab that was in it at once, the latest first. Kept for the
 * last KEEP_SESSIONS sessions. */
type Mine = { peer: PeerId; secret: string };
const KEEP_SESSIONS = 50, KEEP_ROWS = 8;
const minesIn = (all: Record<string, Mine | Mine[]>, token: string): Mine[] => { const m = all[token]; return Array.isArray(m) ? m : m ? [m] : []; };
function keepMine(token: string, mine: Mine) {
	const all = stored<Record<string, Mine | Mine[]>>('cowatch-peers', {});
	const rows = [mine, ...minesIn(all, token).filter((m) => m.peer !== mine.peer)].slice(0, KEEP_ROWS);
	delete all[token];
	const kept = Object.entries(all).slice(-(KEEP_SESSIONS - 1));
	store('cowatch-peers', Object.fromEntries([...kept, [token, rows]]));
}
const pick = <T>(xs: T[]) => xs[crypto.getRandomValues(new Uint32Array(1))[0] % xs.length];
export const randomHue = () => crypto.getRandomValues(new Uint16Array(1))[0] % 360;
/** Where the coloured half of someone's disc can point, in degrees counterclockwise from rightwards. Stored as one
 * of the eight multiples of 45; straight up and down aren't offered. */
export const ANGLES = [
	{ angle: 0 },
	{ angle: 45 },
	{ angle: 135 },
	{ angle: 180 },
	{ angle: 225 },
	{ angle: 315 }
];
const ADJECTIVES = ['Quiet', 'Amber', 'Curious', 'Gentle', 'Rapid', 'Velvet', 'Lucky', 'Misty', 'Brave', 'Sleepy', 'Silver', 'Merry', 'Wandering', 'Cosmic', 'Patient', 'Nimble'];
const NOUNS = ['Heron', 'Otter', 'Lantern', 'Comet', 'Fox', 'Teapot', 'Badger', 'Harbor', 'Moth', 'Kestrel', 'Pebble', 'Walrus', 'Maple', 'Narwhal', 'Lynx', 'Tram'];
/** Who this browser is in chat, in every session it joins. `generated` stands in until a name is set; `chosen`: the
 * visitor has been through the form once, so new sessions use this without asking again. */
type Identity = { name: string; hue: number; angle: number; generated: string; chosen: boolean };
const kept: Partial<Identity> = stored('cowatch-identity', {});
export const identity: Identity = $state({
	name: kept.name ?? '',
	hue: kept.hue ?? randomHue(),
	angle: kept.angle ?? pick(ANGLES).angle,
	generated: kept.generated ?? `${pick(ADJECTIVES)} ${pick(NOUNS)}`,
	chosen: kept.chosen ?? false
});
export const keepIdentity = () => { identity.chosen = true; store('cowatch-identity', identity); };
const look = () => ({ name: identity.name.trim() || identity.generated, hue: identity.hue, angle: identity.angle });

/** The session this tab is in. Starting or opening another one leaves it. */
export const cowatch: { session: Session | null } = $state({ session: null });

export class Session {
	room = $state<Room | null>(null);
	chat = $state<ChatMsg[]>([]);
	me = $state<PeerId | null>(null);
	/** The current film's transport: none (no film, or this peer is its source), connecting, connected, unreachable. */
	link = $state<'none' | 'connecting' | 'connected' | 'unreachable'>('none');
	connectionFailure = $state<Failure | null>(null);
	connectionReports = $state<Diagnostic[]>([]);
	relayConfigured = $state(false);
	error = $state('');
	notice = $state('');
	meta = $state<Meta | null>(null);
	src = $state<string | null>(null);
	/** The film this peer put on, while it has the file open. */
	local = $state<{ id: string; file: File; meta: Meta } | null>(null);
	/** The file the source put on, while it's back after a reload and hasn't opened it again. */
	keptFile = $state<{ id: string; name: string } | null>(null);
	needsGesture = $state(false);
	joining = $state(false);
	readonly url: string;

	private secret = secret();
	private swarm: Swarm | null = null;
	private stopStream: (() => void) | null = null;
	private offset = 0; // server clock minus ours
	private optimistic: { state: State; ts: number } | null = null; // our input, until the server has it
	private stops: (() => void)[] = [];
	private attaching: { swarm: Swarm } | null = null;
	private loading: Swarm | null = null;
	private rejectedParents = new Set<string>();
	private attemptedParents = new Set<string>();
	private inbox: SignalInbox | null = null;
	private retiredFilms = new Set<string>();
	private iceConfig: { until: number; value: Promise<RTCConfiguration> } | null = null;
	private video: HTMLVideoElement | null = null;
	private noticeTimer: ReturnType<typeof setTimeout> | undefined;
	private availabilityTimer: ReturnType<typeof setTimeout> | undefined;
	private restoring: { swarm: Swarm } | null = null;
	private chatStops: (() => void)[] | null = [];
	private chatCut = -Infinity;

	private constructor(private client: ConvexClient, readonly token: string) {
		this.url = `${location.origin}/watch?cowatch=${token}`;
	}

	/** Start a session; its starter is its first controller. */
	static async start(client: ConvexClient) {
		const token = secret();
		const s = new Session(client, token);
		await s.syncClock();
		await s.begin(await client.mutation(api.cowatch.create, { token, peerSecret: s.secret, ...look() }));
		return s;
	}

	/** Open a session's link. Someone who was in it before comes back as themselves; someone new, with a name
	 * already chosen on this browser, joins under it. Null when there's no name yet (`join` after asking). */
	static async open(client: ConvexClient, token: string) {
		const s = new Session(client, token);
		await s.syncClock();
		const tab = stored<Record<string, string>>('cowatch-tab', {}, () => sessionStorage)[token];
		// This tab's row first; any other this browser has that none of its tabs is using is taken back.
		const mine = minesIn(stored('cowatch-peers', {}), token).sort((a, b) => Number(b.peer === tab) - Number(a.peer === tab));
		for (const m of mine) {
			if (!(await client.mutation(api.cowatch.rejoin, { ...m, token, sameTab: m.peer === tab }))) continue;
			s.secret = m.secret;
			await s.begin(m.peer);
			return s;
		}
		if (!identity.chosen && !mine.length) return null;
		return Session.join(client, token);
	}

	static async join(client: ConvexClient, token: string) {
		const s = new Session(client, token);
		await s.syncClock();
		await s.begin(await client.mutation(api.cowatch.join, { token, peerSecret: s.secret, ...look() }));
		return s;
	}

	get mine() {
		return this.room?.peers.find((p) => p._id === this.me);
	}
	get canControl() {
		return !!this.mine?.control;
	}
	get film() {
		return this.room?.film ?? null;
	}
	get isSource() {
		return !!this.film && this.film.source === this.me;
	}
	/** No original file or complete cached seed is available. */
	get sourceAway() {
		const f = this.film;
		return !!f && !this.room!.peers.some((p) => p.film === f.id && !p.unreachable && (p._id === f.source || p.seed));
	}

	private auth() {
		return { peer: this.me!, secret: this.secret };
	}
	private getIce(): Promise<RTCConfiguration> {
		if (this.iceConfig && this.iceConfig.until > Date.now()) return this.iceConfig.value;
		const value = this.client.action(api.cowatch.iceServers, this.auth()).then((iceServers) => {
			this.relayConfigured = iceServers.some((s) => (typeof s.urls === 'string' ? [s.urls] : s.urls).some((u) => /^turns?:/.test(u)));
			return { iceServers };
		});
		this.iceConfig = { until: Date.now() + 300_000, value };
		value.catch(() => { if (this.iceConfig?.value === value) this.iceConfig = null; });
		return value;
	}
	private watch(swarm: Swarm): void {
		swarm.ondiagnostic = () => {
			if (this.swarm === swarm) this.connectionReports = [...swarm.diagnostics.values()];
		};
		swarm.onpiece = () => {
			if (this.swarm !== swarm || !swarm.readyState) return;
			if (!this.isSource && swarm.complete()) {
				this.link = 'connected';
				this.connectionFailure = null;
				this.loadFilm(swarm);
			}
			void this.attach();
			if (this.availabilityTimer) return;
			this.availabilityTimer = setTimeout(() => {
				this.availabilityTimer = undefined;
				void this.advertise(swarm);
			}, 1000);
		};
		void this.inbox?.drain();
	}

	private async advertise(swarm: Swarm): Promise<void> {
		if (this.swarm !== swarm) return;
		// In whole percent, as it's shown: anything finer would send the room to everyone every second of a download.
		const have = Math.floor(swarm.progress() * 100) / 100, seed = swarm.complete(), persistent = swarm.persistent;
		const mine = this.mine;
		if (mine?.film === swarm.film && mine.have === have && !!mine.seed === seed && !!mine.persistent === persistent && (!seed || !mine.unreachable)) return;
		try {
			// A recovered complete cache can join the film without attaching to anybody.
			if (seed && !swarm.parent && this.mine?.film !== swarm.film)
				await this.client.mutation(api.cowatch.setParent, { ...this.auth(), film: swarm.film });
			if (this.swarm !== swarm) return;
			await this.client.mutation(api.cowatch.have, { ...this.auth(), film: swarm.film, have, seed, persistent });
		} catch (e) {
			if (this.swarm === swarm) this.connectionFailure = failure('signalling', t('cowatch.failure.publishFilm'), e).failure;
		}
	}

	/** Rebuild presence after an in-place rejoin; the browser may still own live channels and a full cache. */
	private async restorePresence(swarm: Swarm): Promise<void> {
		if (this.swarm !== swarm || this.restoring?.swarm === swarm || (!swarm.complete() && !swarm.parent)) return;
		const attempt = this.restoring = { swarm };
		try {
			await this.client.mutation(api.cowatch.setParent, { ...this.auth(), film: swarm.film,
				parent: swarm.complete() ? undefined : swarm.parent?.remote as PeerId | undefined });
			if (this.swarm === swarm) await this.advertise(swarm);
		} catch (e) {
			if (this.swarm === swarm) this.connectionFailure = failure('signalling', t('cowatch.failure.restoreFilm'), e).failure;
		} finally { if (this.restoring === attempt) this.restoring = null; }
	}

	private async independent(swarm: Swarm): Promise<void> {
		if (this.swarm !== swarm || !swarm.complete()) return;
		this.link = 'connected';
		this.connectionFailure = null;
		this.loadFilm(swarm);
		await this.restorePresence(swarm);
	}

	private loadFilm(swarm: Swarm): void {
		if (this.meta || this.loading === swarm) return;
		this.loading = swarm;
		void this.load(swarm).catch((e: unknown) => {
			if (this.swarm !== swarm) return;
			this.connectionFailure = e instanceof ConnectionError ? e.failure : failure('transfer', t('cowatch.failure.loadMeta'), e).failure;
			this.link = 'unreachable';
		}).finally(() => { if (this.loading === swarm) this.loading = null; });
	}
	/** The server's clock, as this peer has it. */
	now() {
		return Date.now() + this.offset;
	}
	private playback(): State | null {
		return this.optimistic?.state ?? this.room;
	}

	private async syncClock(samples = 4) {
		let best = Infinity;
		for (let i = 0; i < samples; i++) {
			const t0 = performance.now(), d0 = Date.now();
			const server = await this.client.mutation(api.cowatch.clock, {});
			const rtt = performance.now() - t0;
			if (rtt < best) { best = rtt; this.offset = server - (d0 + rtt / 2); }
		}
	}

	private async begin(peer: PeerId) {
		this.me = peer;
		keepMine(this.token, { peer, secret: this.secret });
		store('cowatch-tab', { ...stored('cowatch-tab', {}, () => sessionStorage), [this.token]: peer }, () => sessionStorage);
		const auth = this.auth();

		this.stops.push(this.client.onUpdate(api.cowatch.room, { token: this.token }, (r) => {
			if (this.room?.film && this.room.film.id !== r?.film?.id) this.retiredFilms.add(this.room.film.id);
			this.room = r;
			if (!r) { this.error = t('cowatch.sessionGone'); return; }
			if (this.optimistic && r.ctrlTs >= this.optimistic.ts) this.optimistic = null;
			if (!r.peers.some((p) => p._id === this.me)) {
				// Marked gone (this tab was asleep): come back.
				this.client.mutation(api.cowatch.rejoin, { ...auth, token: this.token, sameTab: true }).catch(() => {});
				return;
			}
			if ((r.film?.id ?? null) !== (this.swarm?.film ?? null)) this.changeFilm();
			const swarm = this.swarm;
			if (swarm?.readyState && (this.mine?.film !== swarm.film ||
				(!swarm.complete() && this.mine?.parent !== swarm.parent?.remote))) void this.restorePresence(swarm);
			this.attach();
			this.reconcile();
		}));
		this.followChat(this.now());
		this.stops.push(() => { this.chatStops?.forEach((stop) => stop()); this.chatStops = null; });
		const inbox = this.inbox = new SignalInbox(async (from, sig) => {
			if (this.retiredFilms.has(sig.film)) return true;
			const swarm = this.swarm;
			if (!swarm || sig.film !== swarm.film) return false;
			try { await swarm.onSignal(from, sig); }
			catch (e) { this.connectionFailure = e instanceof ConnectionError ? e.failure : failure('signalling', t('cowatch.failure.signalProcess'), e).failure; }
			return true;
		}, (ids) => this.client.mutation(api.cowatch.ack, { ...auth, ids: ids as Id<'cowatchSignals'>[] }),
		() => { this.connectionFailure = failure('signalling', t('cowatch.failure.signalInvalid')).failure; });
		this.stops.push(this.client.onUpdate(api.cowatch.signals, auth, (list) => inbox.update(list)));
		this.stops.push(() => inbox.close());

		const beat = setInterval(() => this.client.mutation(api.cowatch.heartbeat, auth)
			.then(() => { if (this.swarm?.readyState) return this.advertise(this.swarm); }).catch(() => {}), 15_000);
		const clock = setInterval(() => this.syncClock(2).catch(() => {}), 600_000);
		const bye = () => navigator.sendBeacon(`${siteUrl}/cowatch/leave`, JSON.stringify(auth));
		addEventListener('pagehide', bye);
		this.stops.push(() => { clearInterval(beat); clearInterval(clock); removeEventListener('pagehide', bye); this.dropFilm(); });
	}

	/** Follow the chat split at server time `cut`, keeping what's shown until each part arrives. */
	private followChat(cut: number) {
		if (!this.chatStops || cut <= this.chatCut) return; // left, or split there already
		this.chatCut = cut;
		this.chatStops.forEach((stop) => stop());
		let before = this.chat.filter((m) => m.at <= cut), after = this.chat.filter((m) => m.at > cut);
		const show = () => (this.chat = [...before, ...after].slice(-CHAT_SHOWN));
		this.chatStops = [
			this.client.onUpdate(api.cowatch.chat, { token: this.token, upTo: cut }, (c) => { before = c; show(); }),
			this.client.onUpdate(api.cowatch.chat, { token: this.token, after: cut }, (c) => {
				after = c;
				show();
				if (c.length > CHAT_LIVE) queueMicrotask(() => this.followChat(c[c.length - CHAT_LIVE_KEPT - 1].at));
			})
		];
	}

	// ---- the film

	private dropFilm() {
		clearTimeout(this.availabilityTimer);
		this.availabilityTimer = undefined;
		this.rejectedParents.clear();
		this.attemptedParents.clear();
		const previous = this.swarm;
		this.swarm = null;
		if (previous) this.retiredFilms.add(previous.film);
		previous?.close(); // Detach first: old close callbacks must not mutate the new film’s presence.
		this.stopStream?.();
		this.stopStream = null;
		this.meta = null;
		this.src = null;
		this.link = 'none';
		this.connectionFailure = null;
		this.connectionReports = [];
	}

	/** The room's film changed (or its source opened it again): start getting it, or sending it. */
	private changeFilm() {
		this.dropFilm();
		const f = this.film;
		if (!f) return;
		this.retiredFilms.delete(f.id);
		const signal = (to: string, s: Signal) => this.client.mutation(api.cowatch.signal, { ...this.auth(), to: to as PeerId, data: JSON.stringify(s) });
		if (f.source === this.me) {
			if (this.local?.id !== f.id) { // after a reload: waits for `reopen`
				void this.recall(f.id).then((k) => { const name = f.name ?? k?.name; if (k && name && this.film?.id === f.id) this.keptFile = { id: f.id, name }; });
				return;
			}
			this.swarm = new Swarm(f.id, signal, { meta: new TextEncoder().encode(JSON.stringify(this.local.meta)), file: this.local.file }, () => this.getIce());
			this.watch(this.swarm);
			this.meta = this.local.meta;
			return;
		}
		this.local = null;
		const swarm = (this.swarm = new Swarm(f.id, signal, null, () => this.getIce(), { size: f.size, type: f.type }));
		this.watch(swarm);
		swarm.onparentlost = (problem) => {
			if (this.swarm !== swarm) return;
			if (swarm.complete()) {
				void this.independent(swarm);
				return;
			}
			if (problem?.stage === 'transfer') {
				this.connectionFailure = problem;
				this.link = 'unreachable';
				void this.client.mutation(api.cowatch.setUnreachable, { ...this.auth(), unreachable: true }).catch(() => {});
				return;
			}
			this.link = 'connecting';
			this.client.mutation(api.cowatch.setParent, { ...this.auth(), film: f.id }).catch(() => {});
			this.attach();
		};
		this.link = 'connecting';
	}

	/** Find a peer to get the film from (tree.ts). With nobody to ask (the source is away), wait for the next room update. */
	private async attach() {
		const r = this.room, swarm = this.swarm, f = this.film;
		if (!r || !f || !swarm || !swarm.readyState || swarm.complete() || this.isSource || this.attaching?.swarm === swarm || swarm.parent) return;
		for (const id of this.attemptedParents) if (!r.peers.some((p) => p._id === id)) this.attemptedParents.delete(id);
		const candidates = parentsFor(this.me!, r.peers, f.id, f.source, r.peers.length)
			.filter((id) => !this.rejectedParents.has(id) && (this.link !== 'unreachable' || !this.attemptedParents.has(id)));
		if (!candidates.length) return;
		for (const id of candidates) this.attemptedParents.add(id);
		const attempt = this.attaching = { swarm };
		this.link = 'connecting';
		try {
			const link = await swarm.attach(candidates);
			if (this.swarm !== swarm) return link?.close();
			if (swarm.complete()) { link?.close(); await this.independent(swarm); return; }
			if (link) {
				try {
					await this.client.mutation(api.cowatch.setParent, { ...this.auth(), film: f.id, parent: link.remote as PeerId });
				} catch (e) {
					if (this.swarm !== swarm) return link.close();
					if (swarm.complete()) { link.close(); await this.independent(swarm); return; }
					this.rejectedParents.add(link.remote);
					this.connectionFailure = failure('signalling', t('cowatch.failure.parentRejected'), e).failure;
					link.close();
					this.attaching = null;
					if (candidates.some((id) => !this.rejectedParents.has(id))) void this.attach();
					else this.link = 'unreachable';
					return;
				}
				if (this.swarm !== swarm) return link.close();
				this.link = 'connected';
				this.connectionFailure = null;
				// Metadata can wait for a replacement parent; it must not hold the attachment guard.
				this.attaching = null;
				this.loadFilm(swarm);
			} else {
				this.link = 'unreachable';
				this.connectionFailure = swarm.lastFailure;
				swarm.dropKids();
				await this.client.mutation(api.cowatch.setUnreachable, { ...this.auth(), unreachable: true });
			}
		} catch (e) {
			if (this.swarm !== swarm) return;
			if (swarm.complete()) { await this.independent(swarm); return; }
			this.connectionFailure = e instanceof ConnectionError ? e.failure : failure('transfer', t('cowatch.failure.loadFilm'), e).failure;
			this.link = 'unreachable';
		} finally {
			if (this.attaching === attempt) this.attaching = null;
		}
	}

	/** Try connecting again after being unreachable. */
	async retry() {
		this.rejectedParents.clear();
		this.attemptedParents.clear();
		this.swarm?.parent?.close();
		this.connectionFailure = null;
		this.connectionReports = [];
		this.swarm?.diagnostics.clear();
		this.link = 'connecting';
		try {
			await this.client.mutation(api.cowatch.setUnreachable, { ...this.auth(), unreachable: false });
			await this.attach();
		} catch (e) {
			this.connectionFailure = failure('signalling', t('cowatch.failure.retryJoin'), e).failure;
			this.link = 'unreachable';
		}
	}

	private async load(swarm: Swarm) {
		const parts = await Promise.all(Array.from({ length: swarm.count(META) }, (_, i) => swarm.piece(META, i)));
		const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
		parts.reduce((off, p) => (bytes.set(p, off), off + p.length), 0);
		let meta: Meta;
		try { meta = parseMeta(JSON.parse(new TextDecoder().decode(bytes))); }
		catch (e) { throw failure('transfer', e instanceof SyntaxError ? t('cowatch.failure.metaInvalid') : (e as Error).message, e); }
		const s = await streamUrl(swarm);
		if (this.swarm !== swarm) return s.stop();
		this.meta = meta;
		this.stopStream = s.stop;
		this.src = s.url;
	}

	/** A controller puts their own copy of a film on for everyone, from where their player is. */
	async putOn(file: File, fp: string, meta: Meta, at: { duration: number; paused: boolean; pos: number; rate: number }) {
		const id = secret();
		const plain = parseMeta(JSON.parse(JSON.stringify(meta)));
		this.local = { id, file, meta: plain };
		rememberFilm(id, JSON.stringify({ meta: plain, name: file.name, fp } satisfies Kept));
		const { duration, ...playback } = at;
		await this.client.mutation(api.cowatch.putOn, {
			...this.auth(),
			film: { id, title: meta.title, name: file.name, size: file.size, type: filmType(file.type), fp, duration },
			...playback
		});
	}

	private async recall(id: string): Promise<Kept | null> {
		try {
			const k = JSON.parse((await recallFilm(id)) ?? 'null');
			if (!k) return null;
			// Before 21 Oct 2026 it kept only the metadata.
			return 'meta' in k ? { meta: parseMeta(k.meta), name: k.name, fp: k.fp } : { meta: parseMeta(k) };
		} catch { return null; }
	}

	/** The film's source, back after a reload, opens the same file again. */
	async reopen(file: File, fp: string) {
		const f = this.film;
		if (!f || f.source !== this.me) return;
		const kept = await this.recall(f.id);
		if (!kept) throw new Error(t('cowatch.reopen.metadataGone'));
		if (fp !== (f.fp ?? kept.fp)) throw new Error(f.name ?? kept.name ? t('cowatch.reopen.notSameNamed', { name: (f.name ?? kept.name)! }) : t('cowatch.reopen.notSame'));
		this.local = { id: f.id, file, meta: kept.meta };
		this.keptFile = null;
		this.changeFilm();
	}

	say(text: string) {
		const v = this.video;
		return this.client.mutation(api.cowatch.say, { ...this.auth(), text, film: this.film?.id, t: v && v.readyState >= 1 ? v.currentTime : undefined });
	}
	grant(target: PeerId, control: boolean) {
		return this.client.mutation(api.cowatch.grant, { ...this.auth(), target, control }).catch((e) => this.flash(errorText(e)));
	}
	/** After the visitor changed their name or colour. */
	rename() {
		return this.client.mutation(api.cowatch.rename, { ...this.auth(), ...look() });
	}

	async leave() {
		for (const s of this.stops.splice(0)) s();
		if (cowatch.session === this) cowatch.session = null;
		if (this.me) await this.client.mutation(api.cowatch.leaveNow, this.auth()).catch(() => {});
	}

	private flash(text: string) {
		this.notice = text;
		clearTimeout(this.noticeTimer);
		this.noticeTimer = setTimeout(() => (this.notice = ''), 4000);
	}

	// ---- playback: the <video> follows the room (cowatchRules.ts); this peer's own inputs become the room's, if it
	// may control it

	private ours = { play: false, pause: false, seekTo: NaN, rate: NaN };
	private epoch = -1; // the room epoch this peer last joined in
	private mySeek = -1; // ctrlTs of this peer's last seek: it stays where it seeked rather than joining ahead
	private lead = JOIN_LEAD;
	private joinAt: number | null = null;
	private stopTimer: ReturnType<typeof setTimeout> | undefined;
	private sent: { lag: number; joining: boolean; at: number; readyAt?: number | null } = { lag: -1, joining: false, at: 0 };

	/** Make `video` follow the session. Returns the cleanup. */
	bind(video: HTMLVideoElement) {
		this.video = video;
		const v = video, o = this.ours;
		const on = (type: string, f: () => void) => { v.addEventListener(type, f); return () => v.removeEventListener(type, f); };
		const offs = [
			on('play', () => { if (o.play) o.play = false; else this.input('play'); }),
			on('pause', () => { if (o.pause) o.pause = false; else if (!v.ended) this.input('pause'); }),
			on('seeking', () => { if (Math.abs(v.currentTime - o.seekTo) < 0.01) o.seekTo = NaN; else this.input('seek'); }),
			on('ratechange', () => { if (v.playbackRate !== o.rate) this.input('rate'); })
		];
		this.startJoin();
		const tick = setInterval(() => this.reconcile(), 250);
		return () => { offs.forEach((f) => f()); clearInterval(tick); clearTimeout(this.stopTimer); if (this.video === v) this.video = null; };
	}

	/** Come in at the room's position: aim a little ahead, buffer there, start when the room gets there. Also the
	 * "Catch up" button, for a peer that fell behind. */
	startJoin() {
		this.joining = true;
		this.joinAt = null;
		if (this.isSource) this.lead = 0;
		this.reconcile();
	}

	/** A play, pause, seek or speed change made on this peer's player. */
	private input(kind: 'play' | 'pause' | 'seek' | 'rate') {
		const r = this.playback(), v = this.video;
		if (!r || !v || v.readyState < 1 || v.error || isMediaRecovering(v)) return;
		if (!this.canControl) {
			this.flash(t('cowatch.noControl'));
			return this.reconcile(true);
		}
		const ts = Math.max(this.now(), (this.room?.ctrlTs ?? 0) + 1);
		let next: { paused: boolean; pos: number; rate: number; seek: boolean };
		if (kind === 'play') {
			if (!r.paused) return this.reconcile(); // already playing: this peer waits ahead, or is joining
			next = { paused: false, pos: r.pos, rate: r.rate, seek: false };
		} else if (kind === 'pause') {
			if (r.paused) return this.reconcile(); // already paused: this peer is stopping at the pause point
			next = { paused: true, pos: v.currentTime, rate: r.rate, seek: false };
		} else if (kind === 'seek') {
			next = { paused: r.paused, pos: v.currentTime, rate: r.rate, seek: true };
			this.mySeek = ts;
			this.joining = false;
		} else {
			if (v.playbackRate === r.rate) return;
			next = { paused: r.paused, pos: r.paused ? r.pos : position(r, ts), rate: v.playbackRate, seek: false };
		}
		const at = !next.paused && r.paused ? ts + START_DELAY : ts;
		this.optimistic = { state: { paused: next.paused, pos: next.pos, rate: next.rate, at, ctrlTs: ts, epoch: r.epoch + (next.seek ? 1 : 0) }, ts };
		if (next.seek) this.epoch = r.epoch + 1;
		this.client.mutation(api.cowatch.control, { ...this.auth(), ts, ...next })
			.then((won) => { if (!won && this.optimistic?.ts === ts) this.optimistic = null; })
			.catch((e) => { if (this.optimistic?.ts === ts) this.optimistic = null; this.flash(errorText(e)); });
		this.reconcile();
	}

	private seekTo(t: number) {
		const v = this.video!;
		if (Math.abs(v.currentTime - t) < 0.01) return;
		this.ours.seekTo = t;
		v.currentTime = t;
	}
	private setPlaying(play: boolean) {
		const v = this.video!, o = this.ours;
		if (play && v.paused && !v.ended) {
			o.play = true;
			v.play().then(() => (this.needsGesture = false), (e: DOMException) => {
				o.play = false;
				if (e.name === 'NotAllowedError') this.needsGesture = true;
			});
		} else if (!play && !v.paused) {
			o.pause = true;
			v.pause();
		}
	}
	/** After the browser refused to autoplay: a click on "Start watching". */
	gesture() {
		this.needsGesture = false;
		this.reconcile();
	}
	/** Seconds buffered from `t` on. */
	private bufferedFrom(t: number) {
		const b = this.video!.buffered;
		for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.1 && b.end(i) >= t) return b.end(i) - t;
		return 0;
	}

	/** Bring the video in line with the room. `refused`: undo an input this peer may not make. */
	private reconcile(refused = false) {
		const v = this.video, r = this.playback();
		if (!v || !r || !this.film || v.readyState < 1 || v.error || isMediaRecovering(v)) return;
		const now = this.now(), dur = v.duration || Infinity;
		if (v.playbackRate !== r.rate) { this.ours.rate = r.rate; v.playbackRate = r.rate; }
		if (r.epoch !== this.epoch) {
			this.epoch = r.epoch;
			if (r.ctrlTs !== this.mySeek) return this.startJoin();
		}
		if (refused && !this.joining && Math.abs(v.currentTime - position(r, now)) > 0.5) return this.startJoin();
		if (this.joining) {
			if (this.joinAt === null || (r.paused && Math.abs(this.joinAt - r.pos) > 0.05)) {
				this.joinAt = joinTarget(r, now, this.lead, dur);
				this.seekTo(this.joinAt);
			}
			const ready = this.bufferedFrom(this.joinAt) >= Math.min(JOIN_BUFFER, dur - this.joinAt - 0.1);
			const roomAt = position(r, now);
			if (!ready && !r.paused && roomAt > this.joinAt) {
				// Missed it: aim further ahead.
				this.lead = Math.min(30, Math.max(JOIN_LEAD, this.lead * 2));
				this.joinAt = null;
			}
			if (ready && (r.paused || roomAt >= this.joinAt! - 0.05)) {
				this.joining = false;
				if (!r.paused) this.seekTo(Math.min(roomAt, dur));
			} else {
				this.setPlaying(false);
				return this.report();
			}
		}
		const f = follow(r, now, v.currentTime);
		this.setPlaying(f.play);
		clearTimeout(this.stopTimer);
		if (f.stopAt !== undefined) {
			// Stop at the pause point exactly, not at the next tick.
			const stopAt = f.stopAt;
			this.stopTimer = setTimeout(() => {
				const s = this.playback();
				if (this.video === v && !v.error && !isMediaRecovering(v) && s?.paused && s.pos === stopAt) { this.setPlaying(false); this.seekTo(stopAt); }
			}, Math.max(0, ((stopAt - v.currentTime) / r.rate) * 1000));
		}
		this.report();
	}

	/** Tell the room how far behind it this peer is, and, if it couldn't yet play to the end without running out, when
	 * it could. */
	private report() {
		const r = this.playback(), v = this.video;
		if (!r || !v || !this.me) return;
		const dur = v.duration || Infinity;
		const behind = this.joining ? 0 : Math.round(lag(r, this.now(), v.currentTime, dur) * 2) / 2;
		const w = this.swarm?.wait(v.currentTime, dur, r.rate) ?? 0;
		const wait = w === Infinity ? null : w ? Math.ceil(w) : undefined; // null: never, without disk
		const s = this.sent, t = performance.now();
		const readyAt = typeof wait === 'number' ? t + wait * 1000 : wait;
		// A new estimate goes out when it moves by more than a fifth of the wait, so not every second.
		const moved = typeof readyAt === 'number' && typeof s.readyAt === 'number' ? Math.abs(readyAt - s.readyAt) > Math.max(5000, wait! * 200) : readyAt !== s.readyAt;
		if (s.joining === this.joining && !moved && Math.abs(s.lag - behind) < 0.5) return;
		if (s.joining === this.joining && t - s.at < 1000) return;
		this.sent = { lag: behind, joining: this.joining, at: t, readyAt };
		this.client.mutation(api.cowatch.status, { ...this.auth(), lag: behind, joining: this.joining, wait }).catch(() => {});
	}
}
