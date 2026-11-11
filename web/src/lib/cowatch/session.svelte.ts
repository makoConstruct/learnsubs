import type { ConvexClient } from 'convex/browser';
import { ConvexError } from 'convex/values';
import { PUBLIC_CONVEX_URL } from '$app/env/public';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { cleanAngle, cleanHue, cleanName, filmType, follow, JOIN_BUFFER, KEY_TAKEN, lag, MAX_FILM, position, START_DELAY } from '../../../convex/cowatchRules';
import { isMediaRecovering } from '../render/media-recovery';
import { recallFilm, rememberFilm } from '../saveas';
import { parseMeta, type Meta } from './meta';
import { indexedMeta } from './film-index';
import { META } from './swarm';
import { Stall } from './stall';
import { tapSetting } from './tap-setting';
import type { Tap, TapSource } from './tap';
import { streamUrl } from './stream';
import { Aim } from './aim';
import { openSignal, sealSignal, SignalInbox } from './signals';
import { Link } from './transport';
import { ConnectionError, failure, probe, within, type Diagnostic, type Failure, type FailureCode, type Mapping, type Reach, type Signal } from './webrtc';
import type { Telemetry } from './telemetry';
import { STUN_SERVERS, type IceServer } from '../../../convex/cowatchIce';
import type { Host, LinkState, Network } from './network';
import { MeshNetwork } from './mesh-network.svelte';
import { t } from '../i18n/index.svelte';
import { Fault } from '../fault';
import type { How } from './dialler';
import { errorText } from '../errors';
import { userError } from '../../../convex/errors';
import { bringerKey } from './bringers';
import { account } from '../auth.svelte';
import { actAs, localIdentity } from '../local-identity';
import { ANGLES, generatedLook, keepLook, keptLook, randomHue, type KeptLook, type Look } from './look';
import { ROOM_CHANNEL, RoomLinks, type RoomLinksHost } from './room/links';
import { CHAT_GAP, RoomState, STATEMENT_GAP, type ChatMsg, type RoomView } from './room/state';
import { holdTab, keyFree, KEEP_ROWS, KEEP_SESSIONS, keysFor, loadState, nextSeq, saveState, stashState, takeStash } from './room/store';
import { filmRef, Packer, roomHash, sign, verify, type Body, type Key, type Rec } from './room/wire';

/** The room as its state has it: who's here, the film, its playback, and who may control it. */
export type Room = RoomView;
export type PeerRow = Room['peers'][number];
export type Film = NonNullable<Room['film']>;
export { parseMeta, type Meta, type ChatMsg };
/** What the source keeps of a film it put on (saveas.ts rememberFilm), to send it again after a reload: its learnsub,
 * and the file's name, which stays in this browser. The room has its fingerprint. */
type Kept = { meta: Meta; name: string };
type Row = Id<'cowatchPeers'>; // only for `auth()`: to the room, a peer is its key
/** What `create`, `join` and `rejoin` give: when this page joined, to Convex (its leave beacon says so), whether Convex
 * vouches for this peer as a controller, whether its account lets everyone control playback (`create`), whether it's
 * the room's starter, and whether it brings a relay (`rejoin`). */
type Joined = { peer: Row; joined: number; root: Key; door: Key[]; control: boolean; everyone?: boolean; starter: boolean; relay?: boolean };

const secret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_');
const SAVE_MS = 5000, SAVE_SOON_MS = 300; // and this soon after the film, playback or who has control changes
const ATTEST_MS = 10_000;
const TAB_WAIT_MS = 2000; // for the lock on this tab's key, which the page before a reload may not have let go of yet
const HELD_SIGNAL_MS = 15_000; // a dial is over by then (DIAL_MS)
const HELD_SIGNALS = 64;
const ROOM_REPORTS = 12; // the room links' diagnostics kept, for the can't-connect screen of a peer that made none
const TITLE = 200, FP = 200; // as signed records hold them (room/wire.ts)
const CATCH_UP = 3; // s: a peer this far behind a playing room comes in again at its position
const clip = (s: string, most: number) => s.slice(0, most).toWellFormed();
/** A browser without Ed25519 keys (before Chrome 137, Safari 17, Firefox 129) can't watch together: the site's general
 * error, not the browser's own words. */
const unsupported = (e: unknown): never => { throw e instanceof DOMException && e.name === 'NotSupportedError' ? userError('common.retry') : e; };
const ms = (seconds: number) => Math.round(seconds * 1000) / 1000;
const siteUrl = PUBLIC_CONVEX_URL.replace(/\.convex\.cloud\/?$/, '.convex.site').replace(/:3210\/?$/, ':3211');

// Kept in this browser: who this browser is in each session it joined (how it looks: look.ts keptLook).
function stored<T>(key: string, fallback: T, where: () => Storage = () => localStorage): T {
	try { return JSON.parse(where().getItem(key) ?? '') ?? fallback; } catch { return fallback; }
}
function store(key: string, value: unknown, where: () => Storage = () => localStorage) {
	try { where().setItem(key, JSON.stringify(value)); } catch { /* private window */ }
}
/** The key each session last had in this tab. */
const tabKeys = () => stored<Record<string, Key>>('cowatch-tab-key', {}, () => sessionStorage);
/** Who this browser has been in a session: a row per tab that was in it at once, the latest first. Kept for the
 * last KEEP_SESSIONS sessions. */
type Mine = { peer: Row; secret: string; key?: Key };
const minesIn = (all: Record<string, Mine | Mine[]>, token: string): Mine[] => { const m = all[token]; return Array.isArray(m) ? m : m ? [m] : []; };
function keepMine(token: string, mine: Mine) {
	const all = stored<Record<string, Mine | Mine[]>>('cowatch-peers', {});
	const rows = [mine, ...minesIn(all, token).filter((m) => m.peer !== mine.peer)].slice(0, KEEP_ROWS);
	delete all[token];
	const kept = Object.entries(all).slice(-(KEEP_SESSIONS - 1));
	store('cowatch-peers', Object.fromEntries([...kept, [token, rows]]));
}
export { ANGLES, randomHue };
/** Who this browser is in chat, in every session it joins. Signed in to an account: how the account looks
 * (convex/people.ts profile); else how its local identity looks, kept in this browser (look.ts keptLook). Where that
 * isn't set, how it looks made up from the identity (look.ts generatedLook). `generated` is the made-up
 * name, which stands in until one is set; `chosen`: the visitor has been through the form on this browser, or the
 * account has something set, so new sessions use this without asking again. */
type Identity = Look & { generated: string; chosen: boolean };
let made = generatedLook(String(Math.random())); // until loadIdentity
const fromKept = (k: KeptLook) => ({ name: k.name ?? '', hue: k.hue ?? made.hue, angle: k.angle ?? made.angle, generated: k.generated ?? made.name, chosen: k.chosen ?? false });
export const identity: Identity = $state(fromKept(keptLook()));
/** Fills in `identity` for the account this browser is signed in to, or its local identity. */
export async function loadIdentity(client: ConvexClient) {
	const kept = keptLook();
	const profile = account.signedIn ? await client.query(api.people.profile, {}).catch(() => null) : null;
	if (profile) {
		made = generatedLook(profile.seed);
		const set = [profile.name, profile.hue, profile.angle].some((f) => f !== undefined);
		Object.assign(identity, { name: profile.name ?? '', hue: profile.hue ?? made.hue, angle: profile.angle ?? made.angle, generated: made.name,
			chosen: identity.chosen || !!kept.chosen || set });
		return;
	}
	made = generatedLook((await localIdentity())?.key ?? String(Math.random()));
	Object.assign(identity, { ...fromKept(kept), chosen: identity.chosen || !!kept.chosen });
}
/** Keeps what the visitor chose in the form: on the account they're signed in to, else in this browser. A field left
 * as it was made up is kept unset, so it's made up again. */
export async function keepIdentity(client: ConvexClient) {
	identity.chosen = true;
	const { name, hue, angle, generated } = identity;
	const look = { name: name.trim() || undefined, hue: hue === made.hue ? undefined : hue, angle: angle === made.angle ? undefined : angle };
	if (!account.signedIn) return keepLook({ ...look, ...(generated !== made.name && { generated }), chosen: true });
	keepLook({ ...keptLook(), chosen: true });
	await client.mutation(api.people.setProfile, { name: look.name ?? null, hue: look.hue ?? null, angle: look.angle ?? null })
		.catch(() => { /* kept for this page */ });
}
const look = () => ({ name: identity.name.trim() || identity.generated, hue: identity.hue, angle: identity.angle });
/** As it's signed: as the room shows it. */
const lookRecord = () => {
	const { name, hue, angle } = look();
	return { kind: 'look' as const, name: cleanName(name), hue: cleanHue(hue), angle: cleanAngle(angle) };
};

/** The session this tab is in. Starting or opening another one leaves it. */
export const cowatch: { session: Session | null } = $state({ session: null });

export class Session {
	room = $state<Room | null>(null);
	chat = $state.raw<ChatMsg[]>([]);
	me = $state<Key | null>(null);
	/** The current film's transport: none (no film, or this peer is its source), connecting, connected, unreachable. */
	link = $state<LinkState>('none');
	connectionFailure = $state<Failure | null>(null);
	connectionReports = $state<Diagnostic[]>([]);
	/** This peer's NAT mapping, probed against STUN when it joined (webrtc.ts probeMapping). */
	mapping = $state<Mapping>('unknown');
	/** The address families this peer reaches the internet in, from the same probe. */
	reach = $state<Reach | undefined>(undefined);
	/** How many relays the last config that asked for them carried. */
	relayCount = $state(0);
	error = $state('');
	notice = $state('');
	meta = $state<Meta | null>(null);
	src = $state<string | null>(null);
	/** The film this peer put on, while it has the file open. */
	local = $state<{ id: string; file: File; meta: Meta } | null>(null);
	needsGesture = $state(false);
	joining = $state(false);
	/** Not $state: what they hold goes to IndexedDB, which can't clone a proxy. */
	links: RoomLinks | null = null;
	state: RoomState | null = null;
	readonly url: string;

	private secret = secret();
	private row: Row | null = null;
	private key = ''; // this tab's key for the session, once `claim` has it; `me` once the session has it too
	private signer: CryptoKey | null = null;
	private roomId = new Uint8Array(); // the room's hash, in what's signed
	/** The current film's network (network.ts). */
	private net = $state.raw<Network | null>(null);
	/** What this peer's status says of it, but for its relay and its neighbours (links.ts). */
	private own: { lag: number; joining: boolean; wait?: number | null; unreachable: boolean; film?: string } = { lag: 0, joining: false, unreachable: false };
	/** It brings its account's relay, as `bring` (or `rejoin`) last said. */
	private bringing = $state(false);
	private ruled = false; // it had control when the room last changed
	private starter = false; // the room's starter, as Convex knows people: what it gives control to is kept for their later sessions
	private roomReports = new Map<string, Diagnostic>(); // the room links', the latest last
	private stating: Promise<void> = Promise.resolve(); // this peer's grants, one at a time
	private controlSaid = ''; // the film, playback and who has control, as when it last saved soon
	private played = ''; // the film and playback last told to the tap
	private saveSoon = () => {};
	private showing = false; // `show` is due, once the records that came at once are in
	private checking = false; // shutOut is asking whether the room is there
	private over = false;
	/** The film this peer is putting on, until the room shows it and it becomes `local`. */
	private next: { id: string; file: File; meta: Meta } | null = null;
	private stopStream: (() => void) | null = null;
	private streamState: (() => unknown) | null = null;
	private tap: Tap | null = null; // this tab's debugging tap, if someone turned it on here
	private mediaEvents: [string, number][] = []; // the video's last events about its data, for the log of a stuck video
	private offset = 0; // server clock minus ours
	private stops: (() => void)[] = [];
	private loading: Network | null = null;
	private inbox: SignalInbox | null = null;
	private heldSignals: { from: Key; s: Signal; seq: number; at: number }[] = []; // a film's, over room links, ahead of its swarm
	private statusSaid = '';
	private retiredFilms = new Set<string>();
	private probe: Promise<Mapping> | null = null;
	private relayList: { until: number; value: Promise<IceServer[]> } | null = null;
	private bringers = ''; // bringerKey of the room last seen: the relay list is read again when it changes
	private video: HTMLVideoElement | null = null;
	private noticeTimer: ReturnType<typeof setTimeout> | undefined;
	private said = -Infinity; // when this tab's last chat message went

	private constructor(private client: ConvexClient, readonly token: string) {
		this.url = `${location.origin}/watch?cowatch=${token}`;
	}

	/** Start a session; its starter is its first controller. */
	static async start(client: ConvexClient) {
		const token = secret();
		const s = new Session(client, token);
		try {
			await s.syncClock();
			await s.claim();
			await s.begin(await client.mutation(api.cowatch.create, { token, key: s.key, peerSecret: s.secret, as: await s.as() }), true);
			return s;
		} catch (e) { s.stop(); throw e; }
	}

	/** Open a session's link. Someone who was in it before comes back as themselves; someone new, with a name
	 * already chosen on this browser, joins under it. Null when there's no name yet (`join` after asking). */
	static async open(client: ConvexClient, token: string) {
		const s = new Session(client, token);
		await loadIdentity(client);
		try {
			const before = tabKeys()[token]; // this tab's key before a reload: another, where keys last only the page
			const mine = minesIn(stored('cowatch-peers', {}), token);
			if (!identity.chosen && !mine.length) { s.stop(); return null; } // `join` reads the clock
			await s.syncClock();
			await s.claim();
			// This key's row first, then this tab's before; any other this browser has that none of its tabs is using is
			// taken back. A tab holds its key's lock however long it's been quiet; the page before a reload, a moment longer.
			const rank = (m: Mine) => (m.key === s.key ? 2 : m.key === before ? 1 : 0);
			mine.sort((a, b) => rank(b) - rank(a));
			for (const { peer, secret, key } of mine) {
				if (key && key !== s.key && !(await keyFree(token, key, key === before ? TAB_WAIT_MS : 0))) continue;
				const joined = await client.mutation(api.cowatch.rejoin, { peer, secret, key: s.key, token, as: await s.as() });
				if (!joined) continue;
				s.secret = secret;
				await s.begin(joined);
				return s;
			}
			await s.enter();
			return s;
		} catch (e) { s.stop(); throw e; }
	}

	static async join(client: ConvexClient, token: string) {
		const s = new Session(client, token);
		try {
			await s.syncClock();
			await s.claim();
			await s.enter();
			return s;
		} catch (e) { s.stop(); throw e; }
	}

	/** Takes this tab's key for the session and holds it until the session ends: the one its name in this tab's storage
	 * gives, unless `again` or another tab holds that, when it goes under a new name. Reloaded, the page before may hold
	 * that a moment longer: it's waited for, up to TAB_WAIT_MS. */
	private async claim(again = false) {
		const tabs = () => stored<Record<string, string>>('cowatch-tab', {}, () => sessionStorage), named = !again && tabs()[this.token];
		for (let tab = named || secret(); ; tab = secret()) {
			const { key, pair } = await keysFor(this.token, tab).catch(unsupported), held = await holdTab(this.token, key, tab === named ? TAB_WAIT_MS : 0);
			if (!held) continue;
			this.stops.push(held);
			this.key = key;
			this.signer = pair.privateKey;
			store('cowatch-tab', { ...tabs(), [this.token]: tab }, () => sessionStorage);
			store('cowatch-tab-key', { ...tabKeys(), [this.token]: key }, () => sessionStorage);
			return;
		}
	}
	/** Joins as someone new. A key already in the session has a row whose secret this browser lost (they're kept
	 * apart): the lock on it stays held, so another key comes next. */
	private async enter() {
		for (;;) {
			try { return await this.begin(await this.client.mutation(api.cowatch.join, { token: this.token, key: this.key, peerSecret: this.secret, as: await this.as() })); }
			catch (e) {
				if (!(e instanceof ConvexError) || e.data !== KEY_TAKEN) throw e;
				await this.claim(true);
			}
		}
	}
	private stop() {
		this.over = true;
		for (const s of this.stops.splice(0)) s();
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
	/** The current film's links as this browser measures them (Telemetry.svelte); `measure`: measure their paths again. */
	telemetry(measure = false): Telemetry | null { return this.net?.swarm.telemetry(measure) ?? null; }
	/** The seconds of film each peer should hold from where it plays: JOIN_BUFFER, or what is left of the film from where
	 * the room is. */
	get bufferGoal() {
		const r = this.playback(), duration = this.film?.duration || Infinity;
		return r ? Math.min(JOIN_BUFFER, duration - position(r, this.now()) - 0.1) : JOIN_BUFFER;
	}
	/** Some controller here brings a relay (`cowatch.relays` hands those out), as their statuses say. */
	get relayBrought() {
		return !!this.room?.peers.some((p) => p.control && p.relay);
	}
	/** This peer brings its account's relay. */
	get brings() {
		return this.bringing;
	}
	/** Nobody here has the whole film for others to get it from. With no network, this peer is its source, back
	 * after a reload without the file: this peer hasn't heard. */
	get sourceAway() {
		if (!this.film) return false;
		return this.net?.sourceAway ?? true;
	}
	/** How much of the current film peer `p` has, from 0 to 1, if this peer knows; and whether others can get all of
	 * it there. */
	progress(p: PeerRow): number | undefined {
		return this.net?.progress(p);
	}
	ahead(p: PeerRow): number | undefined {
		return this.net?.ahead(p);
	}
	seed(p: PeerRow): boolean {
		return !!this.net?.seed(p);
	}

	private auth() {
		return { peer: this.row!, secret: this.secret };
	}
	/** The relays controllers here bring, kept 30 s or until who brings one changes; none if they can't be had. */
	private relays(): Promise<IceServer[]> {
		if (this.relayList && this.relayList.until > Date.now()) return this.relayList.value;
		const value: Promise<IceServer[]> = this.client.query(api.cowatch.relays, this.auth()).catch(() => {
			if (this.relayList?.value === value) this.relayList = null;
			return [];
		});
		this.relayList = { until: Date.now() + 30_000, value };
		return value;
	}
	/** What the debugging tap reads (tap.ts). Never the session's token, secret or link, or the chat. */
	private tapSource(): TapSource {
		const sample = (measure: boolean) => {
			const v = this.video, r = this.playback();
			return { link: this.link, joining: this.joining, mapping: this.mapping, relays: this.relayCount, failure: this.connectionFailure, telemetry: this.telemetry(measure),
				video: v && { at: v.currentTime, paused: v.paused, seeking: v.seeking, readyState: v.readyState, networkState: v.networkState, rate: v.playbackRate, buffered: this.bufferedFrom(v.currentTime),
					selectedAudio: v.currentSrc.startsWith('blob:'), error: v.error?.message, visible: document.visibilityState === 'visible' },
				room: r && { film: r.film?.id ?? null, paused: r.paused, pos: r.pos, rate: r.rate, epoch: r.epoch, ctrlTs: r.ctrlTs, at: position(r, this.now()) } };
		};
		return {
			hello: () => {
				const f = this.film;
				return { me: this.me, isSource: this.isSource, browser: navigator.userAgent, film: f && { id: f.id, title: f.title, size: f.size, type: f.type, fp: f.fp, duration: f.duration } };
			},
			sample,
			snapshot: () => {
				const v = this.video;
				return { ...sample(true), connections: this.net?.swarm.diagnostics ? [...this.net.swarm.diagnostics.values()] : [], stream: this.streamState?.(), piece: v && this.net?.swarm.pieceAt(v.currentTime),
					events: this.mediaEvents.map(([type, at]) => [type, Math.round(performance.now() - at)]),
					peers: this.room?.peers.map(({ _id, control, film, unreachable, joining, lag }) => ({ _id, control, film, unreachable, joining, lag })) };
			}
		};
	}
	/** A stuck video or frozen picture, in the console and to the tap. */
	private stuck(message: string, data: Record<string, unknown>) {
		console.warn(`cowatch: ${message}`, JSON.stringify(data));
		this.tap?.emit('stall', { message, ...data });
	}

	/** A link's ICE servers: STUN, and the relays too when it asks or this peer's mapping varies (a symmetric NAT). */
	private async getIce(relay: boolean): Promise<RTCConfiguration> {
		if (!relay && (await this.probe) !== 'varies') return { iceServers: STUN_SERVERS };
		const relays = await this.relays();
		this.relayCount = relays.length;
		return { iceServers: [...STUN_SERVERS, ...relays] };
	}
	/** The session as the current film's network sees it. */
	private host(): Host {
		const s = this;
		return {
			get room() { return s.room; },
			get film() { return s.film; },
			get me() { return s.me; },
			get mine() { return s.mine; },
			get isSource() { return s.isSource; },
			get mapping() { return s.mapping; },
			get reach() { return s.reach; },
			get link() { return s.link; },
			set link(link) { s.link = link; },
			get connectionFailure() { return s.connectionFailure; },
			set connectionFailure(f) { s.connectionFailure = f; },
			describe: (change) => this.describe(change),
			connected: () => {
				this.link = 'connected';
				this.connectionFailure = null;
				this.loadFilm();
			}
		};
	}

	private loadFilm(): void {
		const net = this.net;
		if (!net || this.meta || this.loading === net) return;
		this.loading = net;
		void this.load(net).catch((e: unknown) => {
			if (this.net !== net) return;
			this.connectionFailure = e instanceof ConnectionError ? e.failure : failure('transfer', 'loadMeta', e).failure;
			this.link = 'unreachable';
		}).finally(() => { if (this.loading === net) this.loading = null; });
	}
	/** The server's clock, as this peer has it. */
	now() {
		return Date.now() + this.offset;
	}
	/** Who this is, for a call that records it (convex/people.ts): signed in to an account, the call knows; else this
	 * browser's local identity, which signing for it uses. */
	private as() {
		return account.signedIn ? Promise.resolve(undefined) : actAs(this.token, this.now());
	}
	private playback(): Room | null {
		return this.room;
	}

	/** The lower round trip's of two samples. */
	private async syncClock(samples = 2) {
		let best = Infinity;
		for (let i = 0; i < samples; i++) {
			const t0 = performance.now(), d0 = Date.now();
			const server = await this.client.mutation(api.cowatch.clock, {});
			const rtt = performance.now() - t0;
			if (rtt < best) { best = rtt; this.offset = server - (d0 + rtt / 2); }
		}
	}

	/** `created`: this peer started the room just now. */
	private async begin(joined: Joined, created = false) {
		const { peer } = joined;
		this.row = peer;
		this.me = this.key;
		this.starter = joined.starter;
		this.bringing = !!joined.relay;
		keepMine(this.token, { peer, secret: this.secret, key: this.key });
		const auth = this.auth();
		const tap = tapSetting();
		if (tap) void import('./tap').then(({ Tap }) => {
			if (this.row !== peer) return;
			const opened = this.tap = new Tap(tap, this.tapSource());
			this.stops.push(() => { opened.close(); if (this.tap === opened) this.tap = null; });
		}).catch((e: unknown) => console.warn('cowatch: tap not loaded', e));
		// STUN only: a relay here would open an allocation on someone's account.
		this.probe = probe({ iceServers: STUN_SERVERS }).then((p) => { this.reach = p.reach; return (this.mapping = p.mapping); });

		const links = await this.joinRoom(joined);
		const inbox = this.inbox = new SignalInbox({ room: this.roomId, me: this.key, now: () => this.now() }, (from, sig, seq) => this.toSwarm(from, sig, seq, true), (from, r) => links.onConvexSignal(from, r),
		() => { this.connectionFailure = failure('signalling', 'signalInvalid').failure; });
		// Null once Convex no longer has this tab in the room.
		this.stops.push(this.client.onUpdate(api.cowatch.signals, { ...auth, key: this.key }, (list) => (list ? inbox.update(list) : void this.shutOut())));
		this.stops.push(() => inbox.close());
		void links.bootstrap(joined.door).then((linked) => { if (!linked && joined.door.length) this.unreached(); });

		const bye = () => navigator.sendBeacon(`${siteUrl}/cowatch/leave`, JSON.stringify({ ...auth, joined: joined.joined }));
		addEventListener('pagehide', bye);
		this.stops.push(() => { removeEventListener('pagehide', bye); this.dropFilm(); });
		await this.vouch(joined, created);
		this.show();
	}

	/** Convex vouches for this peer as a controller: its grant, signed with the deployment's key, goes into the room's
	 * state ahead of anything it allows. A starter whose account lets everyone control playback then says so. */
	private async vouch({ control, everyone }: Joined, created: boolean) {
		if (!control) return;
		const attest = () => within(this.as().then((as) => this.client.action(api.cowatch.attest, { ...this.auth(), token: this.token, as })), ATTEST_MS,
			() => failure('setup', 'attestTimeout'));
		let packed: string | null;
		try { packed = await attest().catch(attest); }
		catch (e) { return this.flash(errorText(e)); }
		const r = packed ? new Packer().unpack(Uint8Array.from(atob(packed), (c) => c.charCodeAt(0)).buffer) : null;
		if (!r || !('body' in r) || !(await verify(this.roomId, r)) || this.over) return;
		this.links!.restore([r]);
		if (created && everyone) await this.statement({ kind: 'grant', subject: null, on: true });
	}

	/** When this peer's next statement or command is stamped, in whole ms: now, after the room's latest command, and no
	 * earlier than the grant that lets it make it, or the room holds it a while, then drops it (state.ts). */
	private stamp() {
		const s = this.state!;
		return s.controlFrom(this.key, Math.max(Math.round(this.now()), s.view().ctrlTs + 1));
	}

	/** A grant of this peer's, once the last went: a second after its last that counted, or it wouldn't count (state.ts). */
	private statement(body: Extract<Body, { kind: 'grant' }>) {
		const turn = this.stating.then(async () => {
			const after = (this.state!.lastStatement(this.key) ?? -Infinity) + STATEMENT_GAP;
			if (after > this.now()) await new Promise((resolve) => setTimeout(resolve, after - this.now()));
			await this.links!.publish(body, Math.max(this.stamp(), after));
		});
		this.stating = turn.catch(() => {});
		return turn;
	}

	/** No room link could be made to anyone the door list named: the can't-connect screen, with the room links'
	 * diagnostics, until one is (`show`). Without a room link this peer knows of no film. */
	private unreached() {
		if (this.over || this.net || this.links?.neighbours.size) return;
		const reports = [...this.roomReports.values()];
		this.connectionReports = reports;
		this.connectionFailure = reports.findLast((d) => d.failure)?.failure ?? failure('setup', 'noPeer').failure;
		this.link = 'unreachable';
	}
	private roomDiagnostic(d: Diagnostic) {
		this.roomReports.delete(d.link);
		this.roomReports.set(d.link, d);
		if (this.roomReports.size > ROOM_REPORTS) this.roomReports.delete(this.roomReports.keys().next().value!);
	}

	/** The room's neighbours and state, kept in this browser. Getting back what's saved doesn't hold up the join, and
	 * nothing is saved before it has: a slow read mustn't overwrite history. */
	private async joinRoom({ root }: Joined) {
		const { token, key: me } = this, now = () => this.now();
		const room = this.roomId = await roomHash(token), state = this.state = new RoomState({ root, me, now });
		const links = this.links = new RoomLinks({
			me, room, state, signer: this.signer!, now, next: nextSeq,
			// A room link's failure shows only when none could be made (`unreached`): a film has its own.
			make: async (remote, id, role, send, relay) => new Link(remote, id, new RTCPeerConnection(await within(this.getIce(relay), 10_000, () => failure('setup', 'iceConfigTimeout'))), role, send, (d) => this.roomDiagnostic(d), relay, ROOM_CHANNEL),
			convexSignal: (to, r) => this.convexSignal(to, r),
			carry: (to, r) => !!this.net?.swarm.carry(to, sealSignal(r)),
			door: () => this.client.mutation(api.cowatch.door, this.auth()),
			changed: () => this.stateChanged(),
			filmSignal: (from, s, seq) => this.filmSignal(from, s, seq),
			status: () => this.status()
		});
		this.statusChanged();
		void links.publish(lookRecord()).catch(() => {});
		let loaded = false;
		const stashed = takeStash(token);
		void loadState(token).then(async (saved) => {
			const records = [...saved ?? [], ...stashed];
			// Not this peer's status: it may be its goodbye, and says who its neighbours were.
			const mine = (r: Rec) => r.author === me && r.body.kind === 'status';
			const good = await Promise.all(records.map(async (r) => !mine(r) && (await verify(room, r)) ? r : null));
			links.restore(good.filter((r) => r !== null));
			loaded = saved !== null;
		});
		// Not to IndexedDB on pagehide: a transaction begun then doesn't finish. A reload has the stash; a page closed, a neighbour.
		const save = () => { if (loaded) void saveState(token, state.records()); };
		const saving = setInterval(save, SAVE_MS);
		// A film link mends the room: each second, the film's neighbours the room knows no way to (links.ts mendOver).
		const mending = setInterval(() => { if (this.net) links.mendOver([...this.net.swarm.neighbours.keys()]); }, 1000);
		let soon: ReturnType<typeof setTimeout> | undefined;
		this.saveSoon = () => { clearTimeout(soon); soon = setTimeout(save, SAVE_SOON_MS); };
		const going = (e: PageTransitionEvent) => {
			if (e.persisted) return;
			stashState(token, state.records());
			links.close();
		};
		addEventListener('pagehide', going);
		this.stops.push(() => { clearInterval(saving); clearInterval(mending); clearTimeout(soon); removeEventListener('pagehide', going); links.close(); });
		return links;
	}
	/** The chat only when what it shows differs: each new list lays the log out again, and most changes aren't chat. The
	 * room once, however many records came at once. */
	private stateChanged() {
		const chat = this.state!.chat(), was = this.chat;
		if (chat.length !== was.length || chat.some((m, i) => m._id !== was[i]._id)) this.chat = chat;
		if (this.showing) return;
		this.showing = true;
		queueMicrotask(() => { this.showing = false; this.show(); });
	}
	/** What this peer's status says. */
	private status(): ReturnType<RoomLinksHost['status']> {
		const o = this.own;
		return { kind: 'status', lag: o.lag, joining: o.joining, unreachable: o.unreachable, relay: this.bringing, leaving: false,
			...(o.wait !== undefined && { wait: o.wait }), ...(o.film && { film: filmRef(o.film) }) };
	}
	/** It goes out when it says something new. */
	private statusChanged() {
		const said = JSON.stringify(this.status());
		if (!this.links || said === this.statusSaid) return;
		this.statusSaid = said;
		this.links.statusChanged();
	}
	/** What the film's network says of this peer: the film it's on, and whether it can reach anyone there. */
	private describe(change: { film?: string; unreachable?: boolean }) {
		if (change.film !== undefined && change.film !== this.own.film) this.own.wait = undefined; // known for the film it was on
		Object.assign(this.own, change);
		this.statusChanged();
	}
	/** Signed, as all signals are. */
	private convexSignal(to: Key, r: Rec) {
		return this.client.mutation(api.cowatch.signal, { ...this.auth(), to, data: sealSignal(r) });
	}
	/** The one path for a film's signals (dialler.ts decides what each dial is). Along the room's links if they know a
	 * way. Through Convex only for a peer's way into the film (`join`): when the links know no way, or `sure` (its second
	 * try, or an answer to what came by Convex, as the links may say there's a way through a hop that's gone). Any other
	 * dial with no way over the links fails: it never costs a Convex call. */
	private async sendFilmSignal(to: Key, s: Signal, how: How) {
		const convex = async () => this.convexSignal(to,
			await sign(this.roomId, this.signer!, { author: this.key, seq: nextSeq(), at: this.now(), body: { kind: 'signal', to, signal: JSON.stringify(s) } }));
		if (how.sure) return convex();
		return this.links!.sendFilmSignal(to, s).catch((e: unknown) => {
			if (how.join) return convex();
			throw failure('signalling', 'noPeer', e);
		});
	}
	/** Whether the film's swarm took it, or it's for a film that's over; if not, it's for one not here yet. */
	private async toSwarm(from: Key, sig: Signal, seq: number, convex: boolean) {
		if (this.retiredFilms.has(sig.film)) return true;
		const swarm = this.net?.swarm;
		if (!swarm || sig.film !== swarm.film) return false;
		try { await swarm.onSignal(from, sig, seq, convex); }
		catch (e) { this.connectionFailure = e instanceof ConnectionError ? e.failure : failure('signalling', 'signalProcess', e).failure; }
		return true;
	}
	/** One that came over a room link: as Convex's are kept until the swarm is there, for as long as a dial lasts. */
	private async filmSignal(from: Key, s: Signal, seq: number, at = this.now()) {
		if (await this.toSwarm(from, s, seq, false)) return;
		this.heldSignals = [...this.heldSignals.filter((h) => this.now() - h.at < HELD_SIGNAL_MS), { from, s, seq, at }].slice(-HELD_SIGNALS);
	}
	private async releaseSignals() {
		for (const { from, s, seq, at } of this.heldSignals.splice(0)) if (this.now() - at < HELD_SIGNAL_MS) await this.filmSignal(from, s, seq, at);
	}

	/** Another tab of this browser has taken this tab's row, when locks didn't say this one held it, or the room is gone:
	 * this tab is out. */
	private async shutOut() {
		if (this.checking || this.over) return;
		this.checking = true;
		try {
			const gone = !(await this.client.query(api.cowatch.exists, { token: this.token }));
			this.stop();
			this.room = null;
			this.error = gone ? t('cowatch.sessionGone') : t('error.cowatch.notInSession');
		}
		catch { /* the next time Convex says so, it asks again */ }
		finally { this.checking = false; }
	}
	/** The room as its state has it. */
	private show() {
		const state = this.state;
		if (!state || this.over) return;
		const r = state.view();
		if (this.room?.film && this.room.film.id !== r.film?.id) this.retiredFilms.add(this.room.film.id);
		this.room = r;
		const ruling = this.canControl;
		if (this.ruled && !ruling && this.bringing) void this.bring(false); // losing control stops bringing
		this.ruled = ruling;
		// A peer alone that reloads just after has only what the browser saved.
		const said = JSON.stringify([r.film?.id, r.ctrlTs, r.epoch, r.everyone, r.acted?.at, r.peers.filter((p) => p.control).map((p) => p._id)]);
		if (said !== this.controlSaid) { this.controlSaid = said; this.saveSoon(); }
		// Each play, pause, seek, speed or film as this peer comes to know it, to the tap: when, on the room's clock too.
		const played = this.tap ? JSON.stringify([r.film?.id, r.ctrlTs, r.epoch, r.paused, r.pos, r.rate]) : this.played;
		if (this.tap && played !== this.played) {
			this.played = played;
			const by = r.acted && [...r.peers, ...r.gone].find((p) => p._id === r.acted!.peer);
			this.tap.emit('playback', { film: r.film?.id ?? null, paused: r.paused, pos: r.pos, at: r.at, rate: r.rate, epoch: r.epoch, ctrlTs: r.ctrlTs,
				acted: r.acted && { ...r.acted, name: by?.name ?? null }, now: this.now() });
		}
		const bringers = bringerKey(r.peers);
		if (bringers !== this.bringers) { this.bringers = bringers; this.relayList = null; }
		if ((r.film?.id ?? null) !== (this.net?.swarm.film ?? null)) this.changeFilm();
		if (!this.net && this.link === 'unreachable' && this.links?.neighbours.size) {
			this.link = 'none';
			this.connectionFailure = null;
			this.connectionReports = [];
		}
		this.statusChanged(); // a film taken off is no longer this peer's
		this.net?.update();
		this.reconcile();
	}

	// ---- the film

	private dropFilm() {
		const previous = this.net;
		this.net = null;
		Object.assign(this.own, { film: undefined, unreachable: false, wait: undefined });
		if (previous) this.retiredFilms.add(previous.swarm.film);
		previous?.close(); // Detach first: old close callbacks must not mutate the new film’s presence.
		this.stopStream?.();
		this.stopStream = null;
		this.streamState = null;
		this.meta = null;
		this.src = null;
		this.link = 'none';
		this.connectionFailure = null;
		this.connectionReports = [];
	}

	/** The room's film changed (or its source opened it again): start getting it, or sending it, through the network
	 * the room's mode says. */
	private changeFilm() {
		this.dropFilm();
		const f = this.film;
		if (!f) return;
		this.retiredFilms.delete(f.id);
		const signal = (to: string, s: Signal, how: How) => this.sendFilmSignal(to, s, how);
		let source = null;
		if (f.source === this.me) {
			if (this.next?.id === f.id) { this.local = this.next; this.next = null; }
			if (this.local?.id !== f.id) return; // after a reload: waits for `reopen`
			source = { meta: new TextEncoder().encode(JSON.stringify(this.local.meta)), file: this.local.file };
		} else this.local = null;
		const net = this.net = MeshNetwork.open(this.host(), f, signal, source, (relay) => this.getIce(relay));
		net.swarm.throughConvex = (to, _link, how) => how.sure || (how.join && !this.links?.reaches(to)); // as sendFilmSignal sends
		net.swarm.reachable = (to) => !!this.links?.reaches(to);
		net.swarm.onroom = (from, data) => {
			const r = openSignal(data);
			if (r) this.links?.onCarried(from, r);
		};
		net.swarm.ondiagnostic = (d, remote) => {
			if (this.net === net) this.connectionReports = [...net.swarm.diagnostics.values()];
			this.tap?.emit('diagnostic', { peer: remote, ...d });
		};
		this.tap?.emit('hello', this.tapSource().hello());
		void this.inbox?.drain();
		void this.releaseSignals();
		if (this.local) {
			this.meta = this.local.meta;
			net.swarm.index(this.local.meta.index ?? null, this.local.meta.cues ?? null);
		} else this.link = 'connecting';
	}

	/** Try connecting again after being unreachable: to the film's peers, or with no film, to the room's. */
	async retry() {
		const net = this.net;
		if (!net && this.links) {
			this.connectionFailure = null;
			this.link = 'connecting';
			this.relayList = null; // a relay brought since the last attempt counts now
			const linked = await this.links.bootstrap(await this.client.mutation(api.cowatch.door, this.auth()).catch(() => []));
			if (!linked) this.unreached();
			else if (this.link === 'connecting') this.link = 'none';
			return;
		}
		this.connectionFailure = null;
		this.connectionReports = [];
		this.relayList = null; // a relay brought since the last attempt counts now
		net?.swarm.diagnostics.clear();
		this.link = 'connecting';
		try {
			await net?.retry();
		} catch (e) {
			this.connectionFailure = failure('signalling', 'retryJoin', e).failure;
			this.link = 'unreachable';
		}
	}

	private async load(net: Network) {
		const swarm = net.swarm;
		const parts = await Promise.all(Array.from({ length: swarm.count(META) }, (_, i) => swarm.piece(META, i, true)));
		const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
		parts.reduce((off, p) => (bytes.set(p, off), off + p.length), 0);
		let meta: Meta;
		try { meta = parseMeta(JSON.parse(new TextDecoder().decode(bytes))); }
		catch (e) { throw failure('transfer', e instanceof Fault ? e.code as FailureCode : e instanceof SyntaxError ? 'meta.json' : 'meta.unreadable', e); }
		swarm.index(meta.index ?? null, meta.cues ?? null); // before the video reads
		const s = await streamUrl(swarm);
		if (this.net !== net) return s.stop();
		this.meta = meta;
		this.stopStream = s.stop;
		this.streamState = s.state;
		this.src = s.url;
	}

	/** A controller puts their own copy of a film on for everyone, from where their player is. The meta carries the
	 * film's index, when its container has one this can read in a few seconds (film-index.ts). */
	async putOn(file: File, fp: string, meta: Meta, at: { duration: number; paused: boolean; pos: number; rate: number }) {
		if (file.size <= 0 || file.size > MAX_FILM) throw userError('cowatch.filmTooLarge');
		const id = secret(), began = performance.now(), plain = await indexedMeta(file, meta);
		this.next = { id, file, meta: plain }; // the film on stays on until the room has this one
		rememberFilm(id, JSON.stringify({ meta: plain, name: file.name } satisfies Kept));
		// The film played on while its index was read: the room starts where it is now.
		const { duration, paused, rate } = at, played = paused ? 0 : ((performance.now() - began) / 1000) * rate;
		try {
			await this.links!.publish({ kind: 'film', id, title: clip(meta.title, TITLE), size: file.size, type: filmType(file.type),
				fp: clip(fp, FP), duration, source: this.key, paused, pos: ms(Math.min(duration, at.pos + played)), rate }, this.stamp());
			if (this.state!.view().film?.id !== id) throw userError('cowatch.noControl');
		} catch (e) {
			if (this.next?.id === id) this.next = null;
			throw e;
		}
	}

	private async recall(id: string): Promise<Kept | null> {
		try {
			const k = JSON.parse((await recallFilm(id)) ?? 'null');
			return k && 'meta' in k ? { meta: parseMeta(k.meta), name: typeof k.name === 'string' ? k.name : '' } : null;
		} catch { return null; }
	}

	/** The film's source, back after a reload, opens the same file again. */
	async reopen(file: File, fp: string) {
		const f = this.film;
		if (!f || f.source !== this.me) return;
		const kept = await this.recall(f.id);
		if (!kept) throw new Error(t('cowatch.reopen.metadataGone'));
		if (fp !== f.fp) throw new Error(t('cowatch.reopen.notSameNamed', { name: kept.name }));
		this.local = { id: f.id, file, meta: kept.meta };
		this.changeFilm();
	}
	/** The name of the file this browser put the film on from, when it's the film's source: kept here, never sent. */
	async keptName(): Promise<string | null> {
		const f = this.film;
		return f && f.source === this.me ? (await this.recall(f.id))?.name || null : null;
	}

	async say(text: string) {
		const body = text.trim().slice(0, 500).toWellFormed(), now = this.now(), v = this.video, film = this.film;
		if (!body) return;
		if (now - this.said < CHAT_GAP) throw userError('cowatch.tooQuick');
		this.said = now;
		await this.links!.publish({ kind: 'chat', ...(film && { film: filmRef(film.id) }), ...(v && v.readyState >= 1 && { t: Math.round(v.currentTime * 1000) / 1000 }), text: body });
	}
	/** Give someone control of the player, or take it away; someone here keeps it. The starter's choice is kept for their
	 * later sessions too. */
	async grant(target: Key, control: boolean) {
		if (!control && !this.room?.peers.some((p) => p.control && p._id !== target)) return this.flash(t('error.cowatch.keepControl'));
		try {
			await this.statement({ kind: 'grant', subject: target, on: control });
			if (this.starter && this.state!.hasControl(target) === control) await this.client.mutation(api.cowatch.saveTrust, { ...this.auth(), target, control, as: await this.as() });
		} catch (e) { this.flash(errorText(e)); }
	}
	/** Let everyone here, and whoever joins, control playback, or go back to those given it one by one. The starter's
	 * account keeps the choice for their later sessions. */
	async everyone(on: boolean) {
		try {
			await this.statement({ kind: 'grant', subject: null, on });
			if (this.starter && account.signedIn && !!this.state!.view().everyone === on) await this.client.mutation(api.cowatch.saveEveryone, { ...this.auth(), on });
		} catch (e) { this.flash(errorText(e)); }
	}
	/** Bring this account's relay to the session, or stop; the next link reads the relays again. */
	async bring(on: boolean): Promise<void> {
		try {
			await this.client.mutation(api.cowatch.bring, { ...this.auth(), on });
			this.bringing = on;
			this.statusChanged();
		}
		catch (e) { this.flash(errorText(e)); }
		finally { this.relayList = null; }
	}
	/** After the visitor changed their name or colour. */
	rename() {
		return this.links?.publish(lookRecord()).catch(() => {});
	}

	async leave() {
		this.stop();
		if (cowatch.session === this) cowatch.session = null;
		if (this.me) await this.client.mutation(api.cowatch.leaveNow, this.auth()).catch(() => {});
	}

	/** Show a notice for a few seconds. */
	flash(text: string) {
		this.notice = text;
		clearTimeout(this.noticeTimer);
		this.noticeTimer = setTimeout(() => (this.notice = ''), 4000);
	}

	// ---- playback: the <video> follows the room (cowatchRules.ts); this peer's own inputs become the room's, if it
	// may control it

	private ours = { play: false, pause: false, seekTo: NaN, rate: NaN };
	private epoch = -1; // the room epoch this peer last joined in: its own seek's, it stays where it seeked
	private acting = 0; // its own commands being signed: the video stays as they left it until the room has them
	private aim = new Aim(); // where a join aims, and when it seeks there
	private stopTimer: ReturnType<typeof setTimeout> | undefined;
	private stall = new Stall();
	// The picture, by frames presented (requestVideoFrameCallback): WebKit on iOS can stop drawing them while the sound
	// plays on, its time moving, until it seeks.
	private frozen = new Stall();
	private frames = 0;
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
			on('ratechange', () => { if (v.playbackRate !== o.rate) this.input('rate'); }),
			on('loadedmetadata', () => this.timed()),
			...['stalled', 'suspend', 'abort', 'error', 'emptied', 'waiting', 'playing', 'seeked'].map((type) => on(type, () => { this.mediaEvents = [...this.mediaEvents, [type, performance.now()] as [string, number]].slice(-12); this.tap?.emit('media', { type, at: v.currentTime, readyState: v.readyState }); })),
			...['timeupdate', 'seeking', 'seeked', 'playing', 'pause', 'waiting', 'canplay'].map((type) => on(type, () => this.tell()))
		];
		let frame = 0;
		const counted = typeof v.requestVideoFrameCallback === 'function';
		const count = () => { this.frames++; frame = v.requestVideoFrameCallback(count); };
		if (counted) frame = v.requestVideoFrameCallback(count);
		this.frames = counted ? 0 : NaN;
		this.timed();
		this.startJoin();
		const tick = setInterval(() => this.reconcile(), 250);
		return () => { offs.forEach((f) => f()); clearInterval(tick); if (counted) v.cancelVideoFrameCallback(frame); clearTimeout(this.stopTimer); if (this.video === v) this.video = null; };
	}

	/** Where the video is, whether it buffers to start, and whether it is starved (it should play, and has no data to
	 * go on with; or it seeks, whatever the room does: mediabunny's reads for a seek join its read-ahead's request, so
	 * they aren't a request's first, which goes first anyway), for the swarm's windows ahead of it and what is extra
	 * critical. */
	private tell() {
		const v = this.video, r = this.playback();
		if (!v) return;
		// Buffering to start: joining, or in a paused room without what it takes to start. Someone is about to press play.
		// Joining, the playhead is where it waits to seek to, if it waits (Aim).
		const at = this.joining ? this.aim.waiting ?? v.currentTime : v.currentTime;
		const waiting = !!r && r.paused && !this.net?.swarm.covers(at, Math.min(JOIN_BUFFER, (v.duration || Infinity) - at - 0.1));
		this.net?.swarm.playhead(at, this.joining || waiting, v.seeking || (!this.joining && !!r && !r.paused && !v.ended && v.readyState < v.HAVE_FUTURE_DATA));
	}
	/** The film's duration, for the swarm's windows ahead of the video, once the video knows it. */
	private timed() {
		const v = this.video;
		if (v && v.readyState >= 1 && Number.isFinite(v.duration)) this.net?.swarm.duration(v.duration);
	}

	/** Come in at the room's position: aim a little ahead, start when the room gets there. Also how a peer that fell
	 * behind catches up. */
	startJoin() {
		this.joining = true;
		this.tell();
		this.aim.reset();
		if (this.isSource) this.aim.lead = 0;
		this.reconcile();
	}

	/** A play, pause, seek or speed change made on this peer's player: the room's at once, here and then everywhere. */
	private input(kind: 'play' | 'pause' | 'seek' | 'rate') {
		const r = this.playback(), v = this.video;
		if (!r || !v || v.readyState < 1 || v.error || isMediaRecovering(v)) return;
		if (!this.canControl) {
			this.flash(t('cowatch.noControl'));
			return this.reconcile(true);
		}
		const ts = this.stamp();
		let next: Omit<Extract<Body, { kind: 'playback' }>, 'kind' | 'start'>;
		if (kind === 'play') {
			if (!r.paused) return this.reconcile(); // already playing: this peer waits ahead, or is joining
			next = { paused: false, pos: r.pos, rate: r.rate, seek: false };
		} else if (kind === 'pause') {
			if (r.paused) return this.reconcile(); // already paused: this peer is stopping at the pause point
			next = { paused: true, pos: v.currentTime, rate: r.rate, seek: false };
		} else if (kind === 'seek') {
			next = { paused: r.paused, pos: v.currentTime, rate: r.rate, seek: true };
			this.epoch = ts;
			this.joining = false;
		} else {
			if (v.playbackRate === r.rate) return;
			next = { paused: r.paused, pos: r.paused ? r.pos : position(r, ts), rate: v.playbackRate, seek: false };
		}
		// A play starts a moment from now, so everyone can start together.
		const start = !next.paused && r.paused ? ts + START_DELAY : ts;
		this.acting++;
		void this.links!.publish({ kind: 'playback', ...next, pos: ms(next.pos), start }, ts)
			.catch((e: unknown) => this.flash(errorText(e)))
			.finally(() => { this.acting--; this.reconcile(); });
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
		if (!v || !r || !this.film || this.acting || v.readyState < 1 || v.error || isMediaRecovering(v)) return;
		const now = this.now(), dur = v.duration || Infinity;
		if (v.playbackRate !== r.rate) { this.ours.rate = r.rate; v.playbackRate = r.rate; }
		if (r.epoch !== this.epoch) {
			this.epoch = r.epoch;
			return this.startJoin();
		}
		if (refused && !this.joining && Math.abs(v.currentTime - position(r, now)) > 0.5) return this.startJoin();
		if (this.joining) {
			// The video seeks where it aims once the swarm holds a Matroska film's Cues (the first seek reads them, and a seek
			// meanwhile would cut that short), the swarm buffering there while it waits (tell). A seek of its own, given
			// control, isn't held back.
			const waited = this.aim.waiting;
			const step = this.aim.step(r, now, dur, this.net?.swarm.holdsCues() ?? true, (at) => this.bufferedFrom(at) > 0 && v.readyState >= v.HAVE_FUTURE_DATA);
			if (step.seek !== undefined) this.seekTo(step.seek);
			if (this.aim.waiting !== waited) this.tell();
			if (step.in) {
				this.joining = false;
				this.tell();
				if (!r.paused) this.seekTo(Math.min(position(r, now), dur));
			} else {
				this.setPlaying(false);
				return this.report();
			}
		}
		// Fallen behind a playing room: catch up. Behind a pause point it plays on up to it (follow).
		if (!r.paused && lag(r, now, v.currentTime, dur) >= CATCH_UP) return this.startJoin();
		const f = follow(r, now, v.currentTime);
		this.setPlaying(f.play);
		// Stopped with the film's next seconds held here, so not for want of them: catching up gets it going.
		const moving = f.play && !r.paused && r.rate > 0 && !v.paused && !v.seeking && !v.ended && !!this.net?.swarm.covers(v.currentTime, Math.min(JOIN_BUFFER, dur - v.currentTime - 0.1));
		if (this.stall.stuck(v.currentTime, moving, performance.now())) {
			const state = () => ({ at: v.currentTime, readyState: v.readyState, networkState: v.networkState, buffered: this.bufferedFrom(v.currentTime), error: v.error?.message,
				source: this.isSource, selectedAudio: v.currentSrc.startsWith('blob:'), piece: this.net?.swarm.pieceAt(v.currentTime), stream: this.streamState?.(),
				events: this.mediaEvents.map(([type, at]) => [type, Math.round(performance.now() - at)]) });
			this.stuck('video stuck with its data here', state());
			setTimeout(() => { if (this.video === v) this.stuck('5 s after catching up', state()); }, 5000);
			return this.startJoin();
		}
		if (!Number.isNaN(this.frames) && this.frozen.stuck(this.frames, moving && document.visibilityState === 'visible', performance.now())) {
			this.stuck('picture frozen while the video plays', { at: v.currentTime, readyState: v.readyState, frames: this.frames,
				quality: v.getVideoPlaybackQuality?.(), events: this.mediaEvents.map(([type, at]) => [type, Math.round(performance.now() - at)]) });
			this.ours.seekTo = v.currentTime;
			v.currentTime = v.currentTime; // a seek where it is sets the picture going again
		}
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
		this.tell();
		const dur = v.duration || Infinity;
		const behind = this.joining ? 0 : Math.round(lag(r, this.now(), v.currentTime, dur) * 2) / 2;
		const w = this.net?.swarm.wait(v.currentTime, dur, r.rate) ?? 0;
		const wait = w === Infinity ? null : w ? Math.ceil(w) : undefined; // null: never, without disk
		const s = this.sent, t = performance.now();
		const readyAt = typeof wait === 'number' ? t + wait * 1000 : wait;
		// A new estimate goes out when it moves by more than a fifth of the wait, so not every second.
		const moved = typeof readyAt === 'number' && typeof s.readyAt === 'number' ? Math.abs(readyAt - s.readyAt) > Math.max(5000, wait! * 200) : readyAt !== s.readyAt;
		if (s.joining === this.joining && !moved && Math.abs(s.lag - behind) < 0.5) return;
		if (s.joining === this.joining && t - s.at < 1000) return;
		this.sent = { lag: behind, joining: this.joining, at: t, readyAt };
		// On the room's clock, as Convex had it.
		Object.assign(this.own, { lag: behind, joining: this.joining, wait: typeof wait === 'number' ? Math.round(this.now() + wait * 1000) : wait });
		this.statusChanged();
	}
}
